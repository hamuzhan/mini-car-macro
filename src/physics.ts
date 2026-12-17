import { clamp, Floor, ROOM } from './surface.ts'

export const STEP = 1 / 120
export const RADIUS = 3.9
export const PIN_Y = 2.282
export const AXLES = [-10.809, 10.047]
export const BASE = AXLES[1] - AXLES[0]
export const HALF_TRACK = 8.112
export const HOME_YAW = -.43
const GRAVITY = 9810
const MASS_G = 5
const HALF_LENGTH = 20
const HALF_WIDTH = 9.9

export function damp(initial: number, target: number, rate: number, dt: number) {
  return target + (initial - target) * Math.exp(-dt * rate)
}

export interface Controls {
  gas: number
  steer: number
  brake: boolean
}

function wheel(x: number, z: number, i: number) {
  return {
    x, z, angle: i * 1.77, eccentricity: [.018, .027, .045, .011][i],
    radius: RADIUS, ground: 0, grip: .34, drag: .024, rug: 0,
  }
}

export class Toy {
  x = 0
  z = 0
  yaw = HOME_YAW
  y = RADIUS - PIN_Y
  pitch = 0
  roll = 0
  steering = 0
  speed = 0
  lateral = 0
  yawRate = 0
  distance = 0
  rattle = 0
  private heave = 0
  private heaveSpeed = 0
  private lastHeight = 0
  readonly wheels = AXLES.flatMap((z, i) => [wheel(-HALF_TRACK, z, i*2), wheel(HALF_TRACK, z, i*2+1)])
  readonly floor: Floor

  constructor(floor: Floor) {
    this.floor = floor
    this.contacts(0)
    this.y = this.lastHeight - PIN_Y
  }

  // A finite tyre bridges narrow grooves. Track the highest supporting point
  // under its curved tread, rather than dropping the axle to the groove bottom.
  private contacts(dt: number, advance = 0, rotation = 0) {
    const s = Math.sin(this.yaw), c = Math.cos(this.yaw)
    let tap = 0
    for (const w of this.wheels) {
      const x = this.x + c*w.x + s*w.z, z = this.z - s*w.x + c*w.z
      const p = this.floor.at(x, z)
      const travel = advance - rotation * w.x
      w.angle += travel / w.radius
      w.radius = RADIUS + w.eccentricity * Math.cos(w.angle)
      let h = p.height
      for (const d of [-1, 1]) {
        h = Math.max(h, this.floor.at(x + .6*s*d, z + .6*c*d).height - .0465,
          this.floor.at(x + c*d, z - s*d).height - .021)
      }
      w.ground = h + w.radius
      // At full speed a wheel can cross an entire seam in one step. Average
      // drag over the swept path, retaining the peak for the short axle tap.
      const samples = Math.max(1, Math.ceil(Math.abs(travel)/.45))
      let drag = p.drag, seam = p.seam
      for (let i=1; i<samples; i++) {
        const d = travel * i/samples
        const q = this.floor.at(x - s*d, z - c*d)
        drag += q.drag
        seam = Math.max(seam, q.seam)
      }
      w.drag = drag/samples
      tap = Math.max(tap, seam * Math.min(.18, Math.abs(travel)*.07))
      w.grip = p.grip
      w.rug = p.rug
    }
    const [a, b, c1, d] = this.wheels.map(w => w.ground)
    const avg = (a+b+c1+d)/4
    const rise = dt ? avg - this.lastHeight : 0
    this.lastHeight = avg
    this.pitch = Math.atan2(a+b-c1-d, BASE*2)
    this.roll = Math.atan2(b+d-a-c1, HALF_TRACK*4)
    if (!dt) return 0
    // A short plastic chassis resonance after impact, no suspension travel.
    this.heaveSpeed += (.65 * rise / dt - (this.heave * 19900 + this.heaveSpeed * 102) * dt)
    this.heave = clamp(this.heave + this.heaveSpeed*dt, -.08, .12)
    this.rattle = Math.max(this.rattle * .81, Math.abs(rise), tap)
    this.y = avg - PIN_Y + this.heave
    return rise
  }

  // Project a wall impulse onto the forward and lateral axes. A glancing hit
  // leaves the component along the skirting board intact.
  private collide(forward: number, side: number, gas: number) {
    const normal = forward*this.speed + side*this.lateral
    if (normal <= 0) return
    const impulse = normal * (normal > 38 ? 1.24 : 1)
    const direction = Math.sign(this.speed)
    this.speed -= impulse * forward
    this.lateral -= impulse * side
    this.yawRate -= clamp(impulse * side * direction * .02, -2, 2)
    this.rattle = Math.max(this.rattle, normal * .00035)
    // While pressing against the wall, the hand can still pivot the toy.
    if (gas*forward > 0) this.yawRate += gas * this.steering * .23
  }

  step(input: Controls) {
    const dt = STEP
    const v = this.speed, magnitude = Math.abs(v)
    let drag = 0, grip = 0, imbalance = 0
    for (const w of this.wheels) {
      drag += w.drag * .25
      grip += w.grip * .25
      imbalance += w.x * w.drag
    }
    this.steering = damp(this.steering, input.steer, input.steer ? 10 : 15, dt)
    // Free-spinning axles: applied force in mN, pivot friction and rolling loss.
    const reversing = v * input.gas < 0
    const force = input.brake ? 0 : input.gas * (reversing ? 9 : 6.5)
    const driven = v + (force * 1000 / MASS_G) * dt
    const resistance = GRAVITY * drag + .0049 * v*v + Math.abs(this.steering)*magnitude*.48
    const decel = (input.brake ? 3200 : resistance) * dt
    this.speed = clamp(Math.sign(driven)*Math.max(0, Math.abs(driven) - decel), -235, 510)

    // Guiding a fixed-axle toy exerts a small yaw torque. Limit the lateral
    // force by the local coefficient of friction; residual slip decays on release.
    const curve = this.steering / (47 + magnitude * .125) + .00012 + imbalance * .0008
    const maxYaw = grip * GRAVITY / Math.max(magnitude, 30)
    const turn = clamp(this.speed * curve, -maxYaw, maxYaw)
    this.yawRate = damp(this.yawRate, turn, this.speed ? 15 : 46, dt)
    const slip = -this.yawRate * this.speed * .012 * (.32 / grip)
    this.lateral = damp(this.lateral, slip, this.speed ? 21 : 52, dt)
    if (this.speed === 0) this.lateral = this.yawRate = 0
    const rotation = this.yawRate * dt
    this.yaw += rotation
    const s = Math.sin(this.yaw), c = Math.cos(this.yaw)
    const oldX = this.x, oldZ = this.z
    this.x += (s * this.speed + c * this.lateral) * dt
    this.z += (c * this.speed - s * this.lateral) * dt
    const limitX = ROOM - HALF_LENGTH*Math.abs(s) - HALF_WIDTH*Math.abs(c)
    const limitZ = ROOM - HALF_LENGTH*Math.abs(c) - HALF_WIDTH*Math.abs(s)
    if (Math.abs(this.x) > limitX) {
      const sign = Math.sign(this.x)
      this.x = sign*limitX
      this.collide(s*sign, c*sign, input.gas)
    }
    if (Math.abs(this.z) > limitZ) {
      const sign = Math.sign(this.z)
      this.z = sign*limitZ
      this.collide(c*sign, -s*sign, input.gas)
    }
    const advance = (this.x - oldX)*s + (this.z - oldZ)*c
    this.distance += Math.hypot(this.x - oldX, this.z - oldZ)
    const rise = this.contacts(dt, advance, rotation)
    if (rise > .008) {
      const cost = 2 * GRAVITY * rise
      this.speed *= Math.sqrt(Math.max(.4, 1 - cost / (this.speed**2 + 500)))
    }
  }
}

// Interpolate unwrapped angles and positions between fixed physics ticks. This
// keeps a 16.6/16.7 ms display cadence from showing alternating 1/3-tick jumps.
const poseKeys = ['x','y','z','yaw','pitch','roll','speed','rattle'] as const
const wheelKeys = ['angle','radius','ground'] as const
export type Pose = Pick<Toy, typeof poseKeys[number] | 'wheels'>

function snapshot(toy: Toy): Pose {
  return {...toy, wheels:toy.wheels.map(w => ({...w}))}
}

export class Simulation {
  readonly toy: Toy
  private previous: Pose
  private view: Pose
  private remainder = 0

  constructor(floor: Floor) {
    this.toy = new Toy(floor)
    this.previous = snapshot(this.toy)
    this.view = snapshot(this.toy)
  }

  advance(input: Controls, dt: number): Pose {
    const {toy, previous, view} = this
    this.remainder += dt
    while (this.remainder >= STEP) {
      for (const k of poseKeys) previous[k] = toy[k]
      for (let i=0; i<4; i++) for (const k of wheelKeys) previous.wheels[i][k] = toy.wheels[i][k]
      toy.step(input)
      this.remainder -= STEP
    }
    const t = this.remainder / STEP
    for (const k of poseKeys) view[k] = previous[k] + t*(toy[k] - previous[k])
    for (let i=0; i<4; i++) for (const k of wheelKeys) {
      const start = previous.wheels[i][k]
      view.wheels[i][k] = start + t*(toy.wheels[i][k] - start)
    }
    return view
  }
}
