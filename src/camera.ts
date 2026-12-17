import * as T from 'three/webgpu'
import { damp, type Pose } from './physics.ts'
import { clamp, smooth } from './surface.ts'

// Published focal lengths, aperture stops, blade counts and sensor widths.
// The aberration coefficients below are approximations, not glass prescriptions.
export const lenses = [
  { brand:'Laowa', name:'24mm Macro Probe', focal:24, sensor:36, blades:7, min:14, max:40,
    limit:2, minAxis:11, extension:.77, height:.163, focusRate:14,
    lateral:.00205, axial:.105, vignette:1.08, barrel:-.022, curve:.85, catsEye:.13,
    transmission:[1.035,1,.956], stabilization:1 },
  { brand:'Fujinon', name:'XF 30mm Macro', focal:30, sensor:23.5, blades:9, min:2.8, max:22,
    limit:1, minAxis:31, extension:.58, height:.251, focusRate:22,
    lateral:.00105, axial:.072, vignette:1.32, barrel:-.01, curve:.38, catsEye:.18,
    transmission:[1.008,1,.99], stabilization:1 },
  { brand:'Fujinon', name:'XF 80mm Macro', focal:80, sensor:23.5, blades:9, min:2.8, max:22,
    limit:1, minAxis:41, extension:.31, height:.126, focusRate:16,
    lateral:.0005, axial:.038, vignette:1.84, barrel:.007, curve:.2, catsEye:.34,
    transmission:[.99,1,1.014], stabilization:.33 },
]

export const stops = [2.8,3.2,3.5,4,4.5,5,5.6,6.3,7.1,8,9,10,11,13,14,16,18,20,22,25,29,32,36,40]
export const formatStop = (v: number) => `f/${v.toFixed(v < 10 ? 1 : 0)}`
const home = 1.06
const maxWidth = 168
const defaults = (l: typeof lenses[number]) => ({
  aperture:l.min, width:83 - 7.5*l.sensor/l.focal, exposure:0, dispersion:100, shift:100, vignette:100, grain:100,
  manualDistance: null as number | null,
})

export class CameraRig {
  camera = new T.PerspectiveCamera(36, 1, 1, 7200)
  index = 0
  private settings = lenses.map(defaults)
  focus = 60
  private targetPoint: T.Vector3 | null = null
  private onCar = false
  private target = new T.Vector3()
  private tmp = new T.Vector3()
  private axis = new T.Vector3()
  private aim = new T.Vector3()
  private azimuth = home
  private elevation = 0
  private azimuthNow = home
  private elevationNow = 0
  private yaw = 0
  private follow = 0
  private homeView = true
  private snap = true
  private fieldWidth = 83
  private ray = new T.Raycaster()
  focusTarget = 60
  projection = 30
  magnification = .4
  fresh = true
  get lens() { return lenses[this.index] }
  get settingsNow() { return this.settings[this.index] }
  get auto() { return this.settingsNow.manualDistance === null }
  get aperture() { return this.settingsNow.aperture }
  get stops() { return stops.filter(s => s >= this.lens.min && s <= this.lens.max) }
  get minFocus() { return this.lens.focal * (1/this.lens.limit + this.lens.extension) }
  get maxFocus() { return this.lens.focal * 16 }
  private get aspectScale() { return clamp(Math.pow(this.camera.aspect / 1.72, .44), .68, 1.5) }
  private get minWidth() { return this.lens.sensor / this.lens.limit / this.aspectScale }
  get zoomLevel() {
    return Math.min(1, Math.log(maxWidth/this.settingsNow.width) / Math.log(maxWidth/this.minWidth))
  }
  set zoomLevel(level: number) {
    this.settingsNow.width = maxWidth * (this.minWidth / maxWidth) ** clamp(level, 0, 1)
  }

  setLens(index: number) {
    if (index === this.index) return
    this.index = index
    this.snap = true
  }

  restoreLens() {
    this.settings[this.index] = defaults(this.lens)
    this.track()
  }

  changeAperture(delta: number) {
    const values = this.stops
    this.settingsNow.aperture = values[clamp(values.indexOf(this.aperture)+delta, 0, values.length - 1)]
  }

  orbit(dx: number, dy: number) {
    this.azimuth = this.homeView ? this.azimuthNow : this.azimuth
    this.homeView = false
    this.azimuth -= dx * .006
    this.elevation = clamp(this.elevation + dy * .004, -.21, 1.22)
  }

  zoom(delta: number) {
    this.zoomLevel -= delta / Math.log(maxWidth/this.minWidth)
  }

  manual(distance: number) {
    this.settingsNow.manualDistance = clamp(distance, this.minFocus, this.maxFocus)
    this.targetPoint = null
  }

  toggleAuto() {
    if (this.auto) this.manual(this.focus)
    else this.track()
  }

  track() {
    this.settingsNow.manualDistance = null
    this.targetPoint = null
  }

  reset() {
    this.track()
    this.homeView = true
    this.elevation = this.elevationNow = this.follow = 0
    this.azimuthNow = this.azimuth = home
    this.snap = true
  }

  focusAt(ndc: T.Vector2, car: T.Group, meshes: T.Object3D[]) {
    // Match the green channel's distortion warp in the final lens pass.
    const warped = ndc.clone().multiplyScalar(1 + ndc.lengthSq() * this.lens.barrel * .45)
    this.ray.setFromCamera(warped, this.camera)
    const hit = this.ray.intersectObjects(meshes, false)[0]
    if (!hit) return false
    this.track()
    this.onCar = hit.object.parent === car
    this.targetPoint = this.onCar ? car.worldToLocal(hit.point) : hit.point
    return true
  }

  update(toy: Pose, dt: number, clock: number) {
    const cam = this.camera, l = this.lens
    const blend = this.snap ? 1 : 1 - Math.exp(-dt*13)
    this.fresh = this.snap
    const movement = smooth(18, 310, Math.abs(toy.speed))
    this.follow = damp(this.follow, movement, 3.5, dt)
    this.azimuthNow += ((this.homeView ? home - .75*this.follow : this.azimuth) - this.azimuthNow) * blend
    this.elevationNow += (this.elevation - this.elevationNow) * blend
    this.yaw += (toy.yaw - this.yaw) * blend
    const yaw = this.yaw + this.azimuthNow
    const width = Math.max(this.minWidth, this.settingsNow.width) * (1 + this.follow * .35) * this.aspectScale
    this.fieldWidth += (width - this.fieldWidth) * blend
    this.magnification = Math.min(l.limit, l.sensor / this.fieldWidth)
    // A finite conjugate changes both focus distance and angle of view. The
    // entrance pupil is the camera origin; this isn't the sensor-to-object scale.
    const principal = l.focal * (1 + l.extension * this.magnification)
    this.focusTarget = principal / this.magnification
    // Put the focus plane on the near door, shifting toward the spoiler as the
    // camera falls in behind the toy. At high angles the roof is nearer instead.
    const endOn = Math.abs(Math.cos(yaw-toy.yaw))
    const offset = Math.max(5, (7.5 + 8*endOn**5) * Math.cos(l.height + this.elevationNow))
    const d = this.focusTarget + offset
    const height = Math.max(l.minAxis, 7.7 + d * Math.sin(l.height + this.elevationNow + .055*this.follow))
    const horizontal = Math.sqrt(Math.max(1, d*d - (height-7.7)**2))
    // The camera settles on its support at rest. Keep the optical axis still
    // while integrating the entrance pupil, including at 2:1 magnification.
    const sway = movement * l.stabilization * (.014*Math.sin(clock*2.7) + .009*Math.sin(clock*5.6))
    this.target.set(toy.x, 7.65 + (toy.y-1.62)*.42, toy.z)
    cam.position.set(toy.x - horizontal*Math.sin(yaw), height + sway + toy.rattle*.28, toy.z - horizontal*Math.cos(yaw))
    this.aim.copy(this.target)
    this.aim.x += .7 * Math.sin(toy.yaw) + sway
    this.aim.z += .7 * Math.cos(toy.yaw)
    this.aim.y += this.follow * .94
    cam.lookAt(this.aim)
    cam.getWorldDirection(this.axis)
    let aimDistance = this.settingsNow.manualDistance ?? this.focusTarget
    if (this.auto && this.targetPoint) {
      this.tmp.copy(this.targetPoint)
      if (this.onCar) this.tmp.applyAxisAngle(T.Object3D.DEFAULT_UP, toy.yaw).add(this.target.set(toy.x, toy.y, toy.z))
      aimDistance = this.tmp.sub(cam.position).dot(this.axis)
      if (aimDistance <= 0 || (!this.onCar && movement > .08)) {
        this.track()
        aimDistance = this.focusTarget
      }
    }
    const wanted = clamp(aimDistance, this.minFocus, this.maxFocus)
    this.focus = this.snap ? wanted : damp(this.focus, wanted, this.auto ? l.focusRate : 25, dt)
    const breath = clamp((this.focusTarget-this.focus)/d, -.6,.6) * this.magnification * .17
    this.projection = principal * (1 + breath)
    cam.fov = T.MathUtils.radToDeg(2 * Math.atan(l.sensor / (2 * cam.aspect * this.projection)))
    cam.updateProjectionMatrix()
    cam.updateMatrixWorld()
    this.snap = false
  }
}
