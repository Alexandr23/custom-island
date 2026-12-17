import './style.css'
import {
  Cartesian3, Color, Ion, TileMapServiceImageryProvider, UrlTemplateImageryProvider, Viewer,
  createWorldTerrainAsync,
} from 'cesium'
import {
  ChevronDown, Download, EyeOff, FileSpreadsheet, Globe, Layers, LocateFixed, Mountain,
  Package, Pause, Pentagon, Play, Scan, X, createIcons,
} from 'lucide'
import { addIsland, loadIsland } from './island.ts'
import { addCountryOverlay } from './countries.ts'
import { addCoverageOverlay } from './coverage.ts'
import { addBorderPosts } from './posts.ts'
import { addThreatArrows } from './arrows.ts'
import { applyPose, countryAt, duration, homePose, renderFlyover, stageAt } from './flyover.ts'

const icons = {
  ChevronDown, Download, EyeOff, FileSpreadsheet, Globe, Layers, LocateFixed, Mountain,
  Package, Pause, Pentagon, Play, Scan, X,
}
const $ = (id: string) => document.getElementById(id)!
const input = (id: string) => $(id) as HTMLInputElement
const root = '/island'
const clockTime = (t: number) => `00:${String(Math.floor(t)).padStart(2,'0')}`
let timeout: number
function notice(text: string, ms = 2200) {
  clearTimeout(timeout)
  $('notice').textContent = text
  $('notice').hidden = false
  if (ms) timeout = window.setTimeout(() => { $('notice').hidden = true }, ms)
}

function menus(active = '') {
  for (const id of ['layers','export']) {
    $(id).setAttribute('aria-expanded', String(active === id))
    $(`${id}-menu`).hidden = active !== id
  }
}

async function setup() {
  createIcons({ icons })
  $('duration').textContent = clockTime(duration)
  input('time').max = String(duration)
  const data = await loadIsland(root)
  document.title = `${data.name} · Terrascope`
  for (const id of ['layers','export']) {
    $(id).onclick = () => menus($(`${id}-menu`).hidden ? id : '')
  }
  document.addEventListener('pointerdown', event => {
    if (!(event.target as Element).closest('.tools')) menus()
  })
  const viewer = new Viewer('map', {
    baseLayer: false, baseLayerPicker: false, geocoder: false, homeButton: false,
    sceneModePicker: false, navigationHelpButton: false, animation: false, timeline: false,
    fullscreenButton: false, infoBox: false, selectionIndicator: false,
    scene3DOnly: true, requestRenderMode: true, maximumRenderTimeChange: Infinity,
  })
  const { scene, camera, canvas } = viewer
  const { globe, screenSpaceCameraController: controls } = scene
  globe.baseColor = Color.fromCssColorString('#09243b')
  globe.maximumScreenSpaceError = 1.5
  globe.tileCacheSize = 400
  globe.showGroundAtmosphere = false
  scene.fog.enabled = false
  if (scene.sun) scene.sun.show = false
  if (scene.moon) scene.moon.show = false
  controls.minimumZoomDistance = 120
  const aspect = () => canvas.clientWidth / canvas.clientHeight
  let atHome = true
  function home() {
    atHome = true
    camera.cancelFlight()
    applyPose(viewer, data.center, homePose(aspect()))
  }
  home()
  new ResizeObserver(() => { if (atHome) home() }).observe(canvas)
  const fallback = await TileMapServiceImageryProvider.fromUrl('/cesium/Assets/Textures/NaturalEarthII/')
  viewer.imageryLayers.addImageryProvider(fallback)
  const satellite = viewer.imageryLayers.addImageryProvider(new UrlTemplateImageryProvider({
    url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
    credit: 'Esri, Maxar, Earthstar Geographics, and the GIS User Community',
    maximumLevel: 18,
    enablePickFeatures: false,
  }))
  const token = import.meta.env.VITE_CESIUM_ION_TOKEN
  if (token) Ion.defaultAccessToken = token
  const world = token ? await createWorldTerrainAsync().catch(() => {
    notice('World terrain unavailable. Using the local island DEM.')
    return undefined
  }) : undefined
  await addIsland(viewer, root, data, world)
  const country = await addCountryOverlay(viewer, root, data)
  const posts = await addBorderPosts(viewer, root)
  const coverage = await addCoverageOverlay(viewer, root)
  const arrows = await addThreatArrows(viewer, root)
  function showReveal(visible: boolean) {
    input('country').checked = visible
    input('posts').checked = visible
    input('coverage').checked = visible
    input('arrows').checked = visible
    const state = countryAt(visible ? duration : 0)
    country.update(state)
    posts.update(state)
    coverage.update(state)
    arrows.update(state)
  }
  input('country').onchange = () => {
    country.update(countryAt(input('country').checked ? duration : 0))
  }
  input('posts').onchange = () => {
    posts.update({ posts: input('posts').checked ? 1 : 0 })
  }
  input('coverage').onchange = () => {
    coverage.update({ coverage: input('coverage').checked ? .28 : 0 })
  }
  input('arrows').onchange = () => {
    arrows.update(countryAt(input('arrows').checked ? duration : 0))
  }
  let ring: Promise<number[][]> | undefined
  function getRing(): Promise<number[][]> {
    ring ??= fetch(`${root}/perimeter.geojson`).then(r => r.json()).then(f => f.geometry.coordinates[0])
    return ring
  }
  $('csv').onclick = async () => {
    const points = await getRing()
    const blob = new Blob(['longitude,latitude\n',points.map(p => p.join(',')).join('\n')], {type:'text/csv'})
    const a = document.createElement('a')
    a.download = 'perimeter.csv'
    a.href = URL.createObjectURL(blob)
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 1000)
    menus()
  }
  input('outline').onchange = async () => {
    const points = await getRing()
    if (!viewer.entities.getById('coast')) {
      viewer.entities.add({ id: 'coast', polyline: {
        positions: Cartesian3.fromDegreesArray(points.flat()),
        width: 2.5, clampToGround: true, material: Color.fromCssColorString('#87ffdf'),
      }})
    }
    viewer.entities.getById('coast')!.show = input('outline').checked
    scene.requestRender()
  }
  input('satellite').onchange = () => {
    satellite.show = input('satellite').checked
    scene.requestRender()
  }
  function relief() {
    scene.verticalExaggeration = Number(input('relief').value)
    $('factor').textContent = `${scene.verticalExaggeration}×`
    scene.requestRender()
  }
  input('relief').oninput = relief
  relief()
  canvas.addEventListener('pointerdown', () => { atHome = false })
  canvas.addEventListener('wheel', () => { atHome = false }, {passive: true})

  let time = 0, start = 0, playing = false, raf = 0
  function draw() {
    const state = countryAt(time)
    renderFlyover(viewer, data.center, time, country)
    posts.update(state)
    coverage.update(state)
    arrows.update(state)
    input('time').value = String(time)
    $('clock').textContent = `${clockTime(time)} / ${clockTime(duration)}`
    $('stage').textContent = stageAt(time)
  }
  function stop(reset: boolean) {
    playing = false
    cancelAnimationFrame(raf)
    controls.enableInputs = true
    document.body.classList.remove('tour','clean')
    $('player').hidden = true
    showReveal(!reset)
    if (reset) home()
    scene.requestRender()
  }
  function tick(now: number) {
    time = Math.min(duration, Math.max(0,(now-start)/1000))
    draw()
    if (time >= duration && document.body.classList.contains('clean')) setPlaying(false)
    else if (time >= duration) stop(false)
    else raf = requestAnimationFrame(tick)
  }
  function setPlaying(value: boolean) {
    playing = value
    $('pause').setAttribute('aria-label',playing ? 'Pause flyover' : 'Resume flyover')
    $('pause').innerHTML = playing ? '<i data-lucide="pause"></i>' : '<i data-lucide="play"></i>'
    createIcons({icons})
    if (playing) {
      start = performance.now()-time*1000
      raf = requestAnimationFrame(tick)
    } else cancelAnimationFrame(raf)
  }
  function play(seconds = 0, paused = false) {
    atHome = false
    menus()
    document.body.classList.add('tour')
    controls.enableInputs = false
    $('player').hidden = false
    time = seconds
    draw()
    setPlaying(!paused)
  }
  input('time').oninput = () => {
    time = Number(input('time').value)
    start = performance.now()-time*1000
    draw()
  }
  $('pause').onclick = () => setPlaying(!playing)
  $('stop').onclick = () => stop(true)
  $('hide').onclick = () => document.body.classList.add('clean')
  canvas.addEventListener('click', () => document.body.classList.remove('clean'))
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') {
      menus()
      if (!$('player').hidden) stop(true)
    }
    if ($('player').hidden) return
    if (e.key.toLowerCase() === 'h') document.body.classList.toggle('clean')
    if (e.code === 'Space') { e.preventDefault(); setPlaying(!playing) }
  })
  const playButton = $('play') as HTMLButtonElement
  playButton.onclick = () => play()
  playButton.disabled = false
  const query = new URLSearchParams(location.search)
  if (query.has('clean')) document.body.classList.add('clean')
  if (query.has('time')) play(Math.min(duration, Math.max(0, Number(query.get('time')) || 0)), true)
  scene.requestRender()
}

setup().catch(error => {
  console.error(error)
  notice(`Map unavailable: ${error.message}`,0)
})
