import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { Vector3 } from 'three/webgpu'
import { RADIUS } from '../src/physics.ts'
import { cabinDust } from '../src/dust.ts'
import { attachChords } from '../src/scattering.ts'

async function geometry(name) {
  const data = await readFile(`public/assets/${name}.glb`)
  const glb = await new GLTFLoader().parseAsync(data.buffer.slice(data.byteOffset, data.byteOffset+data.byteLength), '')
  return glb.scene.getObjectByName(name).geometry
}

for (const [name, axis, mm] of [['body','z',40], ['wheel','y',2*RADIUS]]) {
  test(`${name} GLB has the intended physical dimensions and valid triangles`, async () => {
    const geo = await geometry(name)
    assert.ok(Math.abs(geo.boundingBox.getSize(new Vector3())[axis] - mm) < .01)
    for (const attr of ['position','normal','uv','color']) assert.ok(geo.attributes[attr].array.every(Number.isFinite))
    const p = geo.attributes.position
    const ids = geo.index.array
    assert.ok(ids.every(index => index < p.count))
    const a = new Vector3(), b = new Vector3(), c = new Vector3()
    for (let i = 0; i < ids.length; i += 3) {
      a.fromBufferAttribute(p, ids[i])
      b.fromBufferAttribute(p, ids[i + 1]).sub(a)
      c.fromBufferAttribute(p, ids[i + 2]).sub(a)
      assert.ok(b.cross(c).lengthSq() > 0)
    }
  })
}

test('each wheel receives less sky under the arch than at the exposed rim', async () => {
  const body = await geometry('body')
  const data = await readFile('public/assets/arches.bin')
  const count = body.attributes.position.count
  assert.equal(data.length, count + 4*96*160*4)
  const visibility = data.subarray(0,count)
  assert.ok(visibility.some(v => v < 64) && visibility.some(v => v === 255))
  for (let arch=0; arch<4; arch++) {
    // Angle zero looks up from the axle. RGBA stores sky, ground, shell, trim.
    const tread = count + (arch*96+48)*160*4
    const rim = count + (arch*96+75)*160*4
    assert.ok(data[tread] < 64 && data[rim] > 192)
    assert.ok(data[tread+2] > 128 && data[tread+80*4+1] > 128)
  }
})

test('plastic paths line up with the mesh, measured roof, rim and opaque tread', async () => {
  const [body, wheel, data] = await Promise.all([geometry('body'),geometry('wheel'),readFile('public/assets/plastic.bin')])
  const blob = data.buffer.slice(data.byteOffset,data.byteOffset+data.byteLength)
  assert.throws(() => attachChords(blob,wheel,body), /uyumsuz/)
  assert.throws(() => attachChords(blob.slice(0,-1),body,wheel), /uyumsuz/)
  attachChords(blob,body,wheel)
  const path = new Vector3(), back = new Vector3(), surface = new Vector3()
  for (const {attributes} of [body,wheel]) {
    for (let i=0; i<attributes.position.count; i++) {
      if (attributes.wallPath.getW(i) === 1) continue
      path.fromBufferAttribute(attributes.wallPath,i).multiplyScalar(2).subScalar(1)
      back.fromBufferAttribute(attributes.wallBack,i).multiplyScalar(2).subScalar(1)
      surface.fromBufferAttribute(attributes.normal,i)
      // The chord must enter this vertex's surface and leave the opposing one.
      assert.ok(path.dot(surface) < -.76 && path.dot(back) > .14)
      assert.ok(Math.abs(path.length()-1) < .007 && Math.abs(back.length()-1) < .007)
    }
  }
  const {wallPath, wallBack, position, normal} = body.attributes
  const roof = []
  for (let i=0; i<position.count; i++) {
    // The spoiler reaches the same height at z=-18 mm; isolate the roof panel.
    if (Math.abs(position.getZ(i)) > 5 || Math.abs(position.getX(i)) > 4) continue
    if (position.getY(i) < 12.5 || normal.getY(i) < .93) continue
    if (wallPath.getW(i) < 1) {
      assert.ok(wallPath.getY(i) < .5 && wallBack.getY(i) < .5)
      roof.push(wallPath.getW(i)*2.55)
    }
  }
  assert.ok(roof.length > 20)
  assert.ok(Math.abs(roof.sort((a,b) => a-b)[Math.floor(roof.length/2)]-.61) < .05)
  const p = wheel.attributes.position, paths = wheel.attributes.wallPath
  let thin = 0
  for (let i=0; i<p.count; i++) {
    if (Math.hypot(p.getX(i),p.getY(i)) > 2.395) assert.equal(paths.getW(i),1)
    else if (paths.getW(i)*2.55 < .5) thin++
  }
  assert.ok(thin > 100)
})

test('cabin debris stays inside the body and avoids the outer paint', async () => {
  const body = await geometry('body')
  const dust = cabinDust(body).geometry
  dust.computeBoundingBox()
  const {min, max} = dust.boundingBox
  assert.ok(dust.index.count > 0 && dust.attributes.position.array.every(Number.isFinite))
  assert.ok(min.x >= -8.1 && max.x <= 8.1 && min.y > 1.8 && max.y < 11.2 && min.z > -10 && max.z < 7.6)
  const {position, deposit} = body.attributes
  assert.ok(deposit.array.some(v => v > .2))
  for (let i=0; i<position.count; i++) {
    if (Math.abs(position.getX(i)) > 8.05 || position.getY(i) > 11) assert.equal(deposit.getX(i), 0)
  }
})
