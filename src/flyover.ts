import { Cartesian3, HeadingPitchRange, Math as CMath, Matrix4, type Viewer } from 'cesium'

export interface Pose {
  heading: number
  pitch: number
  range: number
  east: number
  north: number
}

export const flightDuration = 6.5
export const fillStart = flightDuration + .65
export const fillEnd = fillStart + .35
export const postsStart = fillEnd
export const postsEnd = 8.35
export const coverageStart = postsEnd
export const coverageEnd = 9.05
export const arrowsStart = coverageEnd
export const duration = 9.9
export const orbitStart = 2
export const orbitEnd = 4.625
const ramp = .85
export const approachEnd = orbitStart + ramp
export const pullbackStart = orbitEnd - ramp
// Keep zooming past the heading cruise join so the spin does not feel paused.
const zoomEnd = approachEnd + .7
export const stages = [
  'Approach', 'Island orbit', 'Settle', 'Border', 'Our country', 'Border posts', 'Coverage',
  'Threat arrows',
]
export function stageAt(t: number) {
  if (t >= arrowsStart) return stages[7]
  if (t >= coverageStart) return stages[6]
  if (t >= postsStart) return stages[5]
  if (t >= fillStart) return stages[4]
  if (t >= flightDuration) return stages[3]
  return stages[t < orbitStart ? 0 : t < pullbackStart ? 1 : 2]
}

export function homePose(aspect: number): Pose {
  const portrait = aspect < .95
  return {
    heading: 0, pitch: -59,
    range: portrait ? 395000 / aspect : Math.max(552000, 328000 * aspect),
    east: 0, north: 0,
  }
}

const ease = (t: number) => t*t*t*(10 + t*(-15 + 6*t))
const mix = (a: number, b: number, t: number) => a + (b-a)*t

export function countryAt(seconds: number) {
  const border = CMath.clamp((seconds-flightDuration)/(fillStart-flightDuration), 0, 1)
  const opacity = .2 * ease(CMath.clamp((seconds-fillStart)/(fillEnd-fillStart), 0, 1))
  const posts = CMath.clamp((seconds-postsStart)/(postsEnd-postsStart), 0, 1)
  const coverage = .28 * ease(CMath.clamp((seconds-coverageStart)/(coverageEnd-coverageStart), 0, 1))
  const arrows = CMath.clamp((seconds-arrowsStart)/(duration-arrowsStart), 0, 1)
  return { border, opacity, posts, coverage, arrows, seconds }
}

export function blendPose(a: Pose, b: Pose, t: number): Pose {
  return {
    heading: mix(a.heading, b.heading, t),
    pitch: mix(a.pitch, b.pitch, t),
    range: Math.exp(mix(Math.log(a.range), Math.log(b.range), t)),
    east: mix(a.east, b.east, t),
    north: mix(a.north, b.north, t),
  }
}

// Each smoothstep velocity ramp covers half the distance of constant
// rotation. Count both ramps in the half-turn, not as extra rotation.
function headingAt(t: number) {
  const speed = 180 / (orbitEnd - orbitStart - ramp)
  const arc = (seconds: number) => {
    const u = Math.max(0, seconds / ramp)
    return speed * ramp * u**3 * (1 - .5*u)
  }
  if (t < approachEnd) return arc(t - orbitStart)
  if (t > pullbackStart) return 180 - arc(orbitEnd - t)
  return speed * (t - orbitStart - ramp/2)
}

/** Pure timeline: render the same frame at any playback speed or capture FPS. */
export function poseAt(seconds: number, aspect: number): Pose {
  const t = Math.min(flightDuration, Math.max(0, seconds))
  const shortAxis = Math.min(aspect, 1/aspect)
  const halfFov = Math.atan(Math.tan(Math.PI/6)*shortAxis)
  const heading = headingAt(t)
  const orbit = {
    heading, pitch: -24, range: 380000 / Math.min(1,aspect),
    east: 0, north: 0,
  }
  if (t < zoomEnd) {
    const earth = {
      heading, pitch: -88, range: 6378137*(1/Math.sin(halfFov*.85)-1),
      // Keep the look-at on the island so the zoom stays centered.
      east: 0, north: 0,
    }
    const u = t/zoomEnd
    // Lead the ease so motion is already up on frame one; finish after cruise starts.
    return blendPose(earth, orbit, ease(u) + .28*u*(1-u)**2)
  }
  if (t <= pullbackStart) return orbit
  // Half the previous settle tilt: still oblique, closer to overhead for the border.
  const finish = {
    heading, pitch: -55, range: Math.max(445000, aspect*290000)/Math.min(1,aspect),
    east: 0, north: 0,
  }
  return blendPose(orbit, finish, ease((t-pullbackStart)/(flightDuration-pullbackStart)))
}

export function applyPose(viewer: Viewer, center: [number, number], pose: Pose) {
  const [lon,lat] = center
  const target = Cartesian3.fromDegrees(
    lon + pose.east/(111320*Math.cos(CMath.toRadians(lat))), lat + pose.north/110574,
  )
  viewer.camera.lookAt(target, new HeadingPitchRange(
    CMath.toRadians(pose.heading), CMath.toRadians(pose.pitch), pose.range,
  ))
  // Release the local reference frame so the globe remains freely navigable.
  viewer.camera.lookAtTransform(Matrix4.IDENTITY)
  viewer.scene.requestRender()
}

export function renderFlyover(viewer: Viewer, center: [number, number], seconds: number,
  country?: { update: (state: ReturnType<typeof countryAt>) => void }) {
  const {clientWidth,clientHeight} = viewer.canvas
  applyPose(viewer, center, poseAt(seconds, clientWidth/clientHeight))
  country?.update(countryAt(seconds))
}
