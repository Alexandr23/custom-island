"""Export the local geographic Cesium tiles as standard Web Mercator rasters."""
from contextlib import closing
from io import BytesIO
import json
import math
from pathlib import Path
import sqlite3
from tempfile import TemporaryDirectory

import numpy as np
from PIL import Image
from scipy.ndimage import map_coordinates

ROOT = Path(__file__).resolve().parents[1] / "public" / "island"
SIZE = 256


def mosaic(meta, terrain):
    """Reassemble the finest level, keeping shared DEM edge samples once."""
    level, n = meta["level"], meta["intervals"]
    west, south, east, north = meta["bounds"]
    span = 180 / 2**level
    left, top = round((west+180)/span), round((90-north)/span)
    w, h = round((east-west)/span)*n, round((north-south)/span)*n
    kind = "dem" if terrain else "imagery"
    folder = ROOT / kind / str(level)
    pixels = np.zeros((h+1,w+1), "f") if terrain else Image.new("RGBA", (w,h))
    for key in meta[kind][level]:
        x, y = map(int, key.split("-"))
        i, j = (x-left)*n, (y-top)*n
        if terrain:
            tile = np.fromfile(folder / f"{key}.bin", "<u2")
            pixels[j:j+n+1, i:i+n+1] = tile.reshape(n+1,n+1)
        else:
            with Image.open(folder / f"{key}.webp") as tile:
                pixels.paste(tile, (i,j))
    # Interpolate premultiplied colors so transparent pixels do not darken reefs.
    return pixels if terrain else np.asarray(pixels.convert("RGBa"))


def mercator_y(latitude):
    return (1 - math.asinh(math.tan(math.radians(latitude))) / math.pi) / 2


def project(meta, terrain):
    """Inverse project destination pixel centers onto the source grid."""
    west, south, east, north = meta["bounds"]
    if not (-180 <= west < east <= 180 and -85.05112878 <= south < north <= 85.05112878):
        raise ValueError("Island bounds must fit within Web Mercator without wrapping")
    count = 2**meta["level"]
    left, right = math.floor((west+180)/360*count), math.ceil((east+180)/360*count)
    top, bottom = math.floor(mercator_y(north)*count), math.ceil(mercator_y(south)*count)
    result = Image.new("F" if terrain else "RGBa", ((right-left)*SIZE, (bottom-top)*SIZE))
    source = mosaic(meta, terrain)
    per_degree = meta["intervals"] * count / 180
    # DEM values live on grid vertices; image samples live at pixel centers.
    offset = 0 if terrain else .5
    lon = (np.arange(result.width)+left*SIZE+.5) * 360/(count*SIZE) - 180
    x = (lon-west)*per_degree - offset
    for row in range(top,bottom):
        v = (row + (np.arange(SIZE)+.5)/SIZE) / count
        lat = np.degrees(np.arctan(np.sinh(np.pi*(1-2*v))))
        y = (north-lat)*per_degree - offset
        coords = np.array(np.meshgrid(y,x,indexing="ij"))
        if terrain:
            strip = Image.fromarray(map_coordinates(source, coords, order=1))
        else:
            channels = [map_coordinates(source[:,:,c], coords, order=1) for c in range(4)]
            strip = Image.frombytes("RGBa", (result.width,SIZE), np.stack(channels,axis=-1).tobytes())
        result.paste(strip, (0,(row-top)*SIZE))
    return result, left, top


def encode(tile, terrain):
    if terrain:
        # Terrain-RGB: metres = (R * 65536 + G * 256 + B) / 10 - 10000.
        value = np.rint((np.asarray(tile)+10000)*10).astype(np.uint32)
        tile = Image.fromarray(np.stack([value >> 16, value >> 8, value],axis=-1).astype("uint8"))
    else:
        tile = tile.convert("RGBA")
    png = BytesIO()
    tile.save(png, format="PNG")
    return png.getvalue()


def export(path, meta, terrain):
    image, left, top = project(meta, terrain)
    label = "Terrain-RGB" if terrain else "Imagery"
    metadata = {
        "name": f"{meta['name']} {label}", "type": "overlay", "version": "1.0",
        "description": "Synthetic elevation in Mapbox Terrain-RGB" if terrain else "Synthetic island and reef",
        "format": "png", "scheme": "tms", "minzoom": "0", "maxzoom": str(meta["level"]),
        "bounds": ",".join(map(str,meta["bounds"])),
        "center": ",".join(map(str,[*meta["center"], min(8,meta["level"])])),
    }
    if terrain:
        metadata["encoding"] = "mapbox"
    with closing(sqlite3.connect(path)) as db, db:
        db.execute("CREATE TABLE metadata (name TEXT PRIMARY KEY, value TEXT NOT NULL)")
        db.executemany("INSERT INTO metadata VALUES (?,?)", metadata.items())
        db.execute("""CREATE TABLE tiles (
            zoom_level INTEGER, tile_column INTEGER, tile_row INTEGER, tile_data BLOB NOT NULL,
            PRIMARY KEY (zoom_level, tile_column, tile_row))""")
        for z in range(meta["level"], -1, -1):
            for j in range(0,image.height,SIZE):
                # The image is north-first, but MBTiles numbers rows from the south.
                tms_y = 2**z - 1 - (top + j//SIZE)
                for i in range(0,image.width,SIZE):
                    tile = image.crop((i,j,i+SIZE,j+SIZE))
                    db.execute("INSERT INTO tiles VALUES (?,?,?,?)",
                               (z, left+i//SIZE, tms_y, encode(tile,terrain)))
            if z == 0:
                break
            # Align with the parent grid before averaging. Downsample physical
            # elevations, never packed RGB bytes, to avoid false cliffs.
            dx, dy = (left%2)*SIZE, (top%2)*SIZE
            w = math.ceil((image.width+dx)/(2*SIZE))*SIZE
            h = math.ceil((image.height+dy)/(2*SIZE))*SIZE
            padded = Image.new(image.mode, (2*w,2*h))
            padded.paste(image,(dx,dy))
            image = padded.resize((w,h), Image.Resampling.BOX)
            left, top = left//2, top//2
        print(f"{path.name}: {db.execute('SELECT count(*) FROM tiles').fetchone()[0]} PNG tiles")


if __name__ == "__main__":
    manifest = json.loads((ROOT / "manifest.json").read_text())
    with TemporaryDirectory(dir=ROOT.parent) as directory:
        files = ["imagery.mbtiles", "terrain.mbtiles"]
        for filename in files:
            export(Path(directory)/filename, manifest, filename == "terrain.mbtiles")
        for filename in files:
            (Path(directory)/filename).replace(ROOT/filename)
