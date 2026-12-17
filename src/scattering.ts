import * as T from 'three/webgpu'
import { attribute, cameraViewMatrix, diffuseColor, float, Fn, If, ior, lightShadowMatrix, lightTargetDirection,
  Loop, materialEnvIntensity, mix, modelWorldMatrix, normalViewGeometry, output, pmremTexture, positionViewDirection, positionWorld, property,
  smoothstep, texture, uniform, uniformArray, uv, vec2, vec3, vec4 } from 'three/tsl'
import { diffusionKernel, firstOrder, profiles, rim, shell, trim } from './diffusion.ts'

// Two normalized byte4 attributes per vertex, in exported GLB order. No UV
// atlas is needed. A saturated length also marks missing or ambiguous exits.
export function attachChords(data: ArrayBuffer, body: T.BufferGeometry, wheel: T.BufferGeometry) {
  const header = new DataView(data)
  const n = body.attributes.position.count, m = wheel.attributes.position.count
  if (data.byteLength !== 8+8*(n+m) || header.getUint32(0,true) !== n || header.getUint32(4,true) !== m) {
    throw new Error('Plastik kalınlık verisi modelle uyumsuz.')
  }
  let start = 8
  for (const geometry of [body,wheel]) {
    for (const key of ['wallPath','wallBack']) {
      const bytes = new Uint8Array(data,start,geometry.attributes.position.count*4)
      geometry.setAttribute(key,new T.BufferAttribute(bytes,4,true))
      start += bytes.length
    }
  }
}

export const scattering = uniform(1)
// The placeholder supplies zero for floor, dust and every other material.
export const polymerLight = property('vec4','polymerLight',vec4(0))
const diffuse = property('vec3','polymerFront')

// Capture the real diffuse terms after the physical lighting model's AO and
// multiscattering compensation. The specular terms stay in the beauty output.
export class PlasticLighting extends T.PhysicalLightingModel {
  override finish(builder: T.NodeBuilder) {
    super.finish(builder)
    const {lightsNode} = builder as T.NodeBuilder & {lightsNode:T.LightsNode}
    diffuse.assign(lightsNode.totalDiffuseNode)
  }
}

function backVisibility(key: T.DirectionalLight, point: T.Node<'vec3'>) {
  // The normal offset is applied at the illuminated end of the internal
  // chord. Sampling the visible side here would reject its own backlight.
  const map = key.shadow.map?.depthTexture
  if (!map) return float(1)
  const q = lightShadowMatrix(key).mul(vec4(point,1))
  return texture<'float'>(map,vec2(q.x,q.y.oneMinus())).compare(q.z.add(key.shadow.bias))
}

// Direction toward the source or eye just inside a dielectric interface.
function interfaceRay(air: T.Node<'vec3'>, normal: T.Node<'vec3'>) {
  const cosine = normal.dot(air).clamp()
  const inside = cosine.pow2().oneMinus().div(ior.pow2()).oneMinus().sqrt()
  const direction = air.sub(normal.mul(cosine)).div(ior).add(normal.mul(inside))
  const f0 = ior.sub(1).div(ior.add(1)).pow2()
  const transmission = cosine.oneMinus().pow(5).oneMinus().mul(f0.oneMinus())
  return {cosine, inside, direction, transmission}
}

// Analytic first-order integral for a short, locally planar slab. Integrate
// exp(-sigma_t * (entry path + exit path)) over the viewing path. At equal
// angles this tends to tau * exp(-tau), without a Monte Carlo noise term.
function singleThrough(a: T.Node<'vec3'>, b: T.Node<'vec3'>) {
  const delta = a.sub(b).abs().max(.0001)
  return a.mul(a.min(b).negate().exp()).mul(delta.negate().exp().oneMinus()).div(delta)
}

export interface PlasticLights {
  key: T.DirectionalLight
  fill: T.HemisphereLight
  environment: T.Texture
}

export function plasticOutput({key,fill,environment}: PlasticLights, id: T.Node<'float'>, filter: T.Node<'vec3'>,
  bounce: T.Node<'vec3'>, skyAccess: T.Node<'float'>, wheel: boolean) {
  const blue = id.equal(shell.id)
  const mfp = wheel ? vec3(...rim.mfp) : blue.select(vec3(...shell.mfp),vec3(...trim.mfp))
  const weight = wheel ? vec3(...firstOrder(rim)) : blue.select(vec3(...firstOrder(shell)),vec3(...firstOrder(trim)))
  const radiance = (light: T.Light, color = light.color) => uniform(new T.Color())
    .onRenderUpdate((_,node) => node.value.copy(color).multiplyScalar(light.intensity / Math.PI))
  const sunlight = radiance(key), sky = radiance(fill), ground = radiance(fill,fill.groundColor)
  const wall = attribute('wallPath','vec4'), back = attribute('wallBack','vec4')
  return Fn(() => {
    const front = diffuse.add(bounce).toVar()
    const color = output.rgb.add(bounce).toVar()
    const active = scattering.mul(id)
    // Remove local colour before the spatial integral. This keeps a scratch
    // or a dusty patch from tinting nearby clean material.
    polymerLight.assign(vec4(front.mul(filter).div(diffuseColor.rgb.max(.001)),id))
    If(active.greaterThan(0).and(wall.w.lessThan(.999)), () => {
      const d = wall.w.mul(2.55)
      const offset = modelWorldMatrix.mul(vec4(wall.xyz.mul(2).sub(1).mul(d),0)).xyz
      const opposite = modelWorldMatrix.mul(vec4(back.xyz.mul(2).sub(1),0)).xyz
      const n = opposite.div(opposite.length().max(.001))
      const point = positionWorld.add(offset).add(n.mul(key.shadow.normalBias+.01))
      const light = interfaceRay(lightTargetDirection(key),cameraViewMatrix.mul(vec4(n,0)).xyz)
      const eye = interfaceRay(positionViewDirection,normalViewGeometry)
      const lit = light.cosine.mul(backVisibility(key,point))
      const tau = vec3(d).div(mfp), a = tau.div(eye.inside)
      // Henyey–Greenstein relative to an isotropic scatterer. The incident
      // photon travels opposite to the direction towards the light source.
      const g = .32
      const cosine = light.direction.dot(eye.direction).clamp(-1,1)
      const phase = float(1-g*g).div(cosine.mul(2*g).add(1+g*g).pow(1.5))
      const direct = sunlight.mul(lit).mul(phase).mul(light.transmission).mul(singleThrough(a,tau.div(light.inside)))
      // Reuse the scene's prefiltered studio map and hemispheric fill. The
      // broad incident field uses the equal-angle limit, independent of key.
      const studio = pmremTexture(environment,n,float(1)).mul(materialEnvIntensity)
      const hemi = mix(ground,sky,n.y.mul(.5).add(.5))
      const exchange = a.mul(a.negate().exp())
      const ambient = studio.add(hemi).mul(back.w).mul(skyAccess).mul(exchange)
      const incoming = direct.add(ambient).mul(eye.transmission).mul(diffuseColor.rgb)
      const gain = weight.mul(smoothstep(2,2.55,d).oneMinus())
      color.addAssign(incoming.sub(front.mul(exchange)).mul(gain))
    })
    return vec4(color.mul(filter),1)
  })()
}

// Screen-space approximation of the higher orders. Project a disk on the
// surface tangent plane for each actual pupil camera, including lens shift.
export function createDiffusion() {
  const liveTaps = 8, stillTaps = 16, golden = 2.39996323
  const table = uniformArray<'vec4'>([liveTaps,stillTaps].flatMap(n =>
    profiles.flatMap(p => diffusionKernel(p,n))), 'vec4')
  const count = uniform(liveTaps,'int'), start = uniform(0,'int')
  const pixels = uniform(new T.Vector2()), focal = uniform(1), centre = uniform(new T.Vector2())
  const angle = uniform(0)
  function update(view: T.PerspectiveCamera, size: T.Vector2, live: boolean, sample: number) {
    const m = view.projectionMatrix.elements
    focal.value = size.x*m[0]/2
    centre.value.set((1-m[8])*size.x/2,(1+m[9])*size.y/2)
    pixels.value.copy(size)
    count.value = live ? liveTaps : stillTaps
    start.value = live ? 0 : profiles.length*liveTaps
    // Opposite disks for the two live views. Stationary exposures integrate
    // many azimuths without accumulating a history on the moving car.
    angle.value = live ? Math.PI*sample : (sample*golden) % (2*Math.PI)
  }

  function gather(irradiance: T.TextureNode, normal: T.TextureNode, z: T.Node<'float'>,
    zAt:(p:T.Node<'vec2'>) => T.Node<'float'>) {
    const at = uv(), n = normal.xyz.toVar()
    const id = normal.w.round().toVar()
    const row = id.sub(1).toInt().mul(count).add(start).toVar()
    const axis = vec3(0,1,0).cross(n)
    const tangent = n.y.abs().lessThan(.95).select(axis,vec3(1,0,0).cross(n)).normalize().toVar()
    const bitangent = n.cross(tangent).toVar()
    const px = at.mul(pixels).toVar(), ray = px.sub(centre).div(focal).mul(vec2(1,-1)).toVar()
    const center = irradiance.rgb.toVar()
    const delta = vec3(0).toVar()
    Loop(count, ({i}) => {
      const ring = table.element(row.add(i)).toVar()
      const theta = float(i).mul(golden).add(angle)
      const offset = tangent.mul(theta.cos()).add(bitangent.mul(theta.sin())).mul(ring.w).toVar()
      const targetZ = z.sub(offset.z)
      const step = offset.xy.add(ray.mul(offset.z)).mul(focal.div(targetZ)).mul(vec2(1,-1))
      // Centre each tap on a texel. Interpolation before the continuity test
      // would introduce a thin bright line around apertures and wheel holes.
      const p = px.add(step).floor().add(.5).div(pixels).toVar()
      const other = normal.sample(p).level(float(0)).toVar()
      const same = id.equal(other.w.round()).and(p.sub(.5).abs().lessThan(.5).all())
      const difference = zAt(p).sub(targetZ).abs()
      const tolerance = ring.w.mul(.46).add(z.div(focal).mul(1.5)).add(.024)
      const valid = smoothstep(.3,1,difference.div(tolerance)).oneMinus()
        .mul(smoothstep(.12,.94,other.xyz.dot(n))).mul(same.select(1,0))
      const tap = irradiance.sample(p).level(float(0)).rgb
      // A rejected sample keeps its mass at the centre. This preserves a
      // constant light field even on silhouettes with few valid neighbours.
      delta.addAssign(tap.sub(center).mul(ring.rgb).mul(valid))
    })
    return delta
  }
  return {update,gather}
}
