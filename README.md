# Terrascope · Aurelia Island

The island is fictional. Its shoreline, elevation and satellite-style surface are
generated together. The demo runs fully offline after `npm ci`: local DEM,
local island imagery, and Cesium’s bundled Natural Earth II basemap. No map
key is required, and the app does not call Esri, Cesium ion, or other remote
tile services.

## Run

Use Node 22.17+ and a WebGL 2 browser. The generated island is included.

```sh
npm ci
npm run dev
```

`npm test` checks the perimeter, country partition, DEM boundaries, terrain sampling,
world-provider delegation, raster MBTiles and flyover. `npm run build` produces a static site in `dist/`
for serving at the origin root. Serve via HTTP, not `file://`.

The default provider serves the island DEM and zero elevation everywhere else.
Remote world terrain and satellite basemaps are intentionally disabled so a
protected / air-gapped network sees no outbound map traffic. Cesium’s bundled
default ion access token is cleared at startup.

## Change the island

Edit `island.json`. Use a Python 3.13 environment for regeneration:

```sh
python3 -m venv .venv
source .venv/bin/activate
python3 -m pip install -r requirements.txt
npm run generate
npm test
```

Reload after generation finishes. The generator replaces the generated tile
directories. Keep experimental shapes as separate copies of `island.json`.

- `center`: longitude, latitude in degrees. The original is 129.25° W, 14.5° S.
- `outline`: ordered, non-crossing `[east, north]` control points around the island in nominal km. The path closes automatically. A spline and seeded distance-field distortion form bays. Only the largest connected coastline is kept. The result is scaled to `areaKm2` on WGS84.
- `mountains`: `[east, north, width, weight]` in the same pre-scaling coordinate frame. A higher weight makes a mountain more prominent. `peakMeters` sets the tallest sample after erosion.
- `summitSolidity`: how much of the eroded main mountain to replace with continuous rising slopes. `0` keeps the original valleys, `1` gives the smoothest ascent, and `0.87` retains some smaller ridges. This fades out into the foothills.
- `foothillSmoothingKm`: smoothing radius outside the summit, in kilometres. The default is `2.4`; use `0` for rougher hills. The generator fills enclosed depressions at every terrain level regardless of smoothing.
- `seed` changes the coast, valleys and vegetation. `coastRoughness` and `relief` scale shoreline noise and terrain texture respectively. Start near 1. The display-only exaggeration in Layers does not change stored heights.

The default controls and framing are designed for a single island about 350 km
across, well away from existing land, poles and the date line. If moving far,
check the 12° water feather, the level-5 world splice, the geographic label in
`index.html`, and the camera distances in `src/flyover.ts`.

## Countries

**Export → Both countries** downloads `public/island/countries.geojson`, a
WGS84 FeatureCollection. `us.geojson` and `enemy.geojson` are also available
individually. Each polygon uses the original shoreline coordinates and the
same inland border in opposite directions. The larger country is `us`.
`us-posts.geojson` places sharp cyan (`#00ffff`) circles with a black outline
just inside that border, about 40 km apart along the ring and inset 8 km.
`coverage.geojson` and `coverage-mask.png` are the merged 30 km range discs
around those posts (soft cyan fill plus outline). `arrows.geojson` has six
parallel red threat arrows (3 from the enemy border, 3 from the sea). **Layers**
toggles show finished overlays without playing the tour.

To move the border, edit `countrySplit` in `island.json`: `angleDegrees` is
the direction perpendicular to the cut, counterclockwise from east; `offsetKm`
is the distance from the center along that direction; `bendKm` controls
meanders. The generator finds a nearby cut that meets the shore twice.
Run `npm run countries` followed by `npm run kit` to update the split and ZIP
without regenerating the terrain. `npm run generate` also includes this step.
The overlay uses `country-mask.png`, generated from `us.geojson` on the
island grid, so no borders or stripes are baked into the satellite tiles.

## Raster MBTiles

**Export** provides two independent SQLite archives. Both contain 256×256 PNG
tiles in Web Mercator (EPSG:3857), levels 0–10. Rows follow TMS, so use
`tile_row = 2**zoom - 1 - xyz_y` when querying with XYZ coordinates.

- `public/island/imagery.mbtiles`: RGBA overlay of the island and reefs. Place it above a basemap. The ocean outside the reef is transparent; the demo's separate camera-dependent water tint and third-party satellite imagery are not embedded.
- `public/island/terrain.mbtiles`: physical elevation in Mapbox Terrain-RGB format. Decode metres as `(65536*R + 256*G + B)/10 - 10000`. Zero is sea level. Use a raster DEM source, not a visible color layer. Reprojection samples pixel centers, so elevations may differ slightly from the original DEM grid vertices.

`npm run generate` rebuilds both archives and the ZIP. `npm run mbtiles` alone
re-exports the current local tiles without regenerating the island. The browser
demo still uses its geographic heightmaps for Cesium terrain and clamping;
the MBTiles files are portable outputs for GIS apps or a tile server.

## Reuse

Copy all of `public/island/` to your static assets (polygons, masks, DEM bins,
imagery tiles, ocean tint, MBTiles and `manifest.json`). Copy `src/island.ts`,
`src/countries.ts`, `src/posts.ts`, `src/coverage.ts`, `src/arrows.ts`,
`src/flyover.ts`, and the `#threat-arrows` rules from `src/style.css` into a
CesiumJS project. `KIT.md` in the ZIP lists every required file.
Configure Cesium's workers and assets as usual (see `vite.config.ts`). Call once
on a 3D `Viewer` with a basemap:

```ts
import { loadIsland, addIsland } from './island.ts'
import { addCountryOverlay } from './countries.ts'
import { addBorderPosts } from './posts.ts'
import { addCoverageOverlay } from './coverage.ts'
import { addThreatArrows } from './arrows.ts'
import { countryAt, renderFlyover } from './flyover.ts'

const root = '/island'
const data = await loadIsland(root)
const layers = await addIsland(viewer, root, data)
const country = await addCountryOverlay(viewer, root, data)
const posts = await addBorderPosts(viewer, root)
const coverage = await addCoverageOverlay(viewer, root)
const arrows = await addThreatArrows(viewer, root)
viewer.scene.verticalExaggeration = 3 // 1 for true scale
const state = countryAt(0)
renderFlyover(viewer, data.center, 0, country)
posts.update(state)
coverage.update(state)
arrows.update(state)
```

If the host already has a resolved `CesiumTerrainProvider`, pass it as the
fourth argument of `addIsland` to retain it outside the patch. The adapter
requires a 2×1 geographic root and tile availability. Use the default world
terrain options without vertex normals or water masks. Keep the viewer alive
for the life of the layers; if removing them manually, call `arrows.destroy()`,
`coverage.destroy()`, `posts.destroy()`, `country.destroy()`,
`layers.removeFade()` and restore the original provider.

- `public/island/perimeter.geojson` is the authoritative closed WGS84 polygon, ordered `[longitude, latitude]`. Export also offers CSV. Rasterization introduces about one sample of shore uncertainty.
- `manifest.json` stores bounds, peak coordinates, tile indices and elevation metadata. `dem/{z}/{x}-{y}.bin` is little-endian unsigned 16-bit metres above the ellipsoid, row-major north to south, west to east. Each 129×129 tile shares its outer row and column with adjacent tiles. Geographic levels 0–10 reach about 148 × 152 m spacing. These are heightmaps for the supplied `TerrainProvider`, not quantized mesh.
- `imagery/{z}/{x}-{y}.webp` uses the same geographic tile scheme. The alpha channel blends shallow reefs with `ocean.webp` and the underlying satellite imagery. The island's shading is baked, not a live sun simulation. This is regional terrain, not metre-resolution imagery.
- For Cesium entities use `HeightReference.CLAMP_TO_GROUND` or `polyline.clampToGround`. For physical heights use `sampleTerrainMostDetailed(viewer.terrainProvider, positions)`. View exaggeration affects the rendered surface only.

## Promo playback

Play flyover runs for 9.9 seconds. It starts with the full Earth in frame and
zooms toward the island while rotation eases in (0–3.55 s), turns exactly
180° (2–4.625 s), and settles to a ~55° look-down (3.775–6.5 s). Zoom keeps
moving past the start of cruise rotation so the handoff does not pause. The
camera then holds that tilt while the full `us` boundary draws (6.5–7.15 s),
broad diagonal green stripes fade to 20% opacity (7.15–7.5 s), cyan border
posts appear along the ring at ~40 km spacing (7.5–8.35 s), the merged 30 km
cyan coverage fades in (8.35–9.05 s), and fat red pulsating threat arrows draw
in from the enemy and the sea (9.05–9.9 s).
Space pauses/resumes, H hides/restores controls, Escape returns home. Click
the globe to restore hidden controls. Clean mode holds the final frame.

Open `/?time=0&clean` to stage the first frame, wait for the tiles, then press
Space. Change `time` to a fractional second to inspect any frame. For external
capture, call `renderFlyover(viewer, data.center, frameIndex / fps, country)` per frame
at a fixed canvas size. Allow imagery and terrain to finish loading before
capturing; the camera path is deterministic, network timing and third-party
imagery are not. Retain required provider credits and confirm imagery usage
rights for your promo before publication.

`npm run kit` refreshes **Export → Island kit** (`public/island-kit.zip` and
an unpacked `public/island-kit/`) after code edits. Regeneration also runs this
command. The kit is validated before packing and includes:

- all GeoJSON shapes (perimeter, us, enemy, countries, posts, coverage, arrows)
- reveal masks (`country-mask.png`, `coverage-mask.png`)
- full geographic DEM (`dem/**`) and imagery (`imagery/**`) plus `ocean.webp`
- both MBTiles archives, `manifest.json`, `island.json` and the Cesium overlay code

It does not redistribute third-party satellite or world terrain data. See
`KIT.md` inside the ZIP for the inventory.
