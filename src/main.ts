import './style.css'
import * as T from 'three/webgpu'
import { createStage } from './stage.ts'
import { CameraRig } from './camera.ts'
import { STEP, Simulation } from './physics.ts'
import { createOptics } from './optics.ts'
import { setupControls } from './controls.ts'
import { Resolution } from './resolution.ts'

const loading = document.querySelector<HTMLElement>('#loading')!
const canvas = document.querySelector<HTMLCanvasElement>('#scene')!
const progress = loading.querySelector('progress')!
let failed = false

function fail(error: unknown) {
  if (failed) return
  failed = true
  console.error(error)
  loading.textContent = 'Sahne açılamadı. Bağlantınızı ve tarayıcınızın WebGPU veya WebGL 2 desteğini kontrol edin.'
  const retry = document.createElement('button')
  retry.textContent = 'Tekrar dene'
  retry.onclick = () => location.reload()
  loading.append(retry)
  document.body.append(loading)
}

async function start() {
  const renderer = new T.WebGPURenderer({canvas, antialias:false, alpha:false, powerPreference:'high-performance'})
  renderer.onDeviceLost = fail
  renderer.onError = fail
  renderer.shadowMap.enabled = true
  renderer.shadowMap.type = T.PCFShadowMap
  const [stage] = await Promise.all([createStage(n => {progress.value = n*.92}), renderer.init()])
  const rig = new CameraRig()
  const optics = createOptics(renderer, stage.scene, rig)
  let simulation = new Simulation(stage.floor)
  const resolution = new Resolution()
  function resize() {
    const w = Math.max(16, innerWidth), h = Math.max(16, innerHeight)
    rig.camera.aspect = w / h
    renderer.setDrawingBufferSize(w, h, resolution.ratio(w, h, devicePixelRatio))
  }
  resize()
  window.addEventListener('resize', resize)
  const controls = setupControls(canvas, stage, rig, optics.effects, () => {simulation = new Simulation(stage.floor)})
  let last = 0, elapsed = 0
  document.addEventListener('visibilitychange', () => {last = 0})
  function draw(now: number) {
    if (failed) return
    const frameTime = last ? (now-last)/1000 : STEP
    if (!optics.exposure.samples && resolution.sample(frameTime)) resize()
    if (optics.exposure.samples === 2 && resolution.scale < 1) {
      resolution.scale = 1
      resize()
    }
    const dt = Math.min(frameTime, .1)
    last = now
    elapsed += dt
    const pose = simulation.advance(controls.input(), dt)
    rig.update(pose, dt, elapsed)
    stage.place(pose, rig.camera)
    optics.draw(dt, Math.abs(pose.speed) > .001 || pose.rattle > .002)
    controls.afterFrame(simulation.toy)
    if (loading.isConnected && !failed) {
      loading.remove()
      document.querySelector<HTMLElement>('#hud')!.hidden = false
      document.body.dataset.backend = 'isWebGPUBackend' in renderer.backend ? 'webgpu' : 'webgl2'
    }
    requestAnimationFrame(frame)
  }
  function frame(now: number) {
    try { draw(now) } catch (error) { fail(error) }
  }
  requestAnimationFrame(frame)
}

start().catch(fail)
