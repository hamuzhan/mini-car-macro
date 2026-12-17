import * as T from 'three/webgpu'
import { Fn, Loop, float, hash, mix, renderOutput, rtt, smoothstep, texture, uniform, uniformArray,
  uv, vec2, vec3, vec4 } from 'three/tsl'
import { gaussianBlur } from 'three/addons/tsl/display/GaussianBlurNode.js'
import { CameraRig } from './camera.ts'
import { damp } from './physics.ts'
import { smooth } from './surface.ts'
import { Exposure, EXPOSURES, pupilCamera, pupilPoint, sensorJitter } from './aperture.ts'
import { lighting } from './lighting.ts'

// Add radiance and pupil transmission separately. Normalize only once, before
// the lens tint, exposure, tone mapping and sensor noise are applied.
function integrator(node: T.Node<'vec4'>) {
  const target = new T.RenderTarget(1,1,{type:T.HalfFloatType,depthBuffer:false})
  const material = new T.NodeMaterial()
  material.fragmentNode = node
  material.transparent = true
  material.depthTest = material.depthWrite = false
  material.blending = T.CustomBlending
  material.blendSrc = material.blendDst = T.OneFactor
  const quad = new T.QuadMesh(material)
  const image = texture(target.texture)
  return {target, quad, rgb:image.rgb.div(image.a.max(.001))}
}

const liveViews = [new T.Vector2(-.4,-.13),new T.Vector2(.4,.13)]

export function createOptics(renderer: T.WebGPURenderer, scene: T.Scene, rig: CameraRig) {
  const pipeline = new T.RenderPipeline(renderer)
  pipeline.outputColorTransform = false
  rig.camera.coordinateSystem = renderer.coordinateSystem
  const view = rig.camera.clone()
  const sensor = lighting(renderer, scene, rig.camera, view)
  const {image, effects} = sensor
  const exposure = new Exposure()
  const pixels = uniform(new T.Vector2(1280,720)), pupil = uniform(new T.Vector2())
  const distortion = uniform(0), axial = uniform(0), lateral = uniform(0), vignette = uniform(0)
  const colour = uniform(new T.Vector3(1,1,1)), curvature = uniform(0), catEye = uniform(0)
  const intensity = uniform(1), grain = uniform(.024), seed = uniform(0), progress = uniform(0)
  const uv0 = uv(), field = uv0.sub(.5).mul(2), r2 = field.dot(field).mul(.5)

  // For a stationary composition every exposure is a new visibility test at
  // the lens, including through the windows and behind the edge of the wing.
  const physical = integrator(Fn(() => {
    const delta = pupil.div(pixels)
    const q = uv0.add(delta.mul(r2).mul(curvature))
    const fringe = delta.mul(axial)
    // Limit aliasing of pinpoint reflections in the *far* background at finite
    // sample counts. Never average through a depth discontinuity at this step.
    const center = image.sample(q).level(float(0)).toVar()
    const level = center.a.abs().mul(.054).max(1).log2()
    const filtered = image.sample(q).level(level).toVar()
    const sameSurface = smoothstep(.025,.14,filtered.a.sub(center.a).abs().div(center.a.abs().add(1))).oneMinus()
    const lod = level.mul(sameSurface)
    const rgb = vec3(image.sample(q.add(fringe)).level(lod).r, image.sample(q).level(lod).g,
      image.sample(q.sub(fringe)).level(lod).b)
    // Barrel clipping: an off-axis pixel sees only the intersection of the
    // diaphragm and the apparent exit pupil. Normalize by transmitted weight.
    const exit = pupil.add(field.mul(catEye).mul(vec2(1,.72)))
    const weight = smoothstep(1,1.08,exit.length()).oneMinus()
    return vec4(rgb.mul(weight),weight)
  })())

  // While driving, split the aperture into two halves. Each has its own scene,
  // depth, visibility and indirect lighting. Reconstruct the remainder of each
  // half from that view; never keep old frames of a moving subject.
  const taps = 24
  const samples = uniformArray<'vec2'>(Array.from({length:taps}, (_,i) => {
    const angle = i*2.39996323, r = Math.sqrt((i+.5)/taps)
    const x = Math.cos(angle)*r*.56, y = Math.sin(angle)*r
    return new T.Vector2(x*.951-y*.309,x*.309+y*.951)
  }), 'vec2')
  const preview = integrator(Fn(() => {
    const center = image.sample(uv0).level(float(0)).toVar()
    const limit = pixels.x.mul(.068)
    const radius = center.a.abs().min(limit).toVar()
    // An out-of-focus occluder also covers the surface just outside its edge.
    // Search neighbours for that nearer layer instead of drawing a sharp mask.
    const spread = float(0).toVar()
    for (const d of [2.5,10,32]) {
      const step = vec2(d).div(pixels)
      for (const [x,y] of [[1,0],[-1,0],[0,1],[0,-1]]) {
        const p = uv0.add(step.mul(vec2(x,y)))
        const c = image.sample(p).level(float(Math.log2(d*.42))).a
        const reach = smoothstep(.4*d,1.2*d,c.abs()).mul(smoothstep(0,2,center.a.sub(c)))
        spread.assign(spread.max(c.abs().min(limit).mul(reach)))
      }
    }
    const disc = radius.max(spread).toVar(), level = disc.mul(.23).max(1).log2().toVar()
    const theta = uv0.mul(pixels).dot(vec2(.06711056,.00583715)).fract().mul(52.982).fract().sub(.5).mul(.46)
    const sum = vec3(0).toVar(), total = float(0).toVar()
    Loop(taps, ({i}) => {
      const p = samples.element(i)
      const s = theta.sin(), c = theta.cos()
      const offset = vec2(p.x.mul(c).sub(p.y.mul(s)),p.y.mul(c).add(p.x.mul(s)))
      const q = uv0.add(offset.mul(disc).div(pixels))
      const tap = image.sample(q).level(level).toVar()
      const reaches = smoothstep(-1,1,tap.a.abs().sub(offset.length().mul(disc)))
      const behind = smoothstep(0,2,tap.a.sub(center.a)).mul(smoothstep(.5,2.5,radius))
      const w = reaches.max(behind).add(.0001)
      const local = mix(center.rgb,tap.rgb,smoothstep(.25,1.6,radius).max(reaches))
      sum.addAssign(local.mul(w))
      total.addAssign(w)
    })
    const coverage = total.div(taps).max(smoothstep(.4,1.6,radius)).clamp()
    return vec4(mix(center.rgb,sum.div(total),coverage),1)
  })())

  const resolved = mix(preview.rgb, physical.rgb, progress)
  const highlights = rtt(resolved.sub(1.18).max(0), null, null, {resolutionScale:.2, depthBuffer:false})
  const glow = gaussianBlur(highlights, 1, 3)
  const developed = rtt(vec4(resolved.add(glow.rgb.mul(.069)),1),null,null,{depthBuffer:false})
  pipeline.outputNode = Fn(() => {
    const pos = uv0.add(field.mul(r2).mul(distortion).mul(.45))
    const split = field.mul(lateral).mul(r2.mul(.75).add(.25))
    const rgb = vec3(developed.sample(pos.add(split)).r, developed.sample(pos).g, developed.sample(pos.sub(split)).b)
    const falloff = r2.mul(r2.add(.35)).mul(vignette).mul(-.74).exp2()
    const linear = rgb.mul(colour).mul(falloff).mul(intensity)
    const film = renderOutput(vec4(linear, 1), T.ACESFilmicToneMapping, T.SRGBColorSpace).rgb
    const grainId = uv0.mul(pixels).floor().dot(vec2(1,4949)).add(seed.mul(433035))
    const noise = hash(grainId.toUint()).add(hash(grainId.add(1099999).toUint())).sub(1).mul(grain)
    return vec4(film.add(noise).clamp(),1)
  })()

  let lastLens = -1, lastStop = -1, response = 1, time = 0
  function draw(dt: number, moving: boolean) {
    const l = rig.lens, f = rig.aperture, wide = l.min/f
    const size = renderer.getDrawingBufferSize(pixels.value)
    const circle = l.focal * rig.projection * size.x / (2*f*l.sensor*rig.focus)
    const live = exposure.resetIfChanged(rig,size,moving,effects.gi,effects.ao,effects.sss)
    if (lastLens !== rig.index || lastStop !== f) {
      if (lastLens !== -1) response *= Math.min(1.27,Math.max(.74,(lastStop/f)**2))
      lastLens = rig.index
      lastStop = f
    }
    distortion.value = l.barrel
    curvature.value = l.curve * circle / rig.focus
    catEye.value = l.catsEye * wide
    const settings = rig.settingsNow
    colour.value.set(1+(l.transmission[0]-1)*settings.shift/100,1,1+(l.transmission[2]-1)*settings.shift/100)
    lateral.value = l.lateral * settings.dispersion/100
    vignette.value = l.vignette * (.17 + .83 * wide**2) * settings.vignette/100
    axial.value = l.axial * circle / rig.focus * settings.dispersion/100
    const effective = f * (1+rig.magnification)
    grain.value = (.012 + Math.min(.046,effective*.00075)) * settings.grain / 100
    response = damp(response,1,6,dt)
    intensity.value = response * (2**settings.exposure)
    seed.value = ((time += dt)*17.49) % 1

    const shutter = rig.fresh || dt > .055 ? 0 : Math.min(.7,1/(300*Math.max(.001,dt)))
    const pass = live ? preview : physical
    const count = live ? liveViews.length : Math.min(1, EXPOSURES-exposure.samples)
    for (let k=0; k<count; k++) {
      const i = live ? k : exposure.samples++
      const aperture = live ? liveViews[k] : pupilPoint(i,l.blades,wide)
      const shift = live ? null : sensorJitter(i,rig,size)
      pupilCamera(view,rig,aperture,shift?.x,shift?.y)
      pupil.value.set(aperture.x,-aperture.y)
      sensor.render(size,rig.focus,circle,live,live ? shutter : 0,i)
      pass.target.setSize(size.x,size.y)
      renderer.setRenderTarget(pass.target)
      renderer.setClearColor(0,0)
      renderer.autoClear = i === 0
      pass.quad.render(renderer)
      renderer.autoClear = true
      renderer.setRenderTarget(null)
    }
    progress.value = smooth(3,26,exposure.samples)
    renderer.domElement.dataset.samples = String(exposure.samples)
    pipeline.render()
  }
  return {draw,effects,exposure}
}
