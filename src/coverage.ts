import { Cartesian4, Math as CMath, PostProcessStage, type Viewer } from 'cesium'

// Same depth reconstruction as the country reveal; fills the pre-merged 30 km union.
const source = `
uniform sampler2D colorTexture;
uniform sampler2D depthTexture;
uniform sampler2D coverageMap;
uniform vec4 extent;
uniform float fillOpacity;
in vec2 v_textureCoordinates;

void main() {
  vec4 base = texture(colorTexture, v_textureCoordinates);
  out_FragColor = base;
  if (fillOpacity <= 0.0) return;
  float depth = texture(depthTexture, v_textureCoordinates).r;
  if (depth >= 1.0) return;
  vec4 eye = czm_windowToEyeCoordinates(gl_FragCoord.xy, depth);
  vec3 p = (czm_inverseView * (eye / eye.w)).xyz;
  float radius = length(p.xy);
  float lat = atan(p.z, radius * (1.0 - 0.00669438));
  float s = sin(lat);
  float n = 6378137.0 / sqrt(1.0 - 0.00669438*s*s);
  vec2 lonLat = vec2(atan(p.y, p.x), atan(p.z + 0.00669438*n*s, radius));
  vec2 uv = (lonLat - extent.xy) / (extent.zw - extent.xy);
  if (any(lessThan(uv, vec2(0.0))) || any(greaterThan(uv, vec2(1.0)))) return;
  float dist = (texture(coverageMap, uv).r * 255.0 - 128.0) * 0.25;
  // fwidth keeps the stroke ~1–2 screen px; clamp so the mask bounds
  // silhouette cannot inflate derivatives into a false rectangle outline.
  float fw = min(max(fwidth(dist), 0.02), 0.35);
  float line = 1.0 - smoothstep(0.4 * fw, 1.6 * fw, abs(dist));
  float frame = min(min(uv.x, 1.0 - uv.x), min(uv.y, 1.0 - uv.y));
  line *= smoothstep(0.0, 0.012, frame);
  float fill = fillOpacity * smoothstep(0.0, 1.4 * fw, max(dist, 0.0));
  vec3 cyan = vec3(0.0, 1.0, 1.0);
  float alpha = max(fill, line * smoothstep(0.0, 0.04, fillOpacity));
  if (alpha <= 0.0) return;
  out_FragColor = vec4(mix(base.rgb, cyan, alpha), base.a);
}`

export async function addCoverageOverlay(viewer: Viewer, root: string) {
  const feature = await fetch(`${root}/coverage.geojson`).then(r => r.json())
  const image = new Image()
  image.crossOrigin = 'anonymous'
  image.src = `${root}/coverage-mask.png`
  await image.decode()
  const [west, south, east, north] = feature.properties.bounds.map((v: number) => CMath.toRadians(v))
  const stage = new PostProcessStage({
    fragmentShader: source,
    uniforms: {
      coverageMap: image,
      extent: new Cartesian4(west, south, east, north),
      fillOpacity: 0,
    },
  })
  viewer.scene.postProcessStages.add(stage)
  return {
    update({coverage}: {coverage: number}) {
      stage.uniforms.fillOpacity = coverage
      viewer.scene.requestRender()
    },
    destroy() {
      viewer.scene.postProcessStages.remove(stage)
    },
  }
}
