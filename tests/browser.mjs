import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { chromium } from 'playwright-core'
import { preview } from 'vite'

let server, browser
before(async () => {
  server = await preview({preview:{host:'127.0.0.1',port:0}, logLevel:'error'})
  browser = await chromium.launch({channel:'chrome', headless:true})
})
after(async () => {
  await browser?.close()
  await server?.close()
})

async function open(t, width, height, fallback = false) {
  const page = await browser.newPage({viewport:{width,height}, hasTouch:width < 500})
  const errors = []
  t.after(async () => {
    await page.close()
    assert.deepEqual(errors, [])
  })
  page.on('pageerror', err => errors.push(err.message))
  page.on('console', msg => {
    if (msg.type() === 'error' || /shader error|GPUValidationError/i.test(msg.text())) errors.push(msg.text())
  })
  page.on('response', res => { if (res.status() >= 400) errors.push(`${res.status()} ${res.url()}`) })
  if (fallback) await page.addInitScript(() => Object.defineProperty(navigator, 'gpu', {value:undefined}))
  page.setDefaultTimeout(12000)
  await page.goto(server.resolvedUrls.local[0])
  await page.waitForSelector('#hud')
  assert.equal(await page.getAttribute('body', 'data-backend'), fallback ? 'webgl2' : 'webgpu')
  return page
}

async function photo(page) {
  const [download] = await Promise.all([page.waitForEvent('download'), page.click('#photo')])
  assert.match(download.suggestedFilename(), /^makro-24mm-\d+\.png$/)
  const data = await readFile(await download.path())
  // Decode the actual saved frame, so a black canvas or failed shader is caught.
  const counts = await page.evaluate(async encoded => {
    const blob = await (await fetch('data:image/png;base64,'+encoded)).blob()
    const image = await createImageBitmap(blob)
    const ctx = new OffscreenCanvas(320,180).getContext('2d')
    ctx.drawImage(image, 0,0,320,180)
    const {data} = ctx.getImageData(0,0,320,180)
    let blue = 0, yellow = 0
    for (let i=0; i<data.length; i+=4) {
      const r = data[i], g = data[i+1], b = data[i+2]
      if (b > r+45 && g > r+23) blue++
      if (r > 155 && g > 105 && b < 65) yellow++
    }
    return {blue, yellow}
  }, data.toString('base64'))
  assert.ok(counts.blue > 1500 && counts.yellow > 25, JSON.stringify(counts))
}

test('production WebGPU: photo, focus, lenses, aperture and driving controls', async t => {
  const page = await open(t, 1280, 800)
  await photo(page)
  await page.keyboard.press('Tab')
  assert.ok(await page.isVisible('#settings'))
  for (const key of ['sss','gi','ao','sss','gi','ao']) {
    const toggle = page.locator(`#${key}`)
    if (await toggle.isDisabled()) continue
    const wasOn = await toggle.getAttribute('aria-checked') === 'true'
    await toggle.click()
    assert.equal(await toggle.getAttribute('aria-checked'), String(!wasOn))
    await page.waitForFunction(() => Number(document.querySelector('#scene').dataset.samples) >= 3)
  }
  await page.keyboard.press('2')
  assert.match(await page.textContent('#lensName'), /Fujinon XF 30/)
  assert.equal(await page.textContent('#aperture'), 'f/2.8')
  await page.keyboard.press('e')
  assert.equal(await page.textContent('#aperture'), 'f/3.2')
  await page.keyboard.press('3')
  assert.match(await page.textContent('#lensName'), /Fujinon XF 80/)
  assert.equal(await page.textContent('#aperture'), 'f/2.8')
  await page.keyboard.press('2')
  assert.equal(await page.textContent('#aperture'), 'f/3.2')
  await page.keyboard.press('q')
  await page.keyboard.press('Escape')
  await page.keyboard.press('f')
  assert.equal(await page.textContent('#af'), 'MF')
  await page.mouse.click(532, 501)
  assert.ok(await page.isVisible('#spot'))
  assert.equal(await page.textContent('#af'), 'AF-C')
  const zoom = Number(await page.inputValue('#zoom'))
  await page.mouse.wheel(0, -150)
  await page.waitForFunction(z => document.querySelector('#zoom').valueAsNumber > z, zoom)
  await page.keyboard.down('Shift')
  await page.mouse.wheel(0, 70)
  await page.waitForFunction(() => document.querySelector('#af').textContent === 'MF')
  await page.keyboard.up('Shift')
  await page.keyboard.press('c')
  await page.click('#configure')
  await page.click('#defaults')
  await page.keyboard.press('1')
  await page.waitForFunction(() => parseFloat(document.querySelector('#zoomValue').textContent) > .5)
  await page.keyboard.down('w')
  await page.keyboard.down('a')
  await page.waitForFunction(() => parseFloat(document.querySelector('#zoomValue').textContent) < .42)
  await page.keyboard.up('a')
  await page.keyboard.up('w')
  await page.keyboard.down('Space')
  assert.ok(await page.isVisible('[data-key=Space].pressed'))
  await page.keyboard.up('Space')
  await page.keyboard.press('r')
  await page.waitForFunction(() => parseFloat(document.querySelector('#zoomValue').textContent) > .5)
  await page.keyboard.press('Escape')
  await page.keyboard.down('ArrowUp')
  assert.ok(await page.isVisible('[data-key=KeyW].pressed'))
  await page.evaluate(() => dispatchEvent(new Event('blur')))
  assert.equal(await page.locator('.pressed').count(), 0)
  await page.keyboard.up('ArrowUp')
  await page.keyboard.press('m')
  await page.waitForSelector('#sound[aria-pressed=true]')
  await page.keyboard.press('m')
  await page.waitForSelector('#sound[aria-pressed=false]')
  await page.keyboard.press('h')
  assert.ok(await page.isHidden('#hud'))
  await page.keyboard.press('h')
  await page.click('#shortcuts')
  assert.ok(await page.isVisible('#help'))
})

test('touch viewport, lens menu, pointer release and WebGL 2 fallback', async t => {
  const page = await open(t, 390, 844, true)
  assert.ok(await page.isVisible('#touch'))
  await photo(page)
  await page.tap('#lens')
  await page.tap('#lenses button:nth-child(3)')
  assert.match(await page.textContent('#lensName'), /XF 80/)
  const btn = page.locator('[data-drive=KeyW]')
  const {x,y,width,height} = await btn.boundingBox()
  await page.mouse.move(x + width/2, y + height/2)
  await page.mouse.down()
  assert.ok(await btn.evaluate(el => el.classList.contains('pressed')))
  await page.mouse.move(200,400)
  await page.mouse.up()
  await page.waitForSelector('[data-drive=KeyW].pressed', {state:'hidden'})
  await page.setViewportSize({width:844,height:390})
  await page.waitForFunction(() => document.querySelector('#scene').width > document.querySelector('#scene').height)
})

test('SSS redistributes light on the blue shell and yellow rims with GI and AO disabled', async t => {
  const page = await open(t, 896, 560)
  await page.evaluate(() => {
    const grain = document.querySelector('#grain')
    grain.value = '0'
    grain.dispatchEvent(new Event('input'))
    for (const toggle of document.querySelectorAll('#gi, #ao')) {
      if (toggle.getAttribute('aria-checked') === 'true') toggle.click()
    }
  })
  await page.keyboard.press('h')
  const capture = async () => {
    await page.waitForSelector('#scene[data-samples="192"]', {timeout:45000})
    return (await page.screenshot()).toString('base64')
  }
  const on = await capture()
  await page.evaluate(() => document.querySelector('#sss').click())
  await page.waitForFunction(() => +document.querySelector('#scene').dataset.samples < 192)
  const off = await capture()
  // Same pupil sequence, no sensor noise. Check rendered pixels, including
  // floor away from the car, so a global tint or a disconnected pass fails.
  const result = await page.evaluate(async frames => {
    const [a,b] = await Promise.all(frames.map(async png => {
      const image = await createImageBitmap(await (await fetch('data:image/png;base64,'+png)).blob())
      const ctx = new OffscreenCanvas(896,560).getContext('2d')
      ctx.drawImage(image,0,0)
      return ctx.getImageData(0,0,896,560).data
    }))
    let shell=0, rim=0, floor=0, peak=0
    for (let i=0; i<a.length; i+=4) {
      const d = Math.max(Math.abs(a[i]-b[i]),Math.abs(a[i+1]-b[i+1]),Math.abs(a[i+2]-b[i+2]))
      if (!d) continue
      peak = Math.max(peak,d)
      if (i >= 450*896*4) floor++
      if (b[i+2] > b[i]+45 && b[i+1] > b[i]+23) shell++
      if (b[i] > 155 && b[i+1] > 105 && b[i+2] < 65 && d >= 2) rim++
    }
    return {shell, rim, floor, peak}
  }, [on,off])
  assert.ok(result.shell > 100 && result.rim > 30 && result.floor === 0 && result.peak < 35, JSON.stringify(result))
})

test('1440p WebGPU drive: report requestAnimationFrame cadence and actual buffer size', async t => {
  const page = await open(t, 2560, 1440)
  await page.keyboard.down('w')
  await page.keyboard.down('d')
  const metrics = await page.evaluate(async () => {
    const frames = []
    for (let i=0; i<211; i++) frames.push(await new Promise(resolve => requestAnimationFrame(resolve)))
    const {width,height} = document.querySelector('#scene')
    const times = frames.slice(31).map((v,i) => v-frames[i+30]).sort((a,b) => a-b)
    return {width,height, fps:180000/(frames[210]-frames[30]), p95ms:times[170]}
  })
  t.diagnostic(JSON.stringify(metrics))
  assert.ok(metrics.width >= 1280 && metrics.width <= 2560 && metrics.height === metrics.width * 9/16)
})
