import test from 'node:test'
import assert from 'node:assert/strict'
import { diffusionKernel, firstOrder, profiles, rim, tread } from '../src/diffusion.ts'

test('single and multiple scattering share one RGB energy budget at each quality level', () => {
  assert.equal(tread.id,0)
  for (const [index,p] of profiles.entries()) {
    assert.equal(p.id,index+1)
    const first = firstOrder(p)
    for (const taps of [8,16]) {
      const kernel = diffusionKernel(p,taps)
      assert.equal(kernel.length,taps)
      for (const [i,k] of kernel.entries()) {
        assert.ok(k.w > (i === 0 ? 0 : kernel[i-1].w))
        assert.ok(k.toArray().every(v => Number.isFinite(v) && v >= 0))
      }
      for (let channel=0; channel<3; channel++) {
        const multi = kernel.reduce((sum,k) => sum+k.getComponent(channel),0)
        assert.ok(multi > 0 && first[channel] > 0)
        assert.ok(Math.abs(multi + first[channel] - p.amount) < 1e-6)
      }
    }
  }
})

test('the saturated red channel of the rim follows the first-order-corrected Burley profile', () => {
  // Red albedo is one, so alpha=1. Integrate 2*pi*r*R(r) numerically to
  // check the shape separately from the total energy of the kernel.
  const first = 1/(2*2.554)
  assert.ok(Math.abs(firstOrder(rim)[0]-rim.amount*first) < 1e-8)
  const kernel = diffusionKernel(rim,16)
  function ring(i) {
    const begin = 10*(i/16)**2, end = 10*((i+1)/16)**2
    const step = (end-begin)/256
    let sum = 0
    for (let j=0; j<256; j++) {
      const r = begin+(j+.5)*step
      const profile = s => .25*s*(Math.exp(-r*s)+Math.exp(-r*s/3))
      sum += (profile(.906)-first*profile(5.434))*step
    }
    return sum
  }
  assert.ok(Math.abs(kernel[4].x/kernel[7].x - ring(4)/ring(7)) < 1e-5)
})

test('the blue shell spreads blue further than red; doubling the mm scale doubles every radius', () => {
  const shell = profiles[0]
  const k = diffusionKernel(shell,16)
  const twice = diffusionKernel({...shell,mfp:shell.mfp.map(v => v*2)},16)
  for (let i=0; i<k.length; i++) {
    assert.equal(twice[i].w,2*k[i].w)
    assert.deepEqual(twice[i].toArray().slice(0,3), k[i].toArray().slice(0,3))
  }
  const distance = c => k.reduce((s,v) => s+v[c]*v.w,0)/k.reduce((s,v) => s+v[c],0)
  assert.ok(distance('z') > distance('y') && distance('y') > distance('x'))
})
