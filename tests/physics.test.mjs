import test from 'node:test'
import assert from 'node:assert/strict'
import { AXLES, BASE, HOME_YAW, RADIUS, STEP, Simulation, Toy } from '../src/physics.ts'
import { EDGE, Floor, ROOM, RUG } from '../src/surface.ts'

function drive(car, seconds, gas = 0, steer = 0, brake = false) {
  for (let i = 0; i < Math.round(seconds / STEP); i++) car.step({gas, steer, brake})
}

test('rest and steering without propulsion introduce no motion', () => {
  const car = new Toy(new Floor())
  const y = car.y
  drive(car, 2, 0, 1)
  assert.deepEqual([car.x,car.y,car.z,car.speed,car.yaw,car.rattle], [0,y,0,0,HOME_YAW,0])
  assert.equal(car.wheels.length, 4)
  assert.equal(BASE, AXLES[1] - AXLES[0])
  assert.ok(Math.abs(BASE - 20.856) < 1e-5)
})

test('a push spins the wheels, coasts to rest, and braking shortens the run', () => {
  const free = new Toy(new Floor()), braked = new Toy(new Floor())
  drive(free, 1, 1)
  drive(braked, 1, 1)
  const distance = free.distance, speed = free.speed
  assert.ok(speed > 400 && speed < 510)
  assert.ok(Math.abs(free.wheels[0].angle * RADIUS - distance) < 2)
  drive(free, .25)
  drive(braked, .25, 0, 0, true)
  assert.ok(free.speed > 0 && free.speed < speed)
  assert.equal(braked.speed, 0)
  drive(free, 2)
  assert.equal(free.speed, 0)
  assert.ok(free.distance - distance > 130 && free.distance - distance < 220)
  assert.ok(braked.distance - distance < 40)
  const parked = free.distance
  drive(free, 1)
  assert.equal(free.distance, parked)
})

test('opposite inputs turn in opposite directions with different inner and outer wheel speeds', () => {
  for (const sign of [1, -1]) {
    const car = new Toy(new Floor())
    const [a,b] = car.wheels.map(w => w.angle)
    drive(car, .5, 1, sign)
    assert.ok((car.yaw - HOME_YAW)*sign > .5)
    assert.ok((car.wheels[0].angle - a - (car.wheels[1].angle - b))*sign > 1)
    assert.ok(car.lateral*sign < 0)
    drive(car, 1, -1)
    assert.ok(car.speed < 0)
  }
})

test('finite tread bridges a bevel; joints still raise rolling resistance', () => {
  const floor = new Floor()
  const car = new Toy(floor)
  car.yaw = 0
  car.x = -EDGE - car.wheels[0].x
  drive(car, .1)
  const wheel = car.wheels[0]
  const groove = floor.at(-EDGE, wheel.z)
  assert.ok(groove.drag > floor.at(-EDGE + 1, wheel.z).drag)
  assert.ok(wheel.ground - wheel.radius > groove.height + .1)
  assert.ok(Math.abs(car.roll) < .02)
})

test('the rug slows the toy, allows a new push from rest and can be left in reverse', () => {
  const car = new Toy(new Floor())
  car.yaw = Math.PI/2
  drive(car, 1, 1)
  const oakSpeed = car.speed, base = car.y
  drive(car, 1.5, 1)
  assert.ok(car.x > RUG + 80 && car.y > base + 1.5)
  assert.ok(car.wheels.every(w => w.rug === 1))
  assert.ok(car.speed > 100 && car.speed < .6*oakSpeed)
  const distance = car.distance
  drive(car, .4)
  assert.equal(car.speed, 0)
  assert.ok(car.distance - distance < 30)
  drive(car, .6, -1)
  assert.ok(car.speed < -50)
  drive(car, 2.5, -1)
  assert.ok(car.x < RUG - 25 && car.wheels.every(w => w.rug === 0))
})

test('a head-on impact rebounds with less energy and allows reversing', () => {
  const car = new Toy(new Floor())
  car.yaw = 0
  car.z = ROOM - 26
  car.speed = 300
  drive(car, 3*STEP)
  assert.ok(car.z <= ROOM - 20)
  assert.ok(car.speed < 0 && car.speed > -100)
  drive(car, 1, -1)
  assert.ok(car.z < ROOM - 150)
})

test('a wheel still feels a seam crossed entirely between two contact positions', () => {
  const car = new Toy(new Floor())
  car.yaw = Math.PI/2
  car.x = -EDGE - AXLES[1] - 2
  drive(car, .5)
  car.speed = 480
  drive(car, STEP, 1)
  assert.ok(car.x + AXLES[1] > -EDGE + 1)
  assert.ok(car.rattle > .025)
})

test('interpolated rolling distance stays smooth across the display clock rounding boundary', () => {
  const sim = new Simulation(new Floor())
  const input = {gas:1, steer:0, brake:false}
  for (let i=0; i<120; i++) sim.advance(input, 1/60)
  let prev = sim.advance(input, .0167).wheels[0].angle
  for (const dt of [.0166,.0167,.0167,.0166,.0167]) {
    const next = sim.advance(input, dt).wheels[0].angle
    const inferred = (next-prev) * RADIUS / dt
    assert.ok(Math.abs(inferred - sim.toy.speed) < 20)
    prev = next
  }
})
