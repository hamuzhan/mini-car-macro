import { Color, Vector4 } from 'three/webgpu'

// Pigmented mouldings. These are estimated optical lengths in scene mm, not
// measured coefficients of the toy. IDs 1..3 map to rows in the radial table.
export const shell = { id:1, color:0x168dde, ior:1.52, roughness:.25, mfp:[.05,.092,.12], amount:.12 }
export const trim  = { id:2, color:0x939aa1, ior:1.52, roughness:.34, mfp:[.16,.17,.18], amount:.16 }
export const rim   = { id:3, color:0xffbb12, ior:1.52, roughness:.30, mfp:[.22,.175,.065], amount:.21 }
export const tread = { id:0, color:0x17181b, ior:1.53, roughness:.48 }
export const profiles = [shell,trim,rim]
export type Profile = typeof shell

// Zhang & d'Eon, SIGGRAPH 2025, slides 71–77. Invert their semi-infinite
// slab fit A(alpha) and separate its first Taylor term at alpha=0. This fit
// assumes IOR 1.4; we use its relative split, leaving surface Fresnel to GGX.
function split(A: number) {
  const alpha = 1 - ((1-A)/(1+1.554*A))**2
  const single = A > 0 ? alpha/(2*2.554*A) : 1
  return {single, s:1.85 - A + 7*Math.abs(A-.8)**3}
}

export function firstOrder(profile: Profile) {
  return new Color(profile.color).toArray().map(A => split(A).single * profile.amount)
}

// Integral of 2*pi*r*R(r) from zero to r, divided by surface albedo.
// Integrating rings instead of evaluating R at the centre avoids its 1/r pole.
function mass(x: number) {
  return 1 - .25*Math.exp(-x) - .75*Math.exp(-x/3)
}

export function diffusionKernel(profile: Profile, taps: number) {
  const radius = (i: number) => Math.max(...profile.mfp)*10*(i/taps)**2
  const rings = Array.from({length:taps}, (_,i) => new Vector4(0,0,0,radius(i+.5)))
  new Color(profile.color).toArray().forEach((A,c) => {
    const {s,single} = split(A)
    const residual = (r: number) => {
      const x = r/profile.mfp[c]
      return mass(s*x) - single*mass(5.434*x)
    }
    let total = 0
    rings.forEach((ring,i) => {
      // The fitted first-order curve can overshoot in the innermost ring.
      const w = Math.max(0, residual(radius(i+1)) - residual(radius(i)))
      ring.setComponent(c,w)
      total += w
    })
    const gain = profile.amount*(1-single)/Math.max(1e-8,total)
    for (const ring of rings) ring.setComponent(c, ring.getComponent(c)*gain)
  })
  return rings
}
