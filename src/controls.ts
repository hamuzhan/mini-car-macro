import { Vector2 } from 'three/webgpu'
import { CameraRig, formatStop, lenses } from './camera.ts'
import type { createStage } from './stage.ts'
import type { lighting } from './lighting.ts'
import { RollingSound } from './audio.ts'
import { clamp } from './surface.ts'
import type { Controls, Toy } from './physics.ts'

const byId = (id: string) => document.getElementById(id)!
const slider = (id: string) => byId(id) as HTMLInputElement
const percent = ['dispersion','shift','vignette','grain'] as const
const aliases: Record<string,string> = {ArrowUp:'KeyW', ArrowDown:'KeyS', ArrowRight:'KeyD', ArrowLeft:'KeyA'}
const driving = ['KeyW','KeyA','KeyS','KeyD','Space']

export function setupControls(canvas: HTMLCanvasElement, stage: Awaited<ReturnType<typeof createStage>>,
  rig: CameraRig, effects: ReturnType<typeof lighting>['effects'], resetCar: () => void) {
  const hud = byId('hud'), spot = byId('spot'), notice = byId('notice')
  const pressed = new Set<string>()
  const pointers = new Map<number,Vector2>()
  let sound: RollingSound | undefined, audible = false, photo = false
  let messageTimer = 0, focusTimer = 0

  function message(text: string) {
    notice.textContent = text
    notice.hidden = false
    clearTimeout(messageTimer)
    messageTimer = window.setTimeout(() => {notice.hidden = true}, 1320)
  }

  const panels = ['lenses','settings','help']
  // Pointer clicks must not leave a toolbar button consuming Space or Tab.
  hud.addEventListener('click', e => {
    if (e.detail && e.target instanceof Element) e.target.closest('button')?.blur()
  })
  function showPanel(id = '') {
    for (const panel of panels) {
      const open = panel === id
      byId(panel).hidden = !open
      document.querySelector(`[aria-controls="${panel}"]`)!.setAttribute('aria-expanded', String(open))
    }
    if (id) hud.hidden = false
  }
  const togglePanel = (name: string) => showPanel(byId(name).hidden ? name : '')
  hud.querySelectorAll<HTMLButtonElement>('[aria-controls]').forEach(btn => {
    btn.onclick = () => togglePanel(btn.getAttribute('aria-controls')!)
  })
  hud.querySelectorAll<HTMLButtonElement>('.close').forEach(btn => btn.onclick = () => showPanel())

  function value(id: string, number: number, text: string) {
    const range = slider(id)
    range.value = String(number)
    range.style.setProperty('--value', `${100*(range.valueAsNumber-Number(range.min))/(Number(range.max)-Number(range.min))}%`)
    range.setAttribute('aria-valuetext', text)
    byId(id === 'fStop' ? 'fValue' : `${id}Value`).textContent = text
  }
  function syncFocus() {
    const distance = rig.settingsNow.manualDistance ?? rig.focus
    const position = Math.log(distance/rig.minFocus) / Math.log(rig.maxFocus/rig.minFocus)
    value('distance', position, `${distance.toFixed(1)} mm`)
  }
  function sync() {
    const settings = rig.settingsNow
    const f = formatStop(rig.aperture)
    byId('lensName').textContent = `${rig.lens.brand} ${rig.lens.name}`
    byId('aperture').textContent = f
    byId('af').textContent = byId('toggleFocus').textContent = rig.auto ? 'AF-C' : 'MF'
    byId('af').classList.toggle('manual', !rig.auto)
    slider('fStop').max = String(rig.stops.length-1)
    value('fStop', rig.stops.indexOf(rig.aperture), f)
    value('zoom', rig.zoomLevel, `${rig.magnification.toFixed(2)}×`)
    syncFocus()
    value('exposure', settings.exposure, `${settings.exposure > 0 ? '+' : ''}${settings.exposure.toFixed(1)} EV`)
    for (const id of percent) value(id,settings[id],`%${settings[id]}`)
    Array.from(byId('lenses').children).forEach((btn,i) => btn.setAttribute('aria-pressed', String(rig.index === i)))
  }
  function select(index: number) {
    rig.setLens(index)
    if (!byId('lenses').hidden) showPanel()
    sync()
  }
  lenses.forEach((l, i) => {
    const btn = document.createElement('button')
    btn.innerHTML = `<kbd>${i+1}</kbd><span><strong>${l.brand} ${l.name}</strong><small>${formatStop(l.min)} · ${l.sensor === 36 ? 'Full Frame' : 'APS-C'} · ${l.limit}:1</small></span><svg><use href="#check"/></svg>`
    btn.onclick = () => select(i)
    byId('lenses').append(btn)
  })
  slider('fStop').oninput = () => {rig.settingsNow.aperture = rig.stops[slider('fStop').valueAsNumber]; sync()}
  slider('zoom').oninput = () => {rig.zoomLevel = slider('zoom').valueAsNumber; sync()}
  slider('distance').oninput = () => {
    rig.manual(rig.minFocus * (rig.maxFocus/rig.minFocus)**slider('distance').valueAsNumber)
    sync()
  }
  for (const id of ['exposure', ...percent] as const) {
    slider(id).oninput = () => {rig.settingsNow[id] = slider(id).valueAsNumber; sync()}
  }
  byId('aperture').onclick = () => togglePanel('settings')
  byId('af').onclick = byId('toggleFocus').onclick = () => {rig.toggleAuto(); sync()}
  byId('defaults').onclick = () => {rig.restoreLens(); sync()}
  for (const key of ['gi','ao','sss'] as const) {
    const toggle = byId(key) as HTMLButtonElement
    const syncToggle = () => toggle.setAttribute('aria-checked', String(effects[key]))
    if (key === 'gi' && !effects.canBounce) {
      toggle.disabled = true
      toggle.title = 'Bu aygıtta SSGI desteklenmiyor.'
    }
    toggle.onclick = () => {effects[key] = !effects[key]; syncToggle()}
    syncToggle()
  }
  byId('resetCamera').onclick = () => {rig.reset(); sync(); message('Takip kamerası')}
  byId('resetCar').onclick = byId('touchReset').onclick = () => {resetCar(); rig.reset(); sync()}
  byId('photo').onclick = () => {photo = true}
  byId('sound').onclick = async () => {
    try {
      sound ??= new RollingSound()
      audible = !audible
      if (audible) await sound.resume()
      else await sound.suspend()
      const label = audible ? 'Sesi kapat' : 'Sesi aç'
      byId('sound').setAttribute('aria-pressed',String(audible))
      byId('sound').setAttribute('aria-label',label)
      byId('sound').title = label + ' (M)'
      byId('sound').querySelector('use')!.setAttribute('href', audible ? '#speaker' : '#mute')
    } catch {audible = false; message('Ses başlatılamadı')}
  }
  byId('screen').hidden = !document.fullscreenEnabled
  byId('screen').onclick = async () => {
    try {
      if (document.fullscreenElement) await document.exitFullscreen()
      else await document.documentElement.requestFullscreen()
    } catch {message('Tam ekran kullanılamıyor')}
  }
  document.addEventListener('fullscreenchange', () => {
    const full = Boolean(document.fullscreenElement)
    const btn = byId('screen')
    btn.querySelector('use')!.setAttribute('href',full ? '#collapse' : '#expand')
    btn.title = full ? 'Tam ekrandan çık' : 'Tam ekran'
    btn.setAttribute('aria-label',btn.title)
  })

  function hold(code: string, down: boolean) {
    if (pressed.has(code) === down) return
    if (down) pressed.add(code)
    else pressed.delete(code)
    hud.querySelectorAll(`[data-key="${code}"], [data-drive="${code}"]`).forEach(el => el.classList.toggle('pressed',down))
  }
  const clear = () => {pressed.forEach(code => hold(code,false)); pointers.clear()}
  window.addEventListener('blur', clear)
  document.addEventListener('visibilitychange', () => {
    clear()
    if (audible && sound) {
      if (document.hidden) void sound.suspend()
      else void sound.resume()
    }
  })
  window.addEventListener('keydown', e => {
    if (e.ctrlKey || e.metaKey || e.altKey) return
    if (e.target instanceof HTMLInputElement && e.code.startsWith('Arrow')) return
    if (e.code === 'Space' && e.target instanceof HTMLButtonElement && e.target.matches(':focus-visible')) return
    const code = aliases[e.code] || e.code
    if (driving.includes(code)) {e.preventDefault(); hold(code,true); return}
    if (e.repeat && !['KeyQ','KeyE'].includes(code)) return
    if (e.key === '?') {togglePanel('help'); return}
    if (code === 'Tab' && (e.shiftKey || e.target instanceof HTMLInputElement || e.target instanceof HTMLButtonElement)) return
    switch (code) {
      case 'Digit1': case 'Digit2': case 'Digit3': select(Number(code.slice(-1))-1); break
      case 'KeyQ': case 'KeyE': rig.changeAperture(code === 'KeyQ' ? -1 : 1); sync(); break
      case 'KeyH': showPanel(); hud.hidden = !hud.hidden; break
      case 'KeyP': photo = true; break
      case 'KeyM': byId('sound').click(); break
      case 'KeyF': byId('af').click(); break
      case 'KeyC': byId('resetCamera').click(); break
      case 'KeyR': hold(code,true); byId('resetCar').click(); break
      case 'Tab': togglePanel('settings'); break
      case 'Escape': showPanel(); hud.hidden = false; break
      default: return
    }
    e.preventDefault()
  })
  window.addEventListener('keyup', e => hold(aliases[e.code] || e.code,false))
  hud.querySelectorAll<HTMLButtonElement>('[data-drive]').forEach(btn => {
    btn.onpointerdown = e => {btn.setPointerCapture(e.pointerId); hold(btn.dataset.drive!,true)}
    btn.onlostpointercapture = () => hold(btn.dataset.drive!,false)
  })
  canvas.oncontextmenu = e => e.preventDefault()
  let drag = 0, pinch = 0
  canvas.onpointerdown = e => {
    drag = panels.some(id => !byId(id).hidden) || e.button !== 0 ? 10 : 0
    showPanel()
    canvas.setPointerCapture(e.pointerId)
    pointers.set(e.pointerId,new Vector2(e.clientX,e.clientY))
    if (pointers.size === 2) {
      const [a,b] = pointers.values()
      pinch = a.distanceTo(b)
      drag = 10
    }
  }
  canvas.onpointermove = e => {
    const p = pointers.get(e.pointerId)
    if (!p) return
    const dx = e.clientX-p.x, dy = e.clientY-p.y
    drag += Math.hypot(dx,dy)
    p.set(e.clientX,e.clientY)
    if (pointers.size > 1) {
      const [a,b] = pointers.values()
      const next = a.distanceTo(b)
      rig.zoom(Math.log((pinch+1)/(next+1)))
      pinch = next
      sync()
    } else if (drag > 3) rig.orbit(dx,dy)
  }
  canvas.onpointerup = e => {
    if (pointers.has(e.pointerId) && drag <= 3) {
      const ndc = new Vector2(e.clientX*2/innerWidth-1, 1-e.clientY*2/innerHeight)
      if (rig.focusAt(ndc, stage.car, stage.pickable)) {
        spot.style.left = `${e.clientX}px`
        spot.style.top = `${e.clientY}px`
        spot.hidden = false
        clearTimeout(focusTimer)
        focusTimer = window.setTimeout(() => {spot.hidden=true},650)
        sync()
      }
    }
    pointers.delete(e.pointerId)
  }
  canvas.onlostpointercapture = e => pointers.delete(e.pointerId)
  canvas.addEventListener('wheel', e => {
    e.preventDefault()
    const delta = clamp((e.deltaY || e.deltaX)*(e.deltaMode===1 ? 15 : 1), -170,170)
    if (e.shiftKey) rig.manual((rig.settingsNow.manualDistance ?? rig.focus) * Math.exp(delta*.00023))
    else rig.zoom(delta*.00135)
    sync()
  }, {passive:false})

  sync()
  const key = (code: string) => Number(pressed.has(code))
  function input(): Controls {
    return {gas:key('KeyW')-key('KeyS'), steer:key('KeyA')-key('KeyD'), brake:pressed.has('Space')}
  }
  function afterFrame(toy: Toy) {
    if (audible) sound?.update(toy)
    if (!byId('settings').hidden) {
      const zoom = `${rig.magnification.toFixed(2)}×`
      if (byId('zoomValue').textContent !== zoom) value('zoom', rig.zoomLevel, zoom)
      if (rig.auto && byId('distanceValue').textContent !== `${rig.focus.toFixed(1)} mm`) syncFocus()
    }
    if (photo) {
      photo = false
      const name = `makro-${rig.lens.focal}mm-${Date.now()}.png`
      canvas.toBlob(blob => {
        if (!blob) {message('Fotoğraf kaydedilemedi'); return}
        const link = document.createElement('a')
        link.href = URL.createObjectURL(blob)
        link.download = name
        link.click()
        window.setTimeout(() => URL.revokeObjectURL(link.href), 15000)
        message('Fotoğraf kaydedildi')
      }, 'image/png')
    }
  }
  return {input,afterFrame}
}
