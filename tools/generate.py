"""Build a WGS84 heightmap and matching geographic imagery pyramid, offline."""
import json
import math
import shutil
from pathlib import Path

import contourpy
import numpy as np
from PIL import Image, ImageDraw
from scipy import ndimage as nd
from scipy.interpolate import CubicSpline

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "public" / "island"
cfg = json.loads((ROOT / "island.json").read_text())
rng = np.random.default_rng(cfg["seed"])
lon, lat = cfg["center"]
LEVEL, N = 10, 128
step = 180 / (N * 2**LEVEL)
# WGS84 radii of curvature, kilometres per degree at the origin
e2 = 0.00669437999014
rad = math.pi / 180
d = 1 - e2 * math.sin(lat * rad)**2
kx = rad * 6378.137 * math.cos(lat * rad) / math.sqrt(d)
ky = rad * 6378.137 * (1-e2) / d**1.5
km = step * ky


def noise(shape, wavelength):
    """Smooth, stationary noise with a roughly unit standard deviation."""
    size = np.maximum(3, np.ceil(np.array(shape) / wavelength).astype(int))
    grid = rng.standard_normal(size, dtype=np.float32)
    return nd.zoom(grid, np.array(shape) / size, order=3) * 1.14


def ramp(a, b, value):
    t = np.clip((value - a) / (b - a), 0, 1)
    return t*t*(3-2*t)


def signed_area(points):
    # Integrate area on the WGS84 ellipsoid along the closed lon/lat ring.
    x, y = np.radians(points).T
    s = np.sin(y)
    e = math.sqrt(e2)
    f = 6378.137**2 * (1-e2) * (s/(1-e2*s*s) + np.arctanh(e*s)/e) / 2
    return -np.sum(np.diff(x) * (f[1:]+f[:-1])/2)


def perimeter():
    controls = np.array(cfg["outline"] + cfg["outline"][:1])
    arc = np.r_[0, np.cumsum(np.linalg.norm(np.diff(controls, axis=0), axis=1))]
    path = CubicSpline(arc, controls, bc_type="periodic")(np.linspace(0, arc[-1], 4000))
    # Warp the signed distance field, then extract one closed main shoreline.
    # This preserves deep bays without introducing self-intersecting linework.
    res = 0.15
    origin = path.min(0) - 32
    mask = Image.new("L", tuple(np.ceil((path.max(0)+32-origin)/res).astype(int)))
    ImageDraw.Draw(mask).polygon(list(map(tuple, (path-origin)/res)), fill=1)
    a = np.asarray(mask)
    field = (nd.distance_transform_edt(a)-nd.distance_transform_edt(1-a)).astype("f") * res
    for w, amp in [(18,5), (9,3), (4,1.6), (2,.8), (.85,.42), (.38,.2), (.16,.095)]:
        field += noise(a.shape, w/res) * amp * cfg["coastRoughness"]
    curves = contourpy.contour_generator(z=field).lines(0)
    line = max(curves, key=len)*res + origin
    assert np.array_equal(line[0], line[-1]), "Shoreline outside generation bounds"
    scale = 1
    for _ in range(4):
        ring = [lon, lat] + line*scale/[kx, ky]
        scale *= math.sqrt(cfg["areaKm2"]/abs(signed_area(ring)))
    if signed_area(ring) < 0:
        ring = ring[::-1]
    return ring.round(8), scale


def drainage(h):
    """D8 flow accumulation. Double the downstream path length at each pass."""
    n = h.size
    stride = h.shape[1]
    drop = np.zeros_like(h)
    offset = np.zeros(h.shape, np.int32)
    for dy, dx in [(0,1),(0,-1),(1,0),(-1,0),(1,1),(-1,1),(1,-1),(-1,-1)]:
        slope = (h - np.roll(h, (dy, dx), (0,1))) / math.hypot(dx,dy)
        offset[slope > drop] = -dy*stride-dx
        np.maximum(drop, slope, out=drop)
    cells = np.flatnonzero(offset).astype("i")
    dest = np.arange(n, dtype="i") + offset.ravel()
    rain = np.ones(n, "f")
    while cells.size:
        targets = dest[cells]
        rain += np.bincount(targets, rain[cells], minlength=n).astype("f")
        # A sink contributes no further flow.
        active = dest[targets] != targets
        dest[cells[~active]] = cells[~active]
        cells = cells[active]
        dest[cells] = dest[targets[active]]
    return rain.reshape(h.shape)


def strengthen_summit(h, coast, scale):
    """Build continuous slopes along rays from the actual eroded summit."""
    strength = cfg.get("summitSolidity", 0)
    if not strength:
        return
    j, i = np.unravel_index(h.argmax(), h.shape)
    width = max(cfg["mountains"], key=lambda m: m[3])[2] * scale
    radius = math.ceil(1.65*width/km)
    # Sample in polar coordinates so each ridge can have its own profile.
    r = np.arange(radius+1, dtype="f")
    angle = np.linspace(0, 2*np.pi, 2048, endpoint=False, dtype="f")[:,None]
    rays = nd.map_coordinates(h, (j+r*np.sin(angle), i+r*np.cos(angle)), order=1)
    rays = nd.gaussian_filter(rays, (4, 1.2/km), mode=("wrap","nearest"))
    # Bound each profile from both directions. Their midpoint fills pits
    # without extending isolated high points into flat shelves.
    lower = np.minimum.accumulate(rays, axis=1)
    upper = np.maximum.accumulate(rays[:,::-1], axis=1)[:,::-1]
    slope = h[j,i] * np.exp(-1.15*(r*km/width)**.85)
    detail = .5*ramp(0, .14*width, r*km)
    profiles = slope + detail*(.5*(lower+upper) - slope)

    box = np.s_[max(0,j-radius):j+radius+1, max(0,i-radius):i+radius+1]
    y, x = np.ogrid[box]
    distance = np.hypot(y-j,x-i)
    bearing = np.arctan2(y-j,x-i) * len(angle)/(2*np.pi)
    core = nd.map_coordinates(profiles, (bearing,distance), order=1, mode="grid-wrap")
    blend = strength * ramp(radius, .42*radius, distance) * ramp(0, .45*width, coast[box])
    h[box] += (core - h[box]) * blend


def smooth_foothills(h, coast):
    sigma = cfg.get("foothillSmoothingKm", 0)
    if sigma <= 0:
        return
    # Keep the summit profile and beach intact. Blend the smaller rolling
    # hills into a broad surface, retaining a little of the original texture.
    j, i = np.unravel_index(h.argmax(), h.shape)
    y, x = np.ogrid[:h.shape[0], :h.shape[1]]
    distance = np.hypot(y-j, x-i) * km
    weight = .92 * ramp(18, 40, distance) * ramp(0, 2*sigma, coast)
    h += (nd.gaussian_filter(h, sigma/km) - h) * weight


def fill_basins(dem):
    """Priority flood from the sea: raise each pit only to its lowest outlet."""
    # Generated rasters have an ocean margin. Include any enclosed zeroes
    # in the flood, so an inland hole cannot act as a false outlet.
    land = nd.binary_fill_holes(dem > 0)
    edge = land & ~nd.binary_erosion(land)
    pending = bytearray((land & ~edge).tobytes())
    heights = memoryview(dem.ravel())
    # Heights are whole metres, so buckets replace a heap. Every cell is
    # visited once and has a level or downhill path back to the ocean.
    buckets = [[] for _ in range(int(dem.max()) + 1)]
    for cell in np.flatnonzero(edge).tolist():
        buckets[heights[cell]].append(cell)
    stride = dem.shape[1]
    for level, bucket in enumerate(buckets):
        while bucket:
            cell = bucket.pop()
            for neighbor in (cell-1, cell+1, cell-stride, cell+stride):
                if pending[neighbor]:
                    pending[neighbor] = 0
                    height = max(level, heights[neighbor])
                    heights[neighbor] = height
                    buckets[height].append(neighbor)


def elevation(x, y, coast, scale):
    shape = coast.shape
    # Broad volcanic uplifts, domain-warped spine and nested ridged noise.
    def warp():
        return sum(noise(shape, w/km)*a for w,a in [(24,4.8),(7,1.7),(2,.45),(.7,.13)])
    u, v = x/scale + warp(), y/scale + warp()
    h = np.zeros(shape, "f")
    for cx, cy, width, weight in cfg["mountains"]:
        r = np.hypot(u-cx, v-cy) / width
        mound = weight * np.maximum(1 - r*.69, 0)**1.65
        h = np.maximum(h, mound) + .14*np.minimum(h, mound)
    del u, v
    h += .13*ramp(0, 50, coast)
    rough = np.zeros_like(h)
    for w, a in [(38,.19),(17,.16),(8,.095),(4,.053),(2,.03),(1,.016),(.48,.008),(.24,.004)]:
        rough += a*(.87 - np.abs(noise(shape, w/km)))
    h *= np.exp(rough*cfg["relief"]*.95)
    h *= ramp(0, 17, coast)**.62
    h += np.maximum(coast, 0)*.001 + .012*ramp(0, 1.8, coast)
    # Incise branching valleys at increasing resolution, then soften the scree.
    for spacing, depth in [(8,.103),(4,.060),(2,.034),(1,.022)]:
        sub = h[::spacing, ::spacing]
        water = drainage(sub)
        cuts = nd.gaussian_filter(np.log(water), 1.05)
        cuts = nd.zoom(cuts, np.array(shape)/cuts.shape, order=1)
        h *= np.exp(-cuts*depth*cfg["relief"])
    h = nd.gaussian_filter(h, 1.1) * ramp(0,.45,coast)
    strengthen_summit(h, coast, scale)
    smooth_foothills(h, coast)
    dem = np.rint(h*(cfg["peakMeters"]/h.max())).astype("<u2")
    fill_basins(dem)
    return dem


def mix(rgb, new, alpha):
    return rgb + (np.array(new, dtype="f") - rgb) * alpha[...,None]


def surface(h, coast):
    # Bake multidirectional relief and ambient occlusion into the albedo so
    # detail survives at film distances where Cesium simplifies the mesh.
    z = h.astype("f")
    light = np.zeros_like(z)
    for sigma, strength in [(.65,.92),(3,1.1),(12,1.6),(35,1.8)]:
        smooth = nd.gaussian_filter(z, sigma)
        sy, sx = np.gradient(smooth, km*1000)
        light += strength*(.83*sx+.66*sy) + .0005*(z-smooth)
    slope = np.hypot(*np.gradient(z, km*1000))
    grain = noise(z.shape, 1.3)
    fertility = sum(noise(z.shape, w/km)*a for w,a in [(12,.46),(4,.38),(1.5,.29),(.45,.25)])
    rgb = mix(np.array([13,63,41],"f"), [137,159,71], ramp(-1.3,2.2,fertility + .28*grain))
    rgb = mix(rgb,[119,129,63],ramp(800,2200,z+fertility*270)*.7)
    rock = z + 530*slope + 240*fertility + grain*98
    rgb = mix(rgb,[137,119,94],ramp(1760,2600,rock))
    rgb = mix(rgb,[161,147,128],ramp(2450,3600,rock))
    rgb = mix(rgb,[238,242,235],ramp(3220,3900,z+fertility*230+grain*118-slope*270))
    lum = .96 + .78*np.tanh(light*1.32) + grain*.065
    rgb *= lum[...,None]
    rgb += [3,9,13]
    rgb = mix(rgb,[217,208,162],ramp(.65,.05,coast+fertility*.22+grain*.08))
    # Irregular reef shelf, sand bars and narrow white breakers.
    depth = -coast
    shelf = sum(noise(z.shape,w/km)*a for w,a in [(20,.47),(6,.26),(1.4,.13),(.42,.07)])
    reef = depth / np.clip(3.15+4.4*shelf, .85, 10)
    water = mix(np.array([16,81,108],"f"),[14,167,169],ramp(1.6,.16,reef))
    water = mix(water,[93,220,202],ramp(.6,0,reef+fertility*.15)*.87)
    foam = ramp(.18,0,np.abs(reef-.9+.04*grain))*ramp(-.3,.4,shelf)*.66
    water = mix(water,[176,243,223],foam + .1*grain)
    rgb = np.where((depth>0)[...,None], water, rgb)
    rgb = mix(rgb,[244,248,219],ramp(.24,0,np.abs(depth))*.94)
    alpha = ramp(2.8, .85, reef)
    return Image.fromarray(np.clip(np.dstack((rgb,255*alpha)),0,255).astype("uint8"))


def ocean():
    # One broad translucent apron; its edge fades completely into the basemap.
    size = 2048
    y, x = np.ogrid[-1:1:size*1j, -1:1:size*1j]
    shape = (size,size)
    n = sum(noise(shape,w)*a for w,a in [(195,.39),(63,.22),(24,.14),(9,.1),(3,.08),(1,.055)])
    n += .1*noise(shape, (1.1,4))
    color = mix(np.array([3,19,37],"f"),[15,66,93],np.clip(.41+.23*n,0,1))
    color += noise(shape,1)[...,None]*1.3
    alpha = ramp(.99,.61,np.hypot(x,y))
    Image.fromarray(np.clip(np.dstack((color,alpha*255)),0,255).astype("uint8")).save(OUT/"ocean.webp",quality=94)


def tiles(dem, image, left, top):
    # Both pyramids share Cesium's GeographicTilingScheme, north to south.
    # Keep overlapping samples at ALL terrain tile boundaries.
    manifest = {"dem": [], "imagery": []}
    for level in range(LEVEL, -1, -1):
        for kind in manifest:
            manifest[kind].insert(0, [])
            (OUT/kind/str(level)).mkdir(parents=True)
        for j in range(0,dem.shape[0]-1,N):
            for i in range(0,dem.shape[1]-1,N):
                key = f"{left+i//N}-{top+j//N}"
                tile = dem[j:j+N+1,i:i+N+1]
                if tile.any():
                    tile.tofile(OUT/"dem"/str(level)/(key+".bin"))
                    manifest["dem"][0].append(key)
                crop = image.crop((i,j,i+N,j+N))
                if crop.getbbox():
                    crop.save(OUT/"imagery"/str(level)/(key+".webp"),quality=95)
                    manifest["imagery"][0].append(key)
        if not level:
            break
        x0, y0 = left%2*N, top%2*N
        x1 = (-(dem.shape[1]-1+x0))%(N*2)
        y1 = (-(dem.shape[0]-1+y0))%(N*2)
        padded = np.pad(dem, ((y0,y1),(x0,x1)))
        dem = padded[::2,::2].copy()
        # Subsampling can skip a narrow outlet. Recheck before splitting
        # into tiles, so both sides of every seam get the same height.
        fill_basins(dem)
        layer = Image.new("RGBA",(padded.shape[1]-1,padded.shape[0]-1))
        layer.paste(image,(x0,y0))
        image = layer.resize((layer.width//2, layer.height//2), Image.Resampling.LANCZOS)
        left //= 2
        top //= 2
    return manifest


def generate():
    ring, scale = perimeter()
    area = round(float(signed_area(ring)),2)
    print(f"Coast: {len(ring)} vertices, {area} km²", flush=True)
    xy = (ring - [-180,90]) / [step,-step]
    left,top = np.floor((xy.min(0)-30/km)/N).astype(int)
    right,bottom = np.ceil((xy.max(0)+30/km)/N).astype(int)
    cols, rows = (right-left)*N, (bottom-top)*N
    mask = Image.new("L", (cols+1,rows+1))
    ImageDraw.Draw(mask).polygon(list(map(tuple,xy-[left*N,top*N]+.5)),fill=1)
    a = np.asarray(mask)
    coast = (nd.distance_transform_edt(a)-nd.distance_transform_edt(1-a)).astype("f")*km
    west, north = float(left*N*step-180), float(90-top*N*step)
    x = ((west-lon + np.arange(cols+1)*step)*kx).astype("f")[None,:]
    y = ((north-lat - np.arange(rows+1)*step)*ky).astype("f")[:,None]
    dem = elevation(x,y,coast,scale)
    j,i = np.unravel_index(dem.argmax(),dem.shape)
    peak = [float(west+i*step),float(north-j*step),int(dem[j,i])]
    print(f"DEM: {cols+1} × {rows+1}, summit {peak}",flush=True)
    image = surface(dem,coast).crop((0,0,cols,rows))
    OUT.mkdir(exist_ok=True,parents=True)
    for folder in ["dem","imagery"]:
        if (OUT/folder).exists():
            shutil.rmtree(OUT/folder)
    manifest = tiles(dem,image,int(left),int(top))
    ocean()
    meta = dict(name=cfg["name"],areaKm2=area,center=cfg["center"],summit=cfg["summit"],
                peak=peak,level=LEVEL,intervals=N,bounds=[west,north-rows*step,west+cols*step,north])
    feature = dict(type="Feature",properties=meta,geometry=dict(type="Polygon",coordinates=[ring.tolist()]))
    (OUT/"perimeter.geojson").write_text(json.dumps(feature,separators=(",",":")))
    (OUT/"manifest.json").write_text(json.dumps({**meta,**manifest},indent=2))
    print("Ready:",OUT)


if __name__ == "__main__":
    generate()
