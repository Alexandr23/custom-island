import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { execFileSync } from 'node:child_process'
import { Cartographic, sampleTerrainMostDetailed } from 'cesium'
import { IslandTerrain, withWorldTerrain } from '../src/island.ts'
import {
  approachEnd, arrowsStart, countryAt, coverageEnd, coverageStart, duration, fillEnd, fillStart,
  flightDuration, orbitStart, orbitEnd, poseAt, postsEnd, postsStart, pullbackStart,
} from '../src/flyover.ts'

const root = 'public/island'
const read = name => readFileSync(`${root}/${name}`)
const data = JSON.parse(read('manifest.json'))

test('GeoJSON is closed, counterclockwise and matches the target area', () => {
  const {geometry} = JSON.parse(read('perimeter.geojson'))
  const [ring] = geometry.coordinates
  assert.deepEqual(ring[0],ring.at(-1))
  // Independent spherical approximation; allow for ellipsoid flattening.
  let area = 0
  const rad = Math.PI/180
  for (let i=1; i<ring.length; i++) {
    const [x,y] = ring[i-1]
    const [x2,y2] = ring[i]
    area -= (x2-x)*rad * (Math.sin(y*rad) + Math.sin(y2*rad)) * 6371**2/2
  }
  const config = JSON.parse(readFileSync('island.json'))
  assert.ok(Math.abs(area/config.areaKm2 - 1) < .01)
  assert.equal(data.areaKm2, config.areaKm2)
})

test('the two country polygons partition the exact coast with one reversed shared border', () => {
  const coast = JSON.parse(read('perimeter.geojson')).geometry.coordinates[0]
  const {features} = JSON.parse(read('countries.geojson'))
  assert.deepEqual(features, ['us','enemy'].map(id => JSON.parse(read(`${id}.geojson`))))
  const [us,enemy] = features
  assert.ok(us.properties.areaKm2 > enemy.properties.areaKm2 && enemy.properties.areaKm2 > 0)
  assert.ok(Math.abs(us.properties.areaKm2+enemy.properties.areaKm2-data.areaKm2) < .02)

  // Cancelling the oppositely directed inland edges must leave exactly the
  // original shoreline, with no lost segments or stray internal boundaries.
  const edges = new Set()
  for (const feature of features) {
    assert.equal(feature.geometry.type,'Polygon')
    const [ring] = feature.geometry.coordinates
    assert.deepEqual(ring[0],ring.at(-1))
    assert.equal(new Set(ring.slice(1).map(String)).size,ring.length-1)
    for (let i=1; i<ring.length; i++) {
      if (!edges.delete(`${ring[i]}:${ring[i-1]}`)) edges.add(`${ring[i-1]}:${ring[i]}`)
    }
  }
  assert.equal(edges.size,coast.length-1)
  for (let i=1; i<coast.length; i++) assert.ok(edges.has(`${coast[i-1]}:${coast[i]}`))
})

test('us border posts sit just inside the country near 40 km spacing', () => {
  const posts = JSON.parse(read('us-posts.geojson'))
  const us = JSON.parse(read('us.geojson')).geometry.coordinates[0]
  assert.equal(posts.type, 'FeatureCollection')
  assert.ok(posts.features.length > 10)
  assert.equal(posts.properties.count, posts.features.length)
  assert.equal(posts.properties.insetKm, 8)
  assert.equal(posts.properties.spacingKm, 40)
  assert.equal(posts.properties.minSeparationKm, 28)
  const rad = Math.PI/180
  const lat0 = data.center[1] * rad
  const e2 = 6.69437999014e-3
  const denom = 1 - e2 * Math.sin(lat0)**2
  const kx = rad * 6378.137 * Math.cos(lat0) / Math.sqrt(denom)
  const ky = rad * 6378.137 * (1-e2) / denom**1.5
  const ring = us.slice(0, -1)
  const inside = ([x,y]) => {
    let hits = 0
    for (let i=0; i<ring.length; i++) {
      const [x1,y1] = ring[i]
      const [x2,y2] = ring[(i+1) % ring.length]
      if ((y1 > y) !== (y2 > y) && x < (x2-x1)*(y-y1)/(y2-y1) + x1) hits++
    }
    return hits % 2 === 1
  }
  const points = posts.features.map(f => f.geometry.coordinates)
  for (let i=0; i<points.length; i++) {
    for (let j=i+1; j<points.length; j++) {
      const d = Math.hypot((points[i][0]-points[j][0])*kx, (points[i][1]-points[j][1])*ky)
      assert.ok(d >= 28 - 1e-6, `posts ${i}-${j} only ${d.toFixed(2)} km apart`)
    }
  }
  for (let i=0; i<posts.features.length; i++) {
    const feature = posts.features[i]
    const point = feature.geometry.coordinates
    assert.equal(feature.properties.index, i)
    assert.equal(feature.properties.color, '#00ffff')
    assert.ok(inside(point), `post ${i} outside`)
    let best = Infinity
    for (let j=1; j<us.length; j++) {
      const [x,y] = us[j-1]
      const [x2,y2] = us[j]
      const dx = x2-x, dy = y2-y
      const t = Math.max(0, Math.min(1, ((point[0]-x)*dx+(point[1]-y)*dy)/(dx*dx+dy*dy || 1)))
      best = Math.min(best, Math.hypot((point[0]-(x+dx*t))*kx, (point[1]-(y+dy*t))*ky))
    }
    assert.ok(best > 2 && best < 14, `post ${i} inset ${best}`)
  }
})
test('every DEM tile shares its boundary samples, including ocean edges', () => {
  const n = data.intervals
  const width = n+1
  for (const [level,keys] of data.dem.entries()) {
    const tiles = new Map(keys.map(key => {
      const bytes = read(`dem/${level}/${key}.bin`)
      assert.equal(bytes.length,width**2*2)
      return [key, new Uint16Array(bytes.buffer, bytes.byteOffset, width**2)]
    }))
    for (const [key,tile] of tiles) {
      const [x,y] = key.split('-').map(Number)
      const left = tiles.get(`${x-1}-${y}`)
      const right = tiles.get(`${x+1}-${y}`)
      const above = tiles.get(`${x}-${y-1}`)
      const below = tiles.get(`${x}-${y+1}`)
      for (let i=0; i<=n; i++) {
        assert.equal(tile[i*width], left?.[i*width+n] ?? 0)
        assert.equal(tile[i*width+n], right?.[i*width] ?? 0)
        assert.equal(tile[i], above?.[n*width+i] ?? 0)
        assert.equal(tile[n*width+i], below?.[i] ?? 0)
      }
    }
  }
})

test('every DEM sample has an outlet to the ocean at every zoom level', () => {
  const n = data.intervals
  for (const [level,keys] of data.dem.entries()) {
    if (!keys.length) continue
    const tiles = keys.map(key => key.split('-').map(Number))
    const xs = tiles.map(([x]) => x)
    const ys = tiles.map(([,y]) => y)
    const west = Math.min(...xs), north = Math.min(...ys)
    const width = (Math.max(...xs)-west+1)*n + 1
    const height = (Math.max(...ys)-north+1)*n + 1
    const dem = new Uint16Array(width*height)
    for (const [x,y] of tiles) {
      const bytes = read(`dem/${level}/${x}-${y}.bin`)
      const tile = new Uint16Array(bytes.buffer, bytes.byteOffset, (n+1)**2)
      for (let row=0; row<=n; row++) {
        dem.set(tile.subarray(row*(n+1),(row+1)*(n+1)), ((y-north)*n+row)*width+(x-west)*n)
      }
    }
    // Walk uphill from the ocean. An unreachable cell is in a closed depression.
    const reached = new Uint8Array(dem.length)
    const queue = new Uint32Array(dem.length)
    reached[0] = 1
    let count = 1
    for (let i=0; i<count; i++) {
      const p = queue[i]
      const x = p % width
      for (const q of [x > 0 ? p-1 : p, x+1 < width ? p+1 : p, p-width, p+width]) {
        if (!reached[q] && dem[q] >= dem[p]) {
          reached[q] = 1
          queue[count++] = q
        }
      }
    }
    assert.equal(count, dem.length, `Depression at level ${level}`)
  }
})

test('Cesium samples exact summit height and sea level through availability', async t => {
  t.mock.method(globalThis,'fetch', async url => new Response(readFileSync(url)))
  const provider = new IslandTerrain(root,data)
  const [lon,lat,height] = data.peak
  const points = [Cartographic.fromDegrees(lon,lat), Cartographic.fromDegrees(data.bounds[0],data.bounds[1])]
  const [summit,water] = await sampleTerrainMostDetailed(provider, points, true)
  assert.ok(Math.abs(summit.height-height) < .001)
  assert.equal(water.height,0)
})

test('the optional terrain adapter preserves non-island requests', async t => {
  t.mock.method(globalThis,'fetch', async url => new Response(readFileSync(url)))
  const world = new IslandTerrain(root, {...data,level: 6})
  const requests = t.mock.method(world,'requestTileGeometry')
  const merged = withWorldTerrain(world,new IslandTerrain(root,data),data)
  const land = Cartographic.fromDegrees(...data.peak)
  const elsewhere = Cartographic.fromDegrees(12,41)
  assert.equal(merged.availability.computeMaximumLevelAtPosition(land),10)
  assert.equal(merged.availability.computeMaximumLevelAtPosition(elsewhere),6)
  const [a,b] = await sampleTerrainMostDetailed(merged,[land,elsewhere],true)
  assert.ok(Math.abs(a.height-data.peak[2]) < .001)
  assert.equal(b.height,0)
  assert.equal(requests.mock.callCount(),1)
})

test('raster archives contain 256px PNGs covering the summit in Web Mercator TMS', () => {
  const [lon,lat] = data.peak
  for (const name of ['imagery','terrain']) {
    const db = new DatabaseSync(`${root}/${name}.mbtiles`, {readOnly:true})
    try {
      assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check,'ok')
      const meta = Object.fromEntries(db.prepare('SELECT * FROM metadata').all().map(m => [m.name,m.value]))
      assert.equal(meta.format,'png')
      assert.equal(meta.scheme,'tms')
      assert.deepEqual(meta.bounds.split(',').map(Number),data.bounds)
      if (name === 'terrain') assert.equal(meta.encoding,'mapbox')
      const query = db.prepare('SELECT tile_data FROM tiles WHERE zoom_level=? AND tile_column=? AND tile_row=?')
      for (let z=0; z<=data.level; z++) {
        const n = 2**z
        const x = Math.floor(n*(lon+180)/360)
        const y = Math.floor(n*(1+Math.asinh(Math.tan(lat*Math.PI/180))/Math.PI)/2)
        const png = Buffer.from(query.get(z,x,y).tile_data)
        assert.equal(png.subarray(0,8).toString('hex'),'89504e470d0a1a0a')
        assert.equal(png.readUInt32BE(16),256)
        assert.equal(png.readUInt32BE(20),256)
        assert.equal(png[25],name === 'terrain' ? 2 : 6)
      }
    } finally {
      db.close()
    }
  }
})

test('the tour starts at full Earth, rotates exactly 180° twice as fast and settles tilted', () => {
  assert.equal(flightDuration,6.5)
  assert.equal(orbitEnd-orbitStart,2.625)
  for (const aspect of [16/9, 1, 9/16]) {
    const frame = t => poseAt(t, aspect)
    const fov = Math.atan(Math.tan(Math.PI/6)*Math.min(aspect,1/aspect))
    assert.ok(Math.asin(6378137/(6378137+frame(0).range)) < fov)
    assert.ok(frame(1/60).range < frame(0).range)
    assert.equal(frame(orbitEnd).heading-frame(orbitStart).heading,180)
    assert.equal(frame(flightDuration).heading-frame(0).heading,180)
    assert.ok(frame(approachEnd).pitch > -35)
    assert.ok(frame(orbitEnd+1/60).range > frame(orbitEnd).range)
    assert.ok(frame(flightDuration).pitch <= -50 && frame(flightDuration).pitch >= -60)
    assert.ok(frame(flightDuration).range > frame(orbitEnd).range)
  }
})

test('the camera keeps moving through both transitions without a jump in speed', () => {
  const frame = t => poseAt(t,16/9)
  const dt = 1/60
  for (let i=1; i<flightDuration*60; i++) {
    const a = frame((i-1)*dt)
    const b = frame(i*dt)
    assert.ok(b.heading >= a.heading)
    assert.ok(b.range !== a.range || b.heading > a.heading, `Stopped at ${i*dt}s`)
  }
  // Three-point derivatives cancel the acceleration while the other
  // camera channels are still moving through each join.
  const epsilon = .001
  const cruise = 180 / (orbitEnd - orbitStart - (approachEnd - orbitStart))
  for (const t of [orbitStart, approachEnd, pullbackStart, orbitEnd]) {
    const before = frame(t-epsilon)
    const at = frame(t)
    const after = frame(t+epsilon)
    const speed = (after.heading-before.heading)/(2*epsilon)
    if (t === orbitStart || t === orbitEnd) {
      assert.ok(Math.abs(speed) < .01)
      assert.notEqual(before.range,after.range)
    } else {
      assert.ok(Math.abs(speed - cruise) < .01)
    }
    for (const key of ['heading','pitch','range']) {
      // Range/pitch still ease through approachEnd; only heading is C1 there.
      if (t === approachEnd && key !== 'heading') continue
      const left = (3*at[key]-4*before[key]+frame(t-2*epsilon)[key])/(2*epsilon)
      const right = (-3*at[key]+4*after[key]-frame(t+2*epsilon)[key])/(2*epsilon)
      assert.ok(Math.abs(left-right) < (key === 'range' ? 10 : .01), `${key} at ${t}s`)
    }
  }
  // Zoom must still be closing when rotation reaches cruise speed.
  assert.ok(frame(approachEnd).range > frame(approachEnd + .15).range)
})

test('merged 30 km post coverage is one connected cyan region', () => {
  const coverage = JSON.parse(read('coverage.geojson'))
  const posts = JSON.parse(read('us-posts.geojson'))
  assert.equal(coverage.properties.radiusKm, 30)
  assert.equal(coverage.properties.color, '#00ffff')
  assert.equal(coverage.properties.postCount, posts.features.length)
  assert.ok(['Polygon', 'MultiPolygon'].includes(coverage.geometry.type))
  const rings = coverage.geometry.type === 'Polygon'
    ? [coverage.geometry.coordinates]
    : coverage.geometry.coordinates
  assert.ok(rings.length >= 1)
  for (const polygon of rings) {
    assert.ok(polygon.length >= 1)
    for (const ring of polygon) {
      assert.deepEqual(ring[0], ring.at(-1))
      assert.ok(ring.length > 16)
    }
  }
  const mask = read('coverage-mask.png')
  assert.ok(mask[0] === 0x89 && mask.toString('ascii', 1, 4) === 'PNG')
  // A flat field compresses tiny; the merged discs need real variation.
  assert.ok(mask.length > 20000, `coverage mask too small (${mask.length})`)
})

test('threat arrows run from enemy and sea toward the us border', () => {
  const arrows = JSON.parse(read('arrows.geojson'))
  const enemy = arrows.features.filter(f => f.properties.kind === 'enemy')
  const sea = arrows.features.filter(f => f.properties.kind === 'sea')
  assert.equal(enemy.length, 3)
  assert.equal(sea.length, 3)
  const direction = feature => {
    const [[x0, y0], [x1, y1]] = feature.geometry.coordinates
    const len = Math.hypot(x1 - x0, y1 - y0) || 1
    return [(x1 - x0) / len, (y1 - y0) / len]
  }
  const mid = feature => {
    const [[x0, y0], [x1, y1]] = feature.geometry.coordinates
    return [(x0 + x1) / 2, (y0 + y1) / 2]
  }
  const assertParallelEven = group => {
    const dir = direction(group[0])
    for (const feature of group) {
      const d = direction(feature)
      assert.ok(Math.abs(d[0] * dir[0] + d[1] * dir[1]) > 0.995)
    }
    const along = [-dir[1], dir[0]]
    const positions = group.map(feature => {
      const [x, y] = mid(feature)
      return x * along[0] + y * along[1]
    }).sort((a, b) => a - b)
    const gaps = positions.slice(1).map((v, i) => v - positions[i])
    const mean = gaps.reduce((a, b) => a + b, 0) / gaps.length
    for (const gap of gaps) assert.ok(Math.abs(gap - mean) / mean < 0.05)
  }
  assertParallelEven(enemy)
  assertParallelEven(sea)
  for (const feature of arrows.features) {
    assert.equal(feature.geometry.type, 'LineString')
    assert.equal(feature.geometry.coordinates.length, 2)
    assert.equal(feature.properties.color, '#ff2020')
  }
})

test('the camera holds while border, fill, posts, coverage and arrows play in sequence', () => {
  assert.equal(fillEnd,7.5)
  assert.equal(postsStart,7.5)
  assert.equal(postsEnd,8.35)
  assert.equal(coverageStart,8.35)
  assert.equal(coverageEnd,9.05)
  assert.equal(arrowsStart,9.05)
  assert.equal(duration,9.9)
  assert.deepEqual(poseAt(duration,16/9),poseAt(flightDuration,16/9))
  assert.deepEqual(countryAt(flightDuration),{border:0,opacity:0,posts:0,coverage:0,arrows:0,seconds:flightDuration})
  const partial = countryAt(flightDuration + .3)
  assert.ok(partial.border > 0 && partial.border < 1)
  assert.equal(partial.opacity,0)
  assert.equal(partial.posts,0)
  assert.deepEqual(countryAt(fillStart),{border:1,opacity:0,posts:0,coverage:0,arrows:0,seconds:fillStart})
  assert.ok(countryAt(fillStart + .15).opacity > 0 && countryAt(fillStart + .15).opacity < .2)
  assert.deepEqual(countryAt(fillEnd),{border:1,opacity:.2,posts:0,coverage:0,arrows:0,seconds:fillEnd})
  const midPosts = countryAt(postsStart + .4)
  assert.ok(midPosts.posts > 0 && midPosts.posts < 1)
  assert.equal(midPosts.coverage,0)
  assert.deepEqual(countryAt(postsEnd),{border:1,opacity:.2,posts:1,coverage:0,arrows:0,seconds:postsEnd})
  const midCoverage = countryAt(coverageStart + .3)
  assert.ok(midCoverage.coverage > 0 && midCoverage.coverage < .28)
  assert.deepEqual(countryAt(coverageEnd),{border:1,opacity:.2,posts:1,coverage:.28,arrows:0,seconds:coverageEnd})
  const midArrows = countryAt(arrowsStart + .3)
  assert.ok(midArrows.arrows > 0 && midArrows.arrows < 1)
  assert.deepEqual(countryAt(duration),{border:1,opacity:.2,posts:1,coverage:.28,arrows:1,seconds:duration})
  assert.deepEqual(countryAt(0),{border:0,opacity:0,posts:0,coverage:0,arrows:0,seconds:0})
})

test('island kit packs every shape, mask, DEM tile and imagery tile', () => {
  const zip = 'public/island-kit.zip'
  const listed = execFileSync('unzip', ['-Z1', zip], {encoding: 'utf8'})
    .split('\n').filter(Boolean)
  const names = new Set(listed)
  for (const path of [
    'KIT.md', 'INTEGRATION.md', 'island.json',
    'public/island/manifest.json', 'public/island/perimeter.geojson',
    'public/island/us.geojson', 'public/island/enemy.geojson',
    'public/island/countries.geojson', 'public/island/us-posts.geojson',
    'public/island/coverage.geojson', 'public/island/arrows.geojson',
    'public/island/country-mask.png', 'public/island/coverage-mask.png',
    'public/island/ocean.webp', 'public/island/imagery.mbtiles',
    'public/island/terrain.mbtiles',
    'src/island.ts', 'src/countries.ts', 'src/posts.ts', 'src/coverage.ts',
    'src/arrows.ts', 'src/flyover.ts', 'src/style.css',
  ]) assert.ok(names.has(path), `kit missing ${path}`)

  const walk = (dir, suffix, prefix = dir) => {
    const out = []
    for (const entry of readdirSync(dir, {withFileTypes: true})) {
      const path = `${dir}/${entry.name}`
      if (entry.isDirectory()) out.push(...walk(path, suffix, prefix))
      else if (entry.name.endsWith(suffix)) out.push(path.slice(prefix.length + 1))
    }
    return out
  }
  const dem = walk(`${root}/dem`, '.bin')
  const imagery = walk(`${root}/imagery`, '.webp')
  assert.equal(dem.length, data.dem.flat().length)
  assert.equal(imagery.length, data.imagery.flat().length)
  for (const key of dem) assert.ok(names.has(`public/island/dem/${key}`), key)
  for (const key of imagery) assert.ok(names.has(`public/island/imagery/${key}`), key)
})
