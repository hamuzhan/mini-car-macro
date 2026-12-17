import * as T from 'three/webgpu'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { HDRLoader } from 'three/addons/loaders/HDRLoader.js'
import { bodyFromWorld, footprint, plastic, varnishedOak, wovenRug } from './materials.ts'
import { parquet, rug, baseboards } from './scenery.ts'
import { cabinDust, litter } from './dust.ts'
import { Floor, ROOM } from './surface.ts'
import { RADIUS, type Pose } from './physics.ts'
import { attachChords } from './scattering.ts'

export async function createStage(progress: (n: number) => void) {
  const manager = new T.LoadingManager()
  manager.onProgress = (_, n, total) => progress(n / total)
  const models = new GLTFLoader(manager).setPath('/assets/')
  const textures = new T.TextureLoader(manager).setPath('/assets/')
  const [bodyFile, wheelFile, hdr, transport, chords, oak, pores, relief, finish, abs, wear] = await Promise.all([
    models.loadAsync('body.glb'), models.loadAsync('wheel.glb'),
    new HDRLoader(manager).loadAsync('/assets/loft.hdr'),
    new T.FileLoader<ArrayBuffer>(manager).setResponseType('arraybuffer').loadAsync('/assets/arches.bin'),
    new T.FileLoader<ArrayBuffer>(manager).setResponseType('arraybuffer').loadAsync('/assets/plastic.bin'),
    ...['oak', 'pores', 'relief', 'varnish', 'abs', 'wear'].map(name => textures.loadAsync(`${name}.webp`)),
  ] as const)
  for (const texture of [oak, pores, relief, finish, abs]) {
    texture.wrapS = texture.wrapT = T.RepeatWrapping
    texture.anisotropy = 4
  }
  oak.colorSpace = T.SRGBColorSpace
  wear.anisotropy = 8
  const scene = new T.Scene()
  hdr.mapping = T.EquirectangularReflectionMapping
  scene.environment = scene.background = hdr
  scene.environmentIntensity = .62
  scene.backgroundIntensity = .44
  scene.backgroundRotation.y = scene.environmentRotation.y = 1.22
  const key = new T.DirectionalLight(0xffe0b5, 3.55)
  key.castShadow = true
  key.shadow.mapSize.set(1536, 1536)
  Object.assign(key.shadow.camera, {left: -34, right: 34, top: 34, bottom: -34, near: 2, far: 295})
  key.shadow.camera.updateProjectionMatrix()
  key.shadow.normalBias = .025
  key.shadow.bias = -.00006
  key.shadow.radius = 3.5
  const bounce = new T.HemisphereLight(0xfffbf6, 0xffc88f, .47)
  const lights = {key,fill:bounce,environment:hdr}
  scene.add(key, key.target, bounce)
  const floor = new Floor()
  floor.setRelief(relief.image as HTMLImageElement)
  const floorMaterial = varnishedOak(oak, pores, relief, finish)
  floorMaterial.envMap = hdr
  floorMaterial.envMapRotation.copy(scene.environmentRotation)
  floorMaterial.envMapIntensity = .17
  const wood = parquet(floorMaterial)
  const carpet = rug(wovenRug(abs))
  const debris = litter(floor)
  const walls = baseboards(oak)
  scene.add(wood, carpet, debris.mesh, walls)

  const car = new T.Group()
  const body = bodyFile.scene.getObjectByName('body') as T.Mesh
  const wheelModel = wheelFile.scene.getObjectByName('wheel') as T.Mesh
  attachChords(chords,body.geometry,wheelModel.geometry)
  const count = body.geometry.attributes.position.count
  if (transport.byteLength !== count + 4*160*96*4) throw new Error('Gövde ve tekerlek ışık haritası uyumsuz.')
  const visibility = Float32Array.from(new Uint8Array(transport,0,count), v => v/255)
  body.geometry.setAttribute('wheelVisibility',new T.BufferAttribute(visibility,1))
  const arches = new T.DataTexture(new Uint8Array(transport,count),160,96*4)
  arches.wrapS = T.RepeatWrapping
  arches.magFilter = arches.minFilter = T.LinearFilter
  arches.needsUpdate = true
  body.add(cabinDust(body.geometry))
  body.material = plastic(abs, wear, false, lights)
  body.castShadow = body.receiveShadow = true
  car.add(body)
  const wheelMaterial = plastic(abs, arches, true, lights)
  const wheels = Array.from({length: 4}, () => {
    const wheel = new T.Mesh(wheelModel.geometry, wheelMaterial)
    wheel.castShadow = wheel.receiveShadow = true
    car.add(wheel)
    return wheel
  })
  scene.add(car)
  const pickable = [body, ...wheels, wood, carpet]
  function place(toy: Pose, camera: T.Camera) {
    car.position.set(toy.x, toy.y, toy.z)
    car.rotation.y = toy.yaw
    body.rotation.set(toy.pitch, 0, toy.roll, 'ZXY')
    body.updateWorldMatrix(true,false)
    bodyFromWorld.value.copy(body.matrixWorld).invert()
    for (let i=0; i < wheels.length; i++) {
      const w = toy.wheels[i], mesh = wheels[i]
      const eccentric = w.eccentricity * Math.sin(w.angle)
      mesh.position.set(w.x + .027*Math.cos(w.angle), w.ground - w.radius + RADIUS - toy.y, w.z + eccentric)
      mesh.rotation.set(toy.roll + .008*Math.sin(w.angle), Math.PI/2 + .004*Math.cos(w.angle), w.angle, 'YXZ')
    }
    footprint.value.set(toy.x, toy.z, Math.cos(toy.yaw), Math.sin(toy.yaw))
    key.target.position.set(toy.x, 3, toy.z)
    key.position.set(toy.x-74, 80, toy.z+105)
    debris.update(toy.x, toy.z)
    // Cut away only the wall between the subject and the lens at the room boundary.
    walls.children.forEach((wall, i) => {
      wall.visible = [camera.position.z, camera.position.x, -camera.position.z, -camera.position.x][i] < ROOM - 1
    })
  }
  return { scene, floor, car, pickable, place }
}
