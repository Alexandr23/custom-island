import { Cartesian3, Color, SceneTransforms, type Viewer } from 'cesium'

const dim = Color.fromCssColorString('#ff1414')
const bright = Color.fromCssColorString('#ff3b3b')
const hot = Color.fromCssColorString('#ffd0d0')
const pulsePeriodSec = 2.6
const halfWidth = 8

function mix(a: Cartesian3, b: Cartesian3, t: number) {
  return Cartesian3.lerp(a, b, t, new Cartesian3())
}

function pulseColor(nowMs: number) {
  const u = 0.5 + 0.5 * Math.sin((nowMs / 1000) * Math.PI * 2 / pulsePeriodSec)
  const mid = Color.lerp(dim, bright, u, new Color())
  return Color.lerp(mid, hot, u * u * 0.85, new Color())
}

function arrowPolygon(x0: number, y0: number, x1: number, y1: number, hw: number) {
  const dx = x1 - x0
  const dy = y1 - y0
  const len = Math.hypot(dx, dy) || 1
  const ux = dx / len
  const uy = dy / len
  const px = -uy
  const py = ux
  const head = Math.min(len * 0.28, hw * 3.2)
  const shaft = Math.max(0, len - head)
  const headHalf = hw * 2.15
  const sx = x0 + ux * shaft
  const sy = y0 + uy * shaft
  return [
    [x0 + px * hw, y0 + py * hw],
    [sx + px * hw, sy + py * hw],
    [sx + px * headHalf, sy + py * headHalf],
    [x1, y1],
    [sx - px * headHalf, sy - py * headHalf],
    [sx - px * hw, sy - py * hw],
    [x0 - px * hw, y0 - py * hw],
  ].map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ')
}

export async function addThreatArrows(viewer: Viewer, root: string) {
  const collection = await fetch(`${root}/arrows.geojson`).then(r => r.json())
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.id = 'threat-arrows'
  svg.setAttribute('aria-hidden', 'true')
  document.body.appendChild(svg)

  const arrows = collection.features.map((feature: {
    id: string
    geometry: { coordinates: [number, number][] }
  }) => {
    const [start, end] = feature.geometry.coordinates.map(
      ([lon, lat]) => Cartesian3.fromDegrees(lon, lat),
    )
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'polygon')
    path.dataset.id = feature.id
    svg.appendChild(path)
    return { start, end, path }
  })

  let grow = 0
  let visible = false
  let raf = 0

  function paint() {
    const { canvas, scene } = viewer
    const w = canvas.clientWidth
    const h = canvas.clientHeight
    svg.setAttribute('viewBox', `0 0 ${w} ${h}`)
    svg.setAttribute('width', String(w))
    svg.setAttribute('height', String(h))
    const tint = pulseColor(performance.now()).toCssColorString()
    for (const arrow of arrows) {
      const tip = mix(arrow.start, arrow.end, Math.max(0.04, grow))
      const a = SceneTransforms.worldToWindowCoordinates(scene, arrow.start)
      const b = SceneTransforms.worldToWindowCoordinates(scene, tip)
      if (!a || !b || grow <= 0) {
        arrow.path.setAttribute('visibility', 'hidden')
        continue
      }
      arrow.path.setAttribute('visibility', 'visible')
      arrow.path.setAttribute('points', arrowPolygon(a.x, a.y, b.x, b.y, halfWidth))
      arrow.path.setAttribute('fill', tint)
    }
  }

  function loop() {
    if (!visible) return
    paint()
    raf = requestAnimationFrame(loop)
  }

  function setVisible(on: boolean) {
    if (on === visible) {
      if (on) paint()
      return
    }
    visible = on
    svg.classList.toggle('is-on', on)
    cancelAnimationFrame(raf)
    if (on) raf = requestAnimationFrame(loop)
    else {
      for (const arrow of arrows) arrow.path.setAttribute('visibility', 'hidden')
    }
  }

  return {
    update({arrows: progress}: {arrows: number, seconds?: number}) {
      grow = Math.min(1, progress / .45)
      setVisible(progress > 0)
    },
    destroy() {
      setVisible(false)
      svg.remove()
    },
  }
}
