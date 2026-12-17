"""Split the saved coastline into adjacent polygons and bake a terrain overlay."""
import json
import math

import numpy as np
from contourpy import FillType, contour_generator
from PIL import Image, ImageDraw
from scipy import ndimage as nd

from generate import OUT, cfg, kx, ky, signed_area


def partition(coast, settings):
    angle = math.radians(settings["angleDegrees"])
    normal = np.array([math.cos(angle), math.sin(angle)])
    east_north = (coast - cfg["center"]) * [kx, ky]
    projection = east_north @ normal
    # Snap to existing shore vertices. Avoid cuts through multiple bays,
    # which would leave disconnected pieces on one side of the border.
    for delta in range(101):
        offset = settings["offsetKm"] + (-1)**delta * ((delta+1)//2) * .5
        side = projection < offset
        crossings = np.flatnonzero(side != np.roll(side, -1))
        if len(crossings) == 2:
            break
    else:
        raise ValueError("No single coast-to-coast cut found; change countrySplit.")
    i, j = crossings
    a, b = east_north[[i,j]]
    # The shared line is monotone along the cut, with tapered meanders.
    t = np.linspace(0, 1, 161)
    bends = np.sin(np.pi*t)**2 * (
        np.sin(5*np.pi*t) + .48*np.sin(12*np.pi*t) + .2*np.sin(29*np.pi*t))
    line = a + (b-a)*t[:,None] + settings["bendKm"]*bends[:,None]*normal
    border = (line / [kx, ky] + cfg["center"]).round(8)
    border[0], border[-1] = coast[i], coast[j]
    # Reject any inland line segment that crosses the coast again.
    starts, ends = coast, np.roll(coast, -1, axis=0)
    def cross(u, v):
        return u[...,0]*v[...,1] - u[...,1]*v[...,0]
    for p, q in zip(border[:-1], border[1:]):
        across = cross(q-p, starts-p) * cross(q-p, ends-p) < 0
        if np.any(across & (cross(ends-starts,p-starts)*cross(ends-starts,q-starts) < 0)):
            raise ValueError("Border crosses the shore; reduce bendKm or move the cut.")
    # Keep every original coastline edge exactly once, and use the same
    # inland vertices in opposite directions. Both rings are closed CCW.
    rings = [np.vstack([border, coast[j+1:], coast[:i+1]]),
             np.vstack([border[::-1], coast[i+1:j+1]])]
    rings.sort(key=signed_area, reverse=True)
    if not signed_area(rings[0]) > signed_area(rings[1]) > 0:
        raise ValueError("The split must produce two unequal countries.")
    return rings


def overlay(ring, meta):
    """R = signed pixel distance to the border; G = distance along the ring."""
    west, south, east, north = meta["bounds"]
    scale = meta["intervals"] * 2**meta["level"] / 180
    size = (round((east-west)*scale), round((north-south)*scale))
    xy = (ring-[west,north]) * [scale,-scale]
    points = list(map(tuple, xy.astype(int)))
    inside = Image.new("L", size)
    ImageDraw.Draw(inside).polygon(points, fill=1)
    lengths = np.r_[0, np.cumsum(np.linalg.norm(np.diff(ring,axis=0)*[kx,ky],axis=1))]
    trace = Image.new("L", size)
    draw = ImageDraw.Draw(trace)
    for i, phase in enumerate(lengths[1:] / lengths[-1]):
        draw.line(points[i:i+2], fill=1+round(254*phase))
    path = np.asarray(trace)
    distance, nearest = nd.distance_transform_edt(path == 0, return_indices=True)
    signed = np.where(np.asarray(inside), distance, -distance)
    mask = np.zeros((*path.shape,3), dtype="uint8")
    mask[:,:,0] = np.clip(128+4*signed, 0, 255)
    mask[:,:,1] = np.where(distance < 32, path[tuple(nearest)], 0)
    Image.fromarray(mask).save(OUT/"country-mask.png")


def posts(ring, spacing_km=40, inset_km=8, min_separation_km=28):
    """Even samples just inside the closed border, near spacing_km apart.

    Path spacing alone collapses across fjords, so keep only posts that stay
    at least min_separation_km apart in straight-line kilometres.
    """
    path = ring if not np.allclose(ring[0], ring[-1]) else ring[:-1]
    edges = np.diff(np.vstack([path, path[:1]]), axis=0)
    lengths = np.linalg.norm(edges * [kx, ky], axis=1)
    total = float(lengths.sum())
    # Oversample the ring, then cull by Euclidean separation.
    count = max(1, round(total / (spacing_km * .55)))
    step = total / count
    cumulative = np.r_[0, np.cumsum(lengths)]

    # Raster signed-distance field so every sample is inland by ~inset_km.
    pad = inset_km * 1.5
    west, south = path.min(0) - [pad / kx, pad / ky]
    east, north = path.max(0) + [pad / kx, pad / ky]
    px = 2  # pixels per kilometre
    size = (max(8, round((east - west) * kx * px)), max(8, round((north - south) * ky * px)))
    xy = (path - [west, north]) * [kx * px, -ky * px]
    mask = Image.new("L", size)
    ImageDraw.Draw(mask).polygon(list(map(tuple, xy.astype(int))), fill=1)
    field = nd.distance_transform_edt(np.asarray(mask)) / px
    height, width = field.shape

    def inland_at(target):
        segment = int(np.searchsorted(cumulative, target, side="right") - 1)
        segment = min(segment, len(path) - 1)
        span = lengths[segment] or 1
        t = (target - cumulative[segment]) / span
        edge = path[segment] + edges[segment] * t
        col = int(round((edge[0] - west) * kx * px))
        row = int(round((north - edge[1]) * ky * px))
        # Local search keeps posts beside their border station, not at a far fjord.
        radius = max(4, round(inset_km * px * 2.5))
        point = None
        distance = inset_km
        for grow in (1, 1.6, 2.4):
            r = int(radius * grow)
            y0, y1 = max(0, row - r), min(height, row + r + 1)
            x0, x1 = max(0, col - r), min(width, col + r + 1)
            local = field[y0:y1, x0:x1]
            ys, xs = np.mgrid[y0:y1, x0:x1]
            ok = np.abs(local - inset_km) <= .9
            if not np.any(ok):
                ok = (local >= inset_km * .4) & (local <= inset_km * 1.6)
            if not np.any(ok):
                continue
            dist2 = (ys[ok] - row) ** 2 + (xs[ok] - col) ** 2
            pick = int(np.argmin(dist2))
            pr, pc = ys[ok][pick], xs[ok][pick]
            point = np.array([west + (pc + .5) / (kx * px), north - (pr + .5) / (ky * px)])
            distance = float(field[pr, pc])
            break
        if point is None:
            # Extremely thin spit: step a few pixels inland from the shore pixel.
            pr = min(height - 1, max(0, row))
            pc = min(width - 1, max(0, col))
            for _ in range(radius):
                grad = np.array([
                    field[min(height-1, pr+1), pc] - field[max(0, pr-1), pc],
                    field[pr, min(width-1, pc+1)] - field[pr, max(0, pc-1)],
                ])
                if np.allclose(grad, 0):
                    break
                step_px = grad / (np.linalg.norm(grad) or 1)
                pr = min(height - 1, max(0, int(round(pr + step_px[0]))))
                pc = min(width - 1, max(0, int(round(pc + step_px[1]))))
                if field[pr, pc] >= inset_km * .4:
                    break
            point = np.array([west + (pc + .5) / (kx * px), north - (pr + .5) / (ky * px)])
            distance = float(field[pr, pc])
        return point, distance, target

    def far_enough(point, kept):
        for other, _, _ in kept:
            if np.linalg.norm((point - other) * [kx, ky]) < min_separation_km:
                return False
        return True

    kept = []
    for index in range(count):
        point, distance, target = inland_at(index * step)
        if far_enough(point, kept):
            kept.append((point, distance, target))

    # Drop the last post if it crowds the first across the ring join.
    while len(kept) > 1 and not far_enough(kept[-1][0], kept[:1]):
        kept.pop()

    features = []
    for index, (point, distance, target) in enumerate(kept):
        features.append(dict(
            type="Feature",
            id=index,
            properties=dict(
                index=index,
                spacingKm=round(spacing_km, 3),
                distanceKm=round(target, 3),
                insetKm=round(distance, 3),
                color="#00ffff",
            ),
            geometry=dict(type="Point", coordinates=[round(float(point[0]), 8), round(float(point[1]), 8)]),
        ))
    collection = dict(
        type="FeatureCollection",
        properties=dict(
            spacingKm=spacing_km,
            minSeparationKm=min_separation_km,
            insetKm=inset_km,
            count=len(features),
            lengthKm=round(total, 3),
        ),
        features=features,
    )
    (OUT/"us-posts.geojson").write_text(json.dumps(collection, separators=(",",":")))
    print(
        f"us posts: {len(features)} @ ~{spacing_km} km path / "
        f">={min_separation_km} km apart, inset ~{inset_km} km"
    )
    return collection


def coverage(posts_collection, radius_km=30):
    """Union of range discs as a mask (for the shader) and a merged polygon."""
    points = np.array([f["geometry"]["coordinates"] for f in posts_collection["features"]])
    pad = radius_km + 8
    west, south = points.min(0) - [pad / kx, pad / ky]
    east, north = points.max(0) + [pad / kx, pad / ky]
    px = 2
    width = max(8, round((east - west) * kx * px))
    height = max(8, round((north - south) * ky * px))
    seeds = np.ones((height, width), dtype=bool)
    for lon, lat in points:
        col = int(round((lon - west) * kx * px))
        row = int(round((north - lat) * ky * px))
        if 0 <= row < height and 0 <= col < width:
            seeds[row, col] = False
    distance = nd.distance_transform_edt(seeds) / px
    inside = distance <= radius_km
    # EDT is distance from non-zeros to zeros, so feed the region that should
    # stay positive in each half-space (inside→shore, outside→shore).
    signed = np.where(
        inside,
        nd.distance_transform_edt(inside),
        -nd.distance_transform_edt(~inside),
    ) / px
    mask = np.zeros((height, width, 3), dtype="uint8")
    mask[:, :, 0] = np.clip(128 + 4 * signed, 0, 255)
    Image.fromarray(mask).save(OUT / "coverage-mask.png")

    xs = west + (np.arange(width) + .5) / (kx * px)
    ys = north - (np.arange(height) + .5) / (ky * px)
    contours = contour_generator(x=xs, y=ys, z=distance, fill_type=FillType.OuterOffset)
    polygons = []
    for points_flat, offsets in zip(*contours.filled(-.01, radius_km)):
        rings = []
        for start, end in zip(offsets[:-1], offsets[1:]):
            ring = np.asarray(points_flat[start:end], dtype=float)
            if len(ring) < 3:
                continue
            if not np.allclose(ring[0], ring[-1]):
                ring = np.vstack([ring, ring[0]])
            # GeoJSON: exterior CCW, holes CW.
            area = signed_area(ring)
            if not rings and area < 0:
                ring = ring[::-1]
            elif rings and area > 0:
                ring = ring[::-1]
            rings.append(np.round(ring, 8).tolist())
        if rings:
            polygons.append(rings)
    geometry = (dict(type="Polygon", coordinates=polygons[0]) if len(polygons) == 1
                else dict(type="MultiPolygon", coordinates=polygons))
    feature = dict(
        type="Feature",
        id="coverage",
        properties=dict(
            name="Post coverage",
            radiusKm=radius_km,
            color="#00ffff",
            opacity=.28,
            bounds=[round(float(west), 8), round(float(south), 8),
                    round(float(east), 8), round(float(north), 8)],
            postCount=len(points),
        ),
        geometry=geometry,
    )
    (OUT / "coverage.geojson").write_text(json.dumps(feature, separators=(",",":")))
    print(f"coverage: {radius_km} km union, {len(polygons)} polygon(s)")
    return feature


def _centroid(ring):
    path = ring if not np.allclose(ring[0], ring[-1]) else ring[:-1]
    return path.mean(0)


def _shared_border(us, enemy):
    enemy_rev = {(tuple(b), tuple(a)) for a, b in zip(enemy[:-1], enemy[1:])}
    ordered = []
    for a, b in zip(us[:-1], us[1:]):
        if (tuple(a), tuple(b)) in enemy_rev:
            if not ordered:
                ordered.append(np.asarray(a, float))
            ordered.append(np.asarray(b, float))
    return np.array(ordered)


def _arrow(kind, index, start, end):
    return dict(
        type="Feature",
        id=f"{kind}-{index}",
        properties=dict(name=f"{kind.title()} thrust {index + 1}", color="#ff2020", kind=kind),
        geometry=dict(type="LineString", coordinates=[
            np.round(start, 8).tolist(), np.round(end, 8).tolist(),
        ]),
    )


def _normal_at(path, index, toward):
    prev = path[index - 1]
    nxt = path[(index + 1) % len(path)]
    edge = (nxt - prev) * [kx, ky]
    edge = edge / (np.linalg.norm(edge) or 1)
    out = np.array([-edge[1], edge[0]])
    if np.dot((path[index] - toward) * [kx, ky], out) < 0:
        out = -out
    return out


def _unit_km(vec):
    v = np.asarray(vec, float) * [kx, ky]
    return v / (np.linalg.norm(v) or 1)


def _parallel_arrows(kind, origin, along_km, toward_km, count, length_km, spacing_km, tip_km=2.5):
    """Evenly spaced arrows that all share one direction."""
    offsets = (np.arange(count) - (count - 1) / 2) * spacing_km
    features = []
    for index, offset in enumerate(offsets):
        tip = origin + along_km * offset / [kx, ky]
        start = tip + toward_km * length_km / [kx, ky]
        end = tip + toward_km * tip_km / [kx, ky]
        features.append(_arrow(kind, index, start, end))
    return features


def threat_arrows(us, enemy, land_km=42, sea_km=48, enemy_count=3, sea_count=3, spacing_km=26):
    """Short fat red arrows: parallel, evenly spaced from enemy border and sea."""
    border = _shared_border(us, enemy)
    mid = border[len(border) // 2]
    enemy_c = _centroid(enemy)
    us_c = _centroid(us)
    features = []

    # One shared direction across the border; space tips evenly along it.
    along = _unit_km(border[-1] - border[0])
    inward = np.array([-along[1], along[0]])
    if np.dot((enemy_c - mid) * [kx, ky], inward) < 0:
        inward = -inward
    features.extend(_parallel_arrows(
        "enemy", mid, along, inward, enemy_count, land_km, spacing_km,
    ))

    # Opposite US coast: one seaward direction through the farthest shore point.
    path = us if not np.allclose(us[0], us[-1]) else us[:-1]
    border_set = {tuple(map(float, p)) for p in border}
    coast = np.array([p for p in path if tuple(map(float, p)) not in border_set])
    dist2 = np.einsum("ij,ij->i", (coast - mid) * [kx, ky], (coast - mid) * [kx, ky])
    tip0 = coast[int(np.argmax(dist2))]
    nearest = int(np.argmin(np.einsum(
        "ij,ij->i", (path - tip0) * [kx, ky], (path - tip0) * [kx, ky],
    )))
    out = _normal_at(path, nearest, us_c)
    along_sea = np.array([-out[1], out[0]])
    features.extend(_parallel_arrows(
        "sea", tip0, along_sea, out, sea_count, sea_km, spacing_km,
    ))

    collection = dict(type="FeatureCollection", features=features)
    (OUT / "arrows.geojson").write_text(json.dumps(collection, separators=(",",":")))
    print(f"threat arrows: {enemy_count} enemy + {sea_count} sea")
    return collection


def generate():
    feature = json.loads((OUT/"perimeter.geojson").read_text())
    coast = np.array(feature["geometry"]["coordinates"][0][:-1])
    rings = partition(coast, cfg["countrySplit"])
    features = []
    for key, ring in zip(["us","enemy"], rings):
        area = round(float(signed_area(ring)), 2)
        country = dict(type="Feature", id=key, properties=dict(name=key.title(), areaKm2=area),
                       geometry=dict(type="Polygon", coordinates=[ring.tolist()]))
        features.append(country)
        (OUT/f"{key}.geojson").write_text(json.dumps(country, separators=(",",":")))
        print(f"{key}: {area} km²")
    collection = dict(type="FeatureCollection", features=features)
    (OUT/"countries.geojson").write_text(json.dumps(collection, separators=(",",":")))
    overlay(rings[0], feature["properties"])
    coverage(posts(rings[0]))
    threat_arrows(rings[0], rings[1])


if __name__ == "__main__":
    generate()
