# Integrate Aurelia island into another Cesium project

Step-by-step guide to reuse the kit’s terrain, imagery tiles, border posts,
coverage, and threat arrows in a separate CesiumJS app.

Serve everything over **HTTP** (not `file://`). Geographic DEM/imagery in this
kit are for the included Cesium providers. The `.mbtiles` files are optional
exports for GIS / tile servers.

---

## 1. Get the data

From this repo (or from **Export → Island kit** / `public/island-kit.zip`):

1. Copy the whole folder `public/island/` into your app’s static assets  
   (e.g. `public/island/` or `static/island/`).
2. Copy these TypeScript modules into your app (same folder is fine):

   | File | Role |
   | --- | --- |
   | `src/island.ts` | Load manifest, DEM terrain, island imagery |
   | `src/countries.ts` | Country border + fill (optional) |
   | `src/posts.ts` | Cyan border-post billboards |
   | `src/coverage.ts` | Merged 30 km cyan coverage overlay |
   | `src/arrows.ts` | Red threat arrows (SVG on top of the globe) |
   | `src/flyover.ts` | Optional promo camera + reveal timeline |

3. Copy the arrow CSS from `src/style.css` (the `#threat-arrows` rules) into
   your global stylesheet.

Your static island folder must keep this layout:

```text
island/
  manifest.json
  ocean.webp
  dem/{z}/{x}-{y}.bin
  imagery/{z}/{x}-{y}.webp
  perimeter.geojson
  us.geojson
  enemy.geojson
  countries.geojson
  country-mask.png
  us-posts.geojson
  coverage.geojson
  coverage-mask.png
  arrows.geojson
  imagery.mbtiles      # optional for Cesium; for GIS
  terrain.mbtiles      # optional for Cesium; for GIS
```

---

## 2. Cesium setup in the host project

1. Install Cesium (`cesium` npm package).
2. Expose Cesium’s `Assets`, `Workers`, `ThirdParty`, and `Widgets` at a URL
   your app can load (same idea as `vite.config.ts` in this repo with
   `CESIUM_BASE_URL`).
3. Create a **3D** `Viewer` with a **local** basemap underneath the island
   (e.g. Cesium’s bundled Natural Earth II). The island imagery is a
   transparent regional overlay. For protected networks, do **not** add Esri,
   Bing, OSM, or Cesium ion imagery/terrain — clear `Ion.defaultAccessToken`
   so Cesium’s evaluation token cannot be used by accident.

Example skeleton:

```ts
import { Viewer, Color, Ion, TileMapServiceImageryProvider } from 'cesium'
import { loadIsland, addIsland } from './island'
import { addCountryOverlay } from './countries'
import { addBorderPosts } from './posts'
import { addCoverageOverlay } from './coverage'
import { addThreatArrows } from './arrows'
import { countryAt } from './flyover'

const root = '/island' // URL path to your copied public/island folder
Ion.defaultAccessToken = '' // no ion.cesium.com
const viewer = new Viewer('map', {
  baseLayer: false,
  baseLayerPicker: false,
  geocoder: false,
  timeline: false,
  animation: false,
  scene3DOnly: true,
})
viewer.scene.globe.baseColor = Color.fromCssColorString('#09243b')
viewer.imageryLayers.addImageryProvider(
  await TileMapServiceImageryProvider.fromUrl('/cesium/Assets/Textures/NaturalEarthII/'),
)

const data = await loadIsland(root)
const layers = await addIsland(viewer, root, data) // local DEM + imagery only
viewer.scene.verticalExaggeration = 3 // use 1 for true scale
```

`addIsland` does three things:

1. Sets `viewer.terrainProvider` to the island DEM (or splices it into world terrain).
2. Adds `ocean.webp` as a soft water tint around the island.
3. Adds `imagery/{z}/{x}-{y}.webp` as a geographic overlay clipped to
   `manifest.json` bounds.

Fly the camera to `data.center` (lon/lat) to see the island.

---

## 3. Where each overlay’s data comes from

### Border posts (points)

| Need | File | Format |
| --- | --- | --- |
| Positions | `us-posts.geojson` | GeoJSON `FeatureCollection` of `Point`s |

Each feature:

- `geometry.coordinates` → `[longitude, latitude]`
- `properties.index` → draw order for the reveal animation

**How Cesium uses it** (`posts.ts`):

1. `fetch(`${root}/us-posts.geojson`)`
2. For each feature, `viewer.entities.add` a **billboard** at
   `Cartesian3.fromDegrees(lon, lat)`
3. Clamp to ground: `heightReference: HeightReference.CLAMP_TO_GROUND`
4. Keep markers on top: `disableDepthTestDistance: Number.POSITIVE_INFINITY`

Show/hide with `posts.update({ posts: 0 | 1 })` (`0` hidden, `1` all visible;
fractional values animate along the ring).

### Coverage (merged 30 km range)

| Need | File | Format |
| --- | --- | --- |
| Polygon export | `coverage.geojson` | MultiPolygon + `properties.bounds` |
| GPU mask | `coverage-mask.png` | Signed-distance field PNG |

**How Cesium uses it** (`coverage.ts`):

1. Load `coverage.geojson` only for `properties.bounds`
   (`[west, south, east, north]` in degrees).
2. Load `coverage-mask.png` as a texture.
3. Add a `PostProcessStage` that:
   - reconstructs lon/lat from the globe depth buffer
   - samples the mask inside `bounds`
   - draws soft cyan fill + thin outline

Update with `coverage.update({ coverage: 0.28 })` (demo peak opacity is `0.28`).
This draws **after** the 3D scene, so it sits above terrain and imagery.

### Threat arrows

| Need | File | Format |
| --- | --- | --- |
| Paths | `arrows.geojson` | GeoJSON `LineString`s (exactly 2 vertices each) |

Each feature:

- `id` / `properties.kind` → `"enemy"` or `"sea"`
- `geometry.coordinates` → `[[lon0, lat0], [lon1, lat1]]`  
  start = tail (far), end = tip (near the border / coast)

**How Cesium uses it** (`arrows.ts`):

1. `fetch(`${root}/arrows.geojson`)`
2. Convert both ends to `Cartesian3.fromDegrees`
3. Project to screen with `SceneTransforms.worldToWindowCoordinates`
4. Draw **solid SVG polygons** in a full-screen overlay (`#threat-arrows`)
   so arrows stay above country/coverage post-process layers
5. Pulse color on `requestAnimationFrame` while visible

Update with `arrows.update({ arrows: 1 })`. Progress `0→1` grows the shafts;
leave them at `1` for a continuous pulse.

Required CSS:

```css
#threat-arrows {
  position: fixed; inset: 0; z-index: 2; pointer-events: none; display: none;
}
#threat-arrows.is-on { display: block }
#threat-arrows polygon { stroke: none }
```

### Countries (optional)

| Need | File | Role |
| --- | --- | --- |
| Vectors | `us.geojson`, `enemy.geojson`, `countries.geojson` | Export / GIS |
| GPU mask | `country-mask.png` | Live reveal overlay |
| Bounds | `manifest.json` → `bounds` | Mask georeference |

Use `addCountryOverlay(viewer, root, data)` then
`country.update({ border: 1, opacity: 0.2 })`.

### Shoreline

| Need | File |
| --- | --- |
| Closed coast polygon | `perimeter.geojson` |

Useful for outlines, exports, or your own entities. Not required by
`addIsland` itself.

---

## 4. Wire overlays together

```ts
const country = await addCountryOverlay(viewer, root, data)
const posts = await addBorderPosts(viewer, root)
const coverage = await addCoverageOverlay(viewer, root)
const arrows = await addThreatArrows(viewer, root)

// Show finished state
const done = countryAt(/* seconds >= 9.9 */ 9.9)
country.update(done)
posts.update(done)
coverage.update(done)
arrows.update(done)

// Or drive from your own UI / timeline:
posts.update({ posts: 1 })
coverage.update({ coverage: 0.28 })
arrows.update({ arrows: 1 })
```

`countryAt(seconds)` in `flyover.ts` returns
`{ border, opacity, posts, coverage, arrows, seconds }` for the promo sequence.
You can ignore it and set those fields yourself.

Cleanup:

```ts
arrows.destroy()
coverage.destroy()
posts.destroy()
country.destroy()
layers.removeFade()
```

---

## 5. Terrain and tiles — what to use where

### In Cesium (recommended path)

| Asset | Used by | Notes |
| --- | --- | --- |
| `manifest.json` | `loadIsland` | Bounds, max level, which DEM/imagery keys exist |
| `dem/{z}/{x}-{y}.bin` | `IslandTerrain` | Little-endian `uint16` metres, 129×129, geographic tiling |
| `imagery/{z}/{x}-{y}.webp` | `UrlTemplateImageryProvider` | Same geographic scheme as the DEM |
| `ocean.webp` | `SingleTileImageryProvider` | Soft water under the island |

Do **not** point Cesium’s default quantized-mesh / Terrain-RGB pipelines at the
`.bin` files. Use `addIsland` / `IslandTerrain` from `island.ts`.

Missing DEM keys outside the island are treated as sea level (0). Missing
imagery keys return a transparent pixel.

### Optional: MBTiles for another stack

| File | Format | Use |
| --- | --- | --- |
| `imagery.mbtiles` | Web Mercator PNG, TMS rows | GIS / MapLibre / tile server overlay |
| `terrain.mbtiles` | Mapbox Terrain-RGB | Raster DEM in GIS tools |

These are **not** what the Cesium demo loads at runtime. Decode Terrain-RGB as:

```text
metres = (65536*R + 256*G + B) / 10 - 10000
```

TMS row ↔ XYZ: `tile_row = 2**zoom - 1 - xyz_y`.

---

## 6. Checklist

1. [ ] Copied entire `public/island/` to static hosting under `/island` (or your `root`)
2. [ ] Copied `island.ts`, `posts.ts`, `coverage.ts`, `arrows.ts` (+ optional modules)
3. [ ] Added `#threat-arrows` CSS
4. [ ] Cesium workers/assets URL configured
5. [ ] `loadIsland` → `addIsland` before overlays
6. [ ] Posts from `us-posts.geojson`
7. [ ] Coverage from `coverage-mask.png` + bounds in `coverage.geojson`
8. [ ] Arrows from `arrows.geojson` via SVG overlay
9. [ ] App served over HTTP; hard-refresh after asset changes

---

## 7. Quick data reference

| Drawing | Take from | Implement with |
| --- | --- | --- |
| Terrain | `dem/**` + `manifest.json` | `IslandTerrain` / `addIsland` |
| Island look | `imagery/**` + `ocean.webp` | `addIsland` imagery layers |
| Posts | `us-posts.geojson` | Entity billboards (`posts.ts`) |
| Coverage | `coverage-mask.png` + `coverage.geojson` bounds | `PostProcessStage` (`coverage.ts`) |
| Arrows | `arrows.geojson` | Screen-space SVG (`arrows.ts`) |
| Countries | `country-mask.png` + `manifest` bounds | `PostProcessStage` (`countries.ts`) |
| Coast | `perimeter.geojson` | Your polyline / export |

For the full file inventory see `KIT.md`. For generator settings see `island.json`
and the main `README.md`.
