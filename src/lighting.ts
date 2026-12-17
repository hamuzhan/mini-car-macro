import * as T from 'three/webgpu'
import { diffuseColor, float, Fn, If, Loop, mrt, normalViewGeometry, output, perspectiveDepthToViewZ,
  positionLocal, texture, uniform, uv, varying, vec2, vec3, vec4 } from 'three/tsl'
import { ssgi } from 'three/addons/tsl/display/SSGINode.js'
import { ao } from 'three/addons/tsl/display/GTAONode.js'
import { createDiffusion, polymerLight, scattering } from './scattering.ts'

// A lens can render multiple views in one animation frame. Calculate velocity
// once per object and frame, with the unshifted camera, to exclude parallax.
function motionVectors(camera: T.Camera) {
  const matrices = new WeakMap<T.Object3D, {frame: number, now: T.Matrix4, last: T.Matrix4}>()
  function transform({object, frameId}: T.NodeFrame) {
    let item = matrices.get(object!)
    if (!item) {
      item = {frame:-1, now:new T.Matrix4(), last:new T.Matrix4()}
      matrices.set(object!,item)
    }
    if (item.frame !== frameId) {
      item.last.copy(item.now)
      item.now.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).multiply(object!.matrixWorld)
      if (item.frame !== frameId-1) item.last.copy(item.now)
      item.frame = frameId
    }
    return item
  }
  const now = uniform(new T.Matrix4()).onObjectUpdate(frame => transform(frame).now)
  const last = uniform(new T.Matrix4()).onObjectUpdate(frame => transform(frame).last)
  const a = varying(now.mul(vec4(positionLocal,1))), b = varying(last.mul(vec4(positionLocal,1)))
  return a.xy.div(a.w).sub(b.xy.div(b.w)).mul(vec2(.5,-.5))
}

export function lighting(renderer: T.WebGPURenderer, scene: T.Scene, camera: T.PerspectiveCamera, view: T.PerspectiveCamera) {
  const g = new T.RenderTarget(1, 1, { count:4, type:T.HalfFloatType, depthTexture:new T.DepthTexture(1,1) })
  const [light, normals, base, diffuse] = g.textures
  light.name = 'output'
  normals.name = 'normal'
  base.name = 'albedo'
  base.type = T.UnsignedByteType
  diffuse.name = 'diffuse'
  // Store the two motion components in spare half-float channels. This leaves
  // demodulated RGB together for a single fetch at each diffusion sample.
  const velocity = motionVectors(camera)
  const attributes = mrt({output:vec4(output.rgb,velocity.x), normal:vec4(normalViewGeometry,polymerLight.a),
    albedo:diffuseColor, diffuse:vec4(polymerLight.rgb,velocity.y)})
  const frame = texture(light), depth = texture(g.depthTexture!), normal = texture(normals)
  const tint = texture(base), irradiance = texture(diffuse)
  const zAt = (at: T.Node<'vec2'>) => perspectiveDepthToViewZ(depth.sample(at).level(float(0)).r, float(view.near), float(view.far)).negate()
  const canBounce = !('isWebGPUBackend' in renderer.backend) || renderer.hasFeature('rg11b10ufloat-renderable')
  const effects = {gi:canBounce, ao:true, sss:true, canBounce}
  // The visibility bitmask gives both hemisphere occlusion and one diffuse
  // bounce from visible surfaces. Work in mm, even as magnification changes.
  const bounce = canBounce ? ssgi(frame,depth,normal,view) : null
  const occlusion = bounce ?? ao(depth,normal,view)
  occlusion.updateBeforeType = T.NodeUpdateType.RENDER
  occlusion.thickness.value = 1.45
  occlusion.radius.value = bounce ? 18 : 4.5
  if (bounce) {
    bounce.useScreenSpaceSampling.value = false
    bounce.useLinearThickness.value = false
    bounce.expFactor.value = 2.15
    bounce.backfaceLighting.value = 0
    bounce.giIntensity.value = 2.5
    bounce.aoIntensity.value = 1.25
  }
  const indirect = bounce ? bounce.getGINode() : null
  const visibility = 'getAONode' in occlusion ? occlusion.getAONode() : occlusion.getTextureNode()
  const giGain = uniform(1), aoGain = uniform(1), stride = uniform(new T.Vector2())
  const focus = uniform(60), circle = uniform(0), shutter = uniform(0)
  const at = uv()
  const image = new T.RenderTarget(1,1,{type:T.HalfFloatType, depthBuffer:false,
    minFilter:T.LinearMipmapLinearFilter, generateMipmaps:true})
  const diffusion = createDiffusion()
  const develop = (lit: boolean) => {
    const mat = new T.NodeMaterial()
    mat.fragmentNode = Fn(() => {
      const z = zAt(at).toVar()
      const plastic = normal.w.greaterThan(.5).and(depth.r.lessThan(1))
      const radiance = frame.rgb.toVar()
      // Only redistribute physical diffuse light. GGX, the directional
      // through-light and the local pigment stay at the original surface.
      const change = vec3(0).toVar()
      If(plastic.and(scattering.greaterThan(0)), () => {
        change.assign(diffusion.gather(irradiance,normal,z,zAt).mul(tint.rgb))
        radiance.addAssign(change)
      })
      if (lit) {
        // Cross-bilateral reconstruction prevents indirect light crossing a
        // silhouette or spreading from the floor onto a tyre or window frame.
        const n = normal.xyz.toVar(), sum = vec4(0).toVar(), total = float(0).toVar()
        for (const [x,y] of [[0,0],[1,0],[-1,0],[0,1],[0,-1],[-1,1],[1,-1],[1,1],[-1,-1]]) {
          const p = at.add(stride.mul(vec2(x,y)))
          const dz = zAt(p).sub(z).abs()
          const w = normal.sample(p).xyz.dot(n).clamp().pow(8).mul(dz.mul(-6).exp2())
            .mul(x === 0 && y === 0 ? 2 : x*y ? .65 : 1).toVar()
          const rgb = indirect ? indirect.sample(p).rgb : vec3(0)
          sum.addAssign(vec4(rgb, visibility.sample(p).r).mul(w))
          total.addAssign(w)
        }
        const light = sum.div(total.max(.0001))
        // Only the ambient part is occluded; preserve the sun and specular peaks.
        const front = irradiance.rgb.mul(tint.rgb).add(change)
        const ambient = plastic.select(front,frame.rgb).min(tint.rgb.mul(.58).add(.021))
        const shadow = ambient.mul(light.a.oneMinus().mul(aoGain))
        const bounced = light.rgb.mul(tint.rgb).mul(giGain)
        const mask = total.greaterThan(.001).and(depth.r.lessThan(1)).select(1,0)
        radiance.addAssign(bounced.sub(shadow).mul(mask))
      }
      const flow = vec2(frame.a,irradiance.a).mul(shutter).clamp(-.025,.025)
      If(flow.length().greaterThan(.00032).and(depth.r.lessThan(1)), () => {
        const blur = vec3(0).toVar()
        Loop(6, ({i}) => {
          const u = float(i).add(.5).div(6).sub(.5)
          blur.addAssign(frame.sample(at.add(flow.mul(u))).level(float(0)).rgb)
        })
        radiance.addAssign(blur.sub(frame.rgb.mul(6)).div(7))
      })
      return vec4(radiance.clamp(0,16), z.sub(focus).div(z).mul(circle))
    })()
    return new T.QuadMesh(mat)
  }
  const illuminated = develop(true), plain = develop(false)
  function render(size: T.Vector2, distance: number, coc: number, live: boolean, motion: number, sample: number) {
    scattering.value = effects.sss ? 1 : 0
    g.setSize(size.x,size.y)
    image.setSize(size.x,size.y)
    renderer.setRenderTarget(g)
    renderer.setMRT(attributes)
    renderer.render(scene,view)
    renderer.setMRT(null)
    const scale = live ? .5 : 1
    occlusion.resolutionScale = scale
    occlusion.useTemporalFiltering = !live
    if (bounce) {
      bounce.sliceCount.value = live ? 2 : 4
      bounce.stepCount.value = live ? 9 : 16
    }
    giGain.value = effects.gi ? 1 : 0
    aoGain.value = effects.ao ? .62 : 0
    stride.value.set(1/(size.x*scale),1/(size.y*scale))
    focus.value = distance
    circle.value = coc
    shutter.value = motion
    if (effects.sss) diffusion.update(view,size,live,sample)
    renderer.setRenderTarget(image)
    const quad = effects.gi || effects.ao ? illuminated : plain
    quad.render(renderer)
    renderer.setRenderTarget(null)
  }
  return { image:texture(image.texture), effects, render }
}
