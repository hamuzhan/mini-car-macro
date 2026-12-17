import { PerspectiveCamera, Vector2 } from 'three/webgpu'
import type { CameraRig } from './camera.ts'

export const EXPOSURES = 192

function halton(i: number, base: number) {
  let x = 0, unit = 1
  while (i > 0) {
    unit /= base
    x += (i % base) * unit
    i = Math.floor(i / base)
  }
  return x
}

// Sample a fan of equal-area diaphragm triangles. Interpolate the blade edge
// towards a circular arc for a rounded diaphragm, especially wide open.
export function pupilPoint(i: number, blades: number, wide: number) {
  const blade = halton(i+1, 3) * blades
  const angle = Math.PI * 2 / blades
  const a = Math.floor(blade)*angle, t = blade % 1
  const polygon = new Vector2(Math.cos(a), Math.sin(a)).multiplyScalar(1-t)
    .addScaledVector(new Vector2(Math.cos(a+angle), Math.sin(a+angle)), t)
  const round = blades === 7 ? .16 : .5+.34*wide
  return polygon.lerp(new Vector2(Math.cos(blade*angle),Math.sin(blade*angle)), round)
    .multiplyScalar(Math.sqrt(halton(i+1, 2)))
}

// Parallel cameras with asymmetric frusta: every ray through the same sensor
// location meets the same point on the focal plane. No toe-in/keystone error.
export function pupilCamera(view: PerspectiveCamera, rig: CameraRig, point: Vector2, jitterX = 0, jitterY = 0) {
  const radius = rig.lens.focal / (2 * rig.aperture)
  const x = point.x*radius, y = point.y*radius
  view.copy(rig.camera, false)
  view.translateX(x).translateY(y)
  const m = view.projectionMatrix.elements
  m[8] -= m[0]*x/rig.focus + jitterX
  m[9] -= m[5]*y/rig.focus + jitterY
  view.projectionMatrixInverse.copy(view.projectionMatrix).invert()
  view.updateMatrixWorld()
}

export function sensorJitter(i: number, rig: CameraRig, pixels: Vector2) {
  // Subpixel coverage and the central lobe of the diffraction pattern. At
  // macro distances the effective f-number increases with magnification.
  const effective = rig.aperture * (1 + rig.magnification)
  const sigma = .437 * .00055 * effective * pixels.x / rig.lens.sensor
  const radius = sigma * Math.sqrt(-2 * Math.log(halton(i+1, 5)))
  const a = 2*Math.PI * halton(i+1, 7)
  return new Vector2(halton(i+1, 11)-.5 + radius*Math.cos(a), halton(i+1, 13)-.5 + radius*Math.sin(a))
    .divide(pixels).multiplyScalar(2)
}

// Compare against the first view of the exposure, not just the preceding
// frame. Even a very slow dolly must eventually invalidate the old image.
export class Exposure {
  samples = 0
  private camera = new PerspectiveCamera()
  private size = new Vector2()
  private focus = 0
  private settings = ''

  resetIfChanged(rig: CameraRig, size: Vector2, moving: boolean, gi: boolean, ao: boolean, sss: boolean) {
    const c = rig.camera
    const key = [rig.index, rig.aperture, rig.settingsNow.dispersion, gi, ao, sss].join(':')
    const pitch = rig.lens.sensor * rig.focus / (rig.projection * size.x)
    if (!moving && !rig.fresh && key === this.settings && this.size.equals(size)
      && Math.abs(this.focus-rig.focus) < pitch*.15
      && this.camera.position.distanceTo(c.position) < pitch*.12
      && this.camera.quaternion.angleTo(c.quaternion)*rig.focus < pitch*.12
      && Math.abs(this.camera.fov/c.fov-1)*size.x < .12) return false
    this.samples = 0
    this.camera.copy(c, false)
    this.focus = rig.focus
    this.size.copy(size)
    this.settings = key
    return true
  }
}
