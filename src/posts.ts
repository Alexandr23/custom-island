import {
  Cartesian3, Color, HeightReference, VerticalOrigin, type Viewer,
} from 'cesium'

function marker() {
  const size = 64
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = size
  const g = canvas.getContext('2d')!
  g.clearRect(0, 0, size, size)
  g.beginPath()
  g.arc(size / 2, size / 2, 18, 0, Math.PI * 2)
  g.fillStyle = '#00ffff'
  g.fill()
  g.lineWidth = 5
  g.strokeStyle = '#000000'
  g.stroke()
  return canvas
}

export async function addBorderPosts(viewer: Viewer, root: string) {
  const collection = await fetch(`${root}/us-posts.geojson`).then(r => r.json())
  const image = marker()
  const entities = collection.features.map((feature: {
    geometry: { coordinates: [number, number] }
    properties: { index: number }
  }) => viewer.entities.add({
    id: `post-${feature.properties.index}`,
    position: Cartesian3.fromDegrees(...feature.geometry.coordinates),
    billboard: {
      image,
      width: 14,
      height: 14,
      color: Color.WHITE,
      verticalOrigin: VerticalOrigin.CENTER,
      heightReference: HeightReference.CLAMP_TO_GROUND,
      disableDepthTestDistance: Number.POSITIVE_INFINITY,
      show: false,
    },
  }))

  return {
    count: entities.length as number,
    update({posts}: {posts: number}) {
      const progress = posts * entities.length
      for (let i = 0; i < entities.length; i++) {
        const mark = entities[i].billboard!
        if (progress >= i + 1) {
          mark.show = true
          mark.color = Color.WHITE
        } else if (progress > i) {
          mark.show = true
          mark.color = Color.WHITE.withAlpha(Math.max(.35, progress - i))
        } else {
          mark.show = false
        }
      }
      viewer.scene.requestRender()
    },
    destroy() {
      for (const entity of entities) viewer.entities.remove(entity)
    },
  }
}
