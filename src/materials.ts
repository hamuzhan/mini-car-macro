import * as T from 'three/webgpu'
import {
  attribute, color, float, mix, normalLocal, normalMap, normalViewGeometry,
  output, positionLocal, positionView, positionWorld, smoothstep, texture,
  triplanarTexture, uniform, uv, vec2, vec3, vec4, vertexColor,
} from 'three/tsl'
import { AXLES, HALF_TRACK, PIN_Y, RADIUS } from './physics.ts'
import { ROOM } from './surface.ts'
import { rim, shell, tread, trim } from './diffusion.ts'
import { PlasticLighting, plasticOutput, type PlasticLights } from './scattering.ts'

// Sunlight passing through the loft windows. Project the mullions onto both the
// wood and the car, in world space, so the light stays still as the car moves.
const lightU = positionWorld.x.mul(.89).add(positionWorld.z.mul(.46)).add(positionWorld.y.mul(.22))
const windowFrame = lightU.add(44).div(127).fract().sub(.5).abs()
const light = smoothstep(.255, .41, windowFrame).mul(-.64).add(1)
const sky = vec3(.78, .87, 1)
const illumination = mix(sky.mul(light), vec3(1), light)

export const footprint = uniform(new T.Vector4())
export const bodyFromWorld = uniform(new T.Matrix4())

function floorLight() {
  // A broad occlusion lobe under the chassis and narrow contact patches where
  // each wheel masks the environment. The directional shadow is a real PCF map.
  const delta = positionWorld.xz.sub(footprint.xy)
  const x = delta.x.mul(footprint.z).sub(delta.y.mul(footprint.w))
  const z = delta.x.mul(footprint.w).add(delta.y.mul(footprint.z))
  const r = x.abs().sub(HALF_TRACK).mul(.49)
  const t = z.sub((AXLES[0]+AXLES[1])*.5).abs().sub((AXLES[1]-AXLES[0])*.5)
  const contact = r.pow2().add(t.mul(.72).pow2()).negate().exp()
  const body = smoothstep(5, 15, x.abs()).oneMinus().mul(smoothstep(12, 25, z.abs()).oneMinus())
  const ao = body.mul(-.83).add(1).mul(contact.mul(-.92).add(1))
  const edge = positionWorld.x.abs().max(positionWorld.z.abs())
  const wall = smoothstep(ROOM-9, ROOM, edge).mul(-.68).add(1)
  return vec4(output.rgb.mul(ao).mul(illumination).mul(wall), 1)
}

export function dustMaterial(floor: boolean) {
  const mat = new T.MeshPhysicalNodeMaterial({vertexColors:true, side:T.DoubleSide, roughness:.98, specularIntensity:.045})
  mat.outputNode = floor ? floorLight() : vec4(output.rgb.mul(illumination).mul(.68),1)
  return mat
}

// A surface gradient in millimetres. Using screen derivatives keeps a seam or
// an etched scratch attached to the plastic, including on the spinning wheels.
function microNormal(height: T.Node<'float'>) {
  const x = positionView.dFdx(), y = positionView.dFdy(), n = normalViewGeometry
  const a = y.cross(n), b = n.cross(x)
  const det = x.dot(a)
  const gradient = a.mul(height.dFdx()).add(b.mul(height.dFdy())).mul(det.sign())
  return n.mul(det.abs().max(.000001)).sub(gradient).normalize()
}

// The bake is in the frame of the arch, so a spoke rotates into and out of
// shade. Each of the four strips runs from the inner hub across the tread.
function wheelLight(atlas: T.Texture) {
  const local = bodyFromWorld.mul(vec4(positionWorld,1))
  const front = local.z.greaterThan(0)
  const axle = front.select(AXLES[1], AXLES[0])
  const row = front.select(2,0).add(local.x.greaterThan(0).select(1,0))
  const d = vec2(local.y.sub(PIN_Y),local.z.sub(axle))
  const t = d.y.atan(d.x).div(2*Math.PI)
  const r = d.length(), x = local.x.abs().sub(HALF_TRACK)
  const profile = mix(float(1.65), x.abs(), smoothstep(2.7,3.05,r)).add(float(RADIUS).sub(r))
  const v = profile.mul(x.sign()).div(11.1).add(.5).clamp(.006,.994)
  return texture(atlas,vec2(t,v.add(row).mul(.25)))
}

function bodyWear(map: T.Texture) {
  const p = positionLocal, n = normalLocal
  const u = p.z.add(21).div(42)
  const v = p.y.add(p.x.lessThan(0).select(1,17)).div(54)
  const side = texture(map,vec2(u,v.oneMinus())).rg
  const top = texture(map,vec2(u,p.x.add(43).div(54).oneMinus())).rg
  const flank = n.x.mul(p.x.sign()).clamp().mul(smoothstep(7.5,9.4,p.x.abs()))
  const upper = n.y.clamp().mul(smoothstep(6.8,10,p.y))
  return side.mul(flank).add(top.mul(upper))
}

export function plastic(detail: T.Texture, map: T.Texture, wheel: boolean, lights: PlasticLights) {
  const mat = new T.MeshPhysicalNodeMaterial({ metalness:0, ior:shell.ior, clearcoat:0, transmission:0 })
  mat.setupLightingModel = () => new PlasticLighting()
  mat.shadowSide = T.DoubleSide
  const scan = vertexColor().rgb
  const tex = triplanarTexture(texture(detail), null, null, float(wheel ? .12 : .055))
  const marks = wheel ? vec2(0) : bodyWear(map)
  const touch = tex.b.sub(.5), scratch = marks.r
  const grain = tex.r.sub(.5)
  const cavity = uv().y
  const wear = scratch.mul(.27).add(marks.g.mul(.22)).add(touch.mul(.34)).add(grain.mul(.12))
  const p = positionLocal
  let seam, pigment, roughness, profile
  let bounce: T.Node<'vec3'> = vec3(0), skyAccess: T.Node<'float'>
  if (wheel) {
    const radius = p.xy.length()
    const yellow = smoothstep(2.335, 2.455, radius).oneMinus()
    const contact = smoothstep(3.68, 3.87, radius)
    const black = mix(color(tread.color),color(0x272627),contact)
    pigment = mix(mix(black,color(rim.color),yellow),scan,.17)
    seam = smoothstep(.007, .046, p.z.sub(.07).abs()).oneMinus().mul(contact)
    mat.iorNode = mix(float(tread.ior),float(rim.ior),yellow)
    roughness = mix(float(tread.roughness),float(rim.roughness),yellow).sub(contact.mul(.045))
      .add(uv().x.sub(mix(float(.562),float(.448),yellow)).mul(.3))
    profile = yellow.greaterThan(.5).select(rim.id,tread.id)
  } else {
    const blue = smoothstep(.09, .21, scan.b.sub(scan.r))
    mat.iorNode = mix(float(trim.ior),float(shell.ior),blue)
    pigment = mix(mix(color(trim.color), color(shell.color), blue), scan, .24)
    const line = p.y.sub(5.19).add(p.z.mul(.013)).abs()
    seam = smoothstep(.004, .04, line).oneMinus().mul(normalLocal.y.abs().oneMinus()).mul(blue)
    roughness = mix(float(trim.roughness),float(shell.roughness),blue)
      .add(uv().x.sub(mix(float(.529),float(.435),blue)).mul(.34))
    profile = blue.greaterThan(.5).select(shell.id,trim.id)
  }
  const scuffed = mix(pigment,color(0xb4d5de),scratch.mul(.31).add(marks.g.mul(.039))).add(seam.mul(.017))
  const powder = wheel ? float(0) : attribute('deposit','float').mul(tex.g.pow(2).mul(3.1).add(.08)).clamp()
  const dirty = mix(scuffed, color(0x948575), powder)
  mat.colorNode = dirty.mul(grain.mul(.12).add(1)).mul(cavity.mul(.32).add(.68))
  mat.roughnessNode = roughness.add(wear).add(powder.mul(.64)).clamp(.18,.91)
  const height = grain.mul(.008).add(seam.mul(.005)).sub(scratch.mul(.017)).add(powder.mul(.012))
  mat.normalNode = microNormal(height)
  if (wheel) {
    const transfer = wheelLight(map)
    skyAccess = transfer.r.mul(.91).add(.09)
    mat.aoNode = cavity.pow(1.22).mul(skyAccess)
    const bounced = vec3(.108,.062,.032).mul(transfer.g).add(vec3(.004,.022,.05).mul(transfer.b))
      .add(vec3(.025,.026,.028).mul(transfer.a))
    bounce = bounced.mul(pigment).mul(cavity)
  } else {
    const visible = attribute('wheelVisibility','float')
    skyAccess = visible.mul(.88).add(.12)
    mat.aoNode = cavity.pow(1.24).mul(skyAccess)
  }
  mat.outputNode = plasticOutput(lights,profile,illumination,bounce,skyAccess,wheel)
  return mat
}

export function varnishedOak(albedo: T.Texture, pores: T.Texture, relief: T.Texture, marks: T.Texture) {
  const mat = new T.MeshPhysicalNodeMaterial({specularIntensity:.38})
  const grain = texture(albedo)
  const surface = texture(pores)
  const detail = texture(marks, positionWorld.xz.div(196))
  const height = texture(relief).r.sub(.5)
  const board = attribute('board', 'vec3')
  const dust = detail.b, scratches = detail.g
  const noise = detail.r.sub(.5)
  const wear = board.x
  const warm = grain.rgb.mul(vec3(1.23, 1.025, .84)).mul(board.y.mul(.26).add(.87))
  const worn = warm.mul(noise.mul(.27).add(height.mul(.3)).add(1)).add(scratches.mul(.043))
  mat.colorNode = mix(worn, vec3(.43,.34,.26), dust.mul(.42)).mul(board.z)
  mat.roughnessNode = surface.b.mul(.24).add(.145).add(noise.mul(.21)).add(wear.mul(.12))
    .add(scratches.mul(.45)).add(dust.mul(.5)).clamp(.18, .85)
  const bump = noise.mul(.10).sub(scratches.mul(.12)).add(dust.mul(.16))
  mat.normalNode = normalMap(vec3(surface.rg.add(vec2(bump.dFdx(), bump.dFdy())), 1), vec2(.68))
  mat.outputNode = floorLight()
  return mat
}

export function wovenRug(detail: T.Texture) {
  const mat = new T.MeshStandardNodeMaterial({ roughness: .89 })
  const p = positionWorld.xz
  const mark = texture(detail, p.div(17))
  const rib = p.x.mul(7).sin().add(p.y.mul(10).sin()).mul(.5)
  const stripe = p.x.sub(466).div(28).fract().sub(.5).abs()
  const stitch = smoothstep(.41, .44, stripe)
  const yarn = mix(color(0xbcb1a0), color(0x44494c), stitch)
  mat.colorNode = yarn.mul(mark.r.mul(1.3).add(.35).add(rib.mul(.24)))
  mat.normalNode = microNormal(rib.mul(.085).add(mark.r.mul(.18)))
  mat.outputNode = floorLight()
  return mat
}
