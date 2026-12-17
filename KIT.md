# Island kit contents

Unpack this archive at a project root, run `npm ci && npm run dev`, and serve
over HTTP. Copy `public/island/` plus the Cesium modules under `src/` into
another CesiumJS app to reproduce the same drawings, DEM and imagery.

## Shapes and overlays

- `public/island/perimeter.geojson — closed island shoreline`
- `public/island/us.geojson / enemy.geojson / countries.geojson — country polygons`
- `public/island/us-posts.geojson — cyan border-post points`
- `public/island/coverage.geojson + coverage-mask.png — merged 30 km post range`
- `public/island/arrows.geojson — 3 enemy + 3 sea threat arrows`
- `public/island/country-mask.png — signed-distance country reveal overlay`

## Terrain and tiles

- `public/island/dem/**` — 279 geographic heightmap tiles (`.bin`)
- `public/island/imagery/**` — 347 geographic imagery tiles (`.webp`)
- `public/island/ocean.webp` — water tint under the island imagery
- `public/island/manifest.json` — bounds, peak, tile index lists
- `public/island/imagery.mbtiles` — Web Mercator RGBA overlay archive
- `public/island/terrain.mbtiles` — Web Mercator Terrain-RGB DEM archive

## Settings and code

- `island.json` — generator settings (coast, mountains, country split)
- `src/island.ts` — Cesium terrain + imagery provider
- `src/countries.ts` / `posts.ts` / `coverage.ts` / `arrows.ts` — overlays
- `src/flyover.ts` — promo camera + reveal timeline
- `src/style.css` — threat-arrow SVG styling
- `tools/*.py` — regenerate shapes, DEM, imagery and this kit
- `INTEGRATION.md` — step-by-step reuse in another Cesium project

The demo does not call remote tile or terrain APIs (no Esri, no Cesium ion).
Third-party satellite basemap and Cesium World Terrain are not redistributed.
