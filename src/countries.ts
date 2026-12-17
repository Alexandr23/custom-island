import { Cartesian2, Cartesian4, Math as CMath, PostProcessStage, type Viewer } from 'cesium'
import type { Island } from './island.ts'

// Reconstruct the visible surface from Cesium depth, including exaggerated
// elevations, without taking another texture unit from the globe's tile pass.
const source = `
uniform sampler2D colorTexture;
uniform sampler2D depthTexture;
uniform sampler2D countryMap;
uniform vec4 extent;
uniform vec2 resolutionPx;
uniform float progress;
uniform float fillOpacity;
in vec2 v_textureCoordinates;

void main() {
  vec4 base = texture(colorTexture, v_textureCoordinates);
  out_FragColor = base;
  if (progress <= 0.0) return;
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
  vec2 px = uv * resolutionPx;
  float scale = max(1.0, max(length(dFdx(px)), length(dFdy(px))));
  if (any(lessThan(uv, vec2(0.0))) || any(greaterThan(uv, vec2(1.0)))) return;

  vec2 field = texture(countryMap, uv).rg * 255.0;
  float dist = (field.r - 128.0) * 0.25;
  float phase = (field.g - 1.0) / 254.0;
  float ink = step(0.5, field.g) * step(phase, progress);
  float edge = abs(dist) / scale;
  float line = ink * (1.0 - smoothstep(1.25, 2.1, edge));
  float halo = ink * (1.0 - smoothstep(1.9, 3.4, edge));
  float tip = (1.0 - smoothstep(0.0, 0.022, progress-phase)) * (1.0-step(1.0,progress));

  // Alternate green tones, not opacity, so both bands finish at 20%.
  float bands = smoothstep(-0.12, 0.12, sin((px.x-px.y) * 0.034));
  vec3 stripe = mix(vec3(0.0,0.42,0.16), vec3(0.15,1.0,0.38), bands);
  vec3 stroke = mix(vec3(0.27,1.0,0.56), vec3(0.94,1.0,0.92), tip);
  vec3 color = mix(mix(stripe, vec3(0.0,0.16,0.1), halo), stroke, line);
  float alpha = max(fillOpacity * step(0.0,dist), max(0.55*halo, line));
  out_FragColor = vec4(mix(base.rgb, color, alpha), base.a);
}`

export async function addCountryOverlay(viewer: Viewer, root: string, data: Island) {
  const image = new Image()
  image.crossOrigin = 'anonymous'
  image.src = `${root}/country-mask.png`
  await image.decode()
  const [west,south,east,north] = data.bounds.map(v => CMath.toRadians(v))
  const stage = new PostProcessStage({
    fragmentShader: source,
    uniforms: {
      countryMap: image, extent: new Cartesian4(west,south,east,north),
      resolutionPx: new Cartesian2(image.width,image.height),
      progress: 0, fillOpacity: 0,
    },
  })
  viewer.scene.postProcessStages.add(stage)
  return {
    update({border,opacity}: {border: number, opacity: number}) {
      stage.uniforms.progress = border
      stage.uniforms.fillOpacity = opacity
      viewer.scene.requestRender()
    },
    destroy() {
      viewer.scene.postProcessStages.remove(stage)
    },
  }
}
