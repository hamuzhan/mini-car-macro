import test from 'node:test'
import assert from 'node:assert/strict'
import { PerspectiveCamera, Vector2, Vector3 } from 'three/webgpu'
import { Exposure, pupilCamera, pupilPoint } from '../src/aperture.ts'
import { CameraRig, lenses } from '../src/camera.ts'
import { Resolution } from '../src/resolution.ts'
import { Toy } from '../src/physics.ts'
import { Floor } from '../src/surface.ts'

const car = new Toy(new Floor())
function settle(rig) {
  for (let i = 0; i < 120; i++) rig.update(car, 1/60, i/60)
}

test('off-axis views converge on the focal plane and separate in front and behind it', () => {
  const rig = new CameraRig(), view = new PerspectiveCamera()
  rig.camera.aspect = 16/9
  for (const [index, lens] of lenses.entries()) {
    rig.setLens(index)
    settle(rig)
    pupilCamera(view, rig, pupilPoint(7, lens.blades, 1))
    const shift = distance => {
      const world = new Vector3(3, 1, -distance).applyMatrix4(rig.camera.matrixWorld)
      return world.clone().project(view).sub(world.project(rig.camera))
    }
    assert.ok(shift(rig.focus).length() < 1e-10)
    assert.ok(shift(rig.focus*.8).dot(shift(rig.focus*1.2)) < 0)
  }
})

test('aperture integration restarts on focus, lighting, motion and size changes', () => {
  const rig = new CameraRig(), exposure = new Exposure(), size = new Vector2(1440,900)
  settle(rig)
  const check = (gi, ao, moving=false, sss=true) => {
    exposure.samples = 30
    return exposure.resetIfChanged(rig, size, moving, gi, ao, sss)
  }
  assert.ok(check(true,true))
  assert.equal(check(true,true),false)
  assert.equal(exposure.samples,30)
  assert.ok(check(false,true))
  assert.ok(check(false,false))
  assert.ok(check(false,false,false,false))
  assert.equal(check(false,false,false,false),false)
  assert.ok(check(false,false))
  assert.ok(check(false,false,true))
  size.multiplyScalar(.75)
  assert.ok(check(false,false))
  rig.focus += .1
  assert.ok(check(false,false))
  assert.equal(exposure.samples,0)
})

test('each lens respects its aperture and reproduction limits in portrait and landscape', () => {
  const rig = new CameraRig()
  for (const [index,lens] of lenses.entries()) {
    rig.setLens(index)
    rig.changeAperture(-100)
    assert.equal(rig.aperture, lens.min)
    rig.changeAperture(100)
    assert.equal(rig.aperture, lens.max)
    for (const aspect of [16/9, .46]) {
      rig.camera.aspect = aspect
      rig.zoom(100)
      settle(rig)
      const far = rig.focus
      rig.zoom(-100)
      settle(rig)
      assert.ok(rig.focus < far && rig.focus >= rig.minFocus)
      assert.ok(Math.abs(rig.magnification - lens.limit) < .001)
      assert.ok(rig.camera.position.y >= lens.minAxis - .04)
      assert.ok(rig.camera.projectionMatrix.elements.every(Number.isFinite))
    }
  }
})

test('manual focus stays locked when the camera moves and lens settings are independent', () => {
  const rig = new CameraRig()
  rig.setLens(1)
  rig.changeAperture(1)
  rig.settingsNow.exposure = .5
  rig.manual(110)
  settle(rig)
  rig.zoom(-1)
  rig.orbit(720, -360)
  settle(rig)
  assert.equal(rig.focus, 110)
  rig.setLens(2)
  assert.ok(rig.auto)
  assert.equal(rig.aperture, 2.8)
  assert.equal(rig.settingsNow.exposure, 0)
  rig.setLens(1)
  assert.ok(!rig.auto)
  assert.equal(rig.aperture, 3.2)
  assert.equal(rig.settingsNow.exposure, .5)
  rig.restoreLens()
  settle(rig)
  assert.ok(rig.auto)
  assert.ok(Math.abs(rig.focus - rig.focusTarget) < .001)
  assert.equal(rig.aperture, 2.8)
})

test('adaptive resolution ignores isolated stalls and recovers after sustained fast frames', () => {
  const res = new Resolution()
  assert.equal(res.ratio(2560, 1440, 2), 1)
  assert.equal(res.ratio(1280, 720, 1), 1)
  res.sample(.5)
  for (let i=0; i<61; i++) res.sample(1/60)
  assert.equal(res.scale, 1)
  for (let i=0; i<65; i++) res.sample(1/30)
  assert.ok(res.scale < 1)
  for (let i=0; i<500; i++) res.sample(1/60)
  assert.equal(res.scale, 1)
})
