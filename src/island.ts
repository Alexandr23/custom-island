import {
  Cartesian3, Credit, Event, GeographicTilingScheme, HeightmapTerrainData, Rectangle,
  SingleTileImageryProvider, TerrainProvider, TileAvailability, UrlTemplateImageryProvider,
  type Request, type Viewer, type Cartographic,
} from 'cesium'

export interface Island {
  name: string
  center: [number, number]
  areaKm2: number
  peak: [number, number, number]
  summit: string
  bounds: [number, number, number, number]
  level: number
  intervals: number
  dem: string[][]
  imagery: string[][]
}

export async function loadIsland(root: string): Promise<Island> {
  const response = await fetch(`${root}/manifest.json`)
  if (!response.ok) throw new Error(`Island manifest: ${response.status}`)
  return response.json()
}

/** A sparse geographic heightmap pyramid. Missing tiles are ocean at WGS84 zero. */
export class IslandTerrain implements TerrainProvider {
  readonly tilingScheme = new GeographicTilingScheme()
  readonly errorEvent = new Event<TerrainProvider.ErrorEvent>()
  readonly credit = new Credit('Synthetic DEM')
  readonly hasWaterMask = false
  readonly hasVertexNormals = false
  readonly availability: TileAvailability
  private tiles: Set<string>[]
  private error: number
  private root: string
  private data: Island

  constructor(root: string, data: Island) {
    this.root = root
    this.data = data
    this.tiles = data.dem.map(keys => new Set(keys))
    this.error = TerrainProvider.getEstimatedLevelZeroGeometricErrorForAHeightmap(
      this.tilingScheme.ellipsoid, data.intervals + 1, 2,
    )
    this.availability = new TileAvailability(this.tilingScheme, data.level + 1)
    for (let z = 0; z <= data.level; z++) {
      this.availability.addAvailableTileRange(z, 0, 0, 2 ** (z + 1) - 1, 2 ** z - 1)
    }
  }

  getLevelMaximumGeometricError(level: number) { return this.error / 2 ** level }
  getTileDataAvailable(_x: number, _y: number, level: number) { return level <= this.data.level }
  loadTileDataAvailability() { return undefined }

  async requestTileGeometry(x: number, y: number, level: number, request?: Request) {
    const key = `${x}-${y}`
    const hasLand = this.tiles[level]?.has(key)
    const size = hasLand || level < 4 ? this.data.intervals + 1 : 33
    let buffer: Uint16Array
    if (hasLand) {
      const controller = new AbortController()
      if (request) request.cancelFunction = () => controller.abort()
      const response = await fetch(`${this.root}/dem/${level}/${key}.bin`, { signal: controller.signal })
      if (!response.ok) throw new Error(`Missing DEM tile ${level}/${key}`)
      buffer = new Uint16Array(await response.arrayBuffer())
      if (buffer.length !== size * size) throw new Error(`Invalid DEM tile ${level}/${key}`)
    } else {
      buffer = new Uint16Array(size * size)
    }
    return new HeightmapTerrainData({
      width: size, height: size, buffer,
      childTileMask: level < this.data.level ? 15 : 0,
    })
  }
}

/** Splice an offshore patch into a geographic world provider. Level 5 is the
 * first level where the patch's covering tiles are entirely in open ocean. */
export function withWorldTerrain(world: TerrainProvider, local: IslandTerrain, data: Island): TerrainProvider {
  const scheme = world.tilingScheme
  if (!(scheme instanceof GeographicTilingScheme) || scheme.getNumberOfXTilesAtLevel(0) !== 2 ||
      scheme.getNumberOfYTilesAtLevel(0) !== 1 || !world.availability) {
    throw new Error('World terrain must have availability and a 2×1 geographic root.')
  }
  const bounds = Rectangle.fromDegrees(...data.bounds)
  const patch = (x: number, y: number, z: number) =>
    !!Rectangle.intersection(bounds, scheme.tileXYToRectangle(x,y,z))
  const worldAvailability = world.availability
  class CombinedAvailability extends TileAvailability {
    computeMaximumLevelAtPosition(p: Cartographic) {
      return Rectangle.contains(bounds,p) ? data.level : worldAvailability.computeMaximumLevelAtPosition(p)
    }
    isTileAvailable(z: number, x: number, y: number) {
      return patch(x,y,z) ? z <= data.level : worldAvailability.isTileAvailable(z,x,y)
    }
    computeBestAvailableLevelOverRectangle(rectangle: Rectangle) {
      const overlap = Rectangle.intersection(bounds, rectangle)
      if (overlap && Rectangle.equals(overlap,rectangle)) return data.level
      const base = worldAvailability.computeBestAvailableLevelOverRectangle(rectangle)
      return overlap ? Math.min(base, data.level) : base
    }
  }
  return {
    availability: new CombinedAvailability(scheme, 31),
    tilingScheme: scheme, credit: world.credit, errorEvent: world.errorEvent,
    hasWaterMask: false, hasVertexNormals: false,
    getLevelMaximumGeometricError: z => world.getLevelMaximumGeometricError(z),
    getTileDataAvailable: (x,y,z) => patch(x,y,z) ? z <= data.level : world.getTileDataAvailable(x,y,z),
    loadTileDataAvailability: (x,y,z) => patch(x,y,z) ? undefined : world.loadTileDataAvailability(x,y,z),
    requestTileGeometry(x,y,z,request) {
      // Ensure the quadtree can descend even where the original ocean stopped
      // refining. Keep the world's low-LOD continents on shared ancestors.
      if (patch(x,y,z) && (z >= 5 || world.getTileDataAvailable(x,y,z) === false)) {
        return local.requestTileGeometry(x,y,z,request)
      }
      return world.requestTileGeometry(x,y,z,request)
    },
  }
}

/** Install above the host's satellite layer, in the same order as in the demo. */
export async function addIsland(viewer: Viewer, root: string, data: Island, world?: TerrainProvider) {
  const [lon, lat] = data.center
  const ocean = await SingleTileImageryProvider.fromUrl(`${root}/ocean.webp`, {
    rectangle: Rectangle.fromDegrees(lon - 6, lat - 6, lon + 6, lat + 6),
  })
  const local = new IslandTerrain(root, data)
  const terrain = world ? withWorldTerrain(world, local, data) : local
  const imagery = new UrlTemplateImageryProvider({
    url: `${root}/imagery/{z}/{x}-{y}.webp`,
    tilingScheme: terrain.tilingScheme,
    tileWidth: data.intervals, tileHeight: data.intervals,
    rectangle: Rectangle.fromDegrees(...data.bounds),
    maximumLevel: data.level,
    enablePickFeatures: false,
  })
  const present = data.imagery.map(keys => new Set(keys))
  const blank = document.createElement('canvas')
  blank.width = blank.height = 1
  const request = imagery.requestImage.bind(imagery)
  imagery.requestImage = (x,y,z,r) => present[z].has(`${x}-${y}`)
    ? request(x,y,z,r) : Promise.resolve(blank)

  viewer.terrainProvider = terrain
  viewer.scene.globe.depthTestAgainstTerrain = true
  const sea = viewer.imageryLayers.addImageryProvider(ocean)
  const land = viewer.imageryLayers.addImageryProvider(imagery)
  // Fade out the detailed near-shore water before its outer feather becomes
  // discernible as a dark spot at globe scale. The reef is part of `land`.
  const center = Cartesian3.fromDegrees(lon, lat)
  const removeFade = viewer.scene.preRender.addEventListener(() => {
    const distance = Cartesian3.distance(viewer.camera.positionWC, center)
    const t = Math.max(0, Math.min(1, (distance-580000)/750000))
    sea.alpha = 1 - t*t*(3-2*t)
  })
  return { terrain, sea, land, removeFade }
}
