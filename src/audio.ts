import { Toy } from './physics.ts'
import { clamp } from './surface.ts'

// A free-rolling toy has tread and axle noise, no engine. The audio context is
// only created on an explicit sound request, and is silent while stationary.
export class RollingSound {
  private ctx: AudioContext
  private gain: GainNode
  private band: BiquadFilterNode
  private noise: AudioBufferSourceNode
  private lastImpact = 0

  constructor() {
    const ctx = this.ctx = new AudioContext()
    const samples = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate)
    const data = samples.getChannelData(0)
    for (let i=0; i<data.length; i++) data[i] = Math.random()*2-1
    this.noise = ctx.createBufferSource()
    this.noise.buffer = samples
    this.noise.loop = true
    this.band = ctx.createBiquadFilter()
    this.band.type = 'bandpass'
    this.band.Q.value = .74
    this.gain = ctx.createGain()
    this.gain.gain.value = 0
    this.noise.connect(this.band).connect(this.gain).connect(ctx.destination)
    this.noise.start()
  }

  resume() { return this.ctx.resume() }
  suspend() { return this.ctx.suspend() }

  update(toy: Toy) {
    const ctx = this.ctx, t = ctx.currentTime
    const rate = clamp(Math.abs(toy.speed) / 440, 0, 1)
    const rug = toy.wheels.reduce((s, w) => s + w.rug, 0) / 4
    const bearing = .9 + .1*Math.sin(toy.wheels[2].angle)
    this.noise.playbackRate.setTargetAtTime(.26 + rate*.7, t, .036)
    this.band.frequency.setTargetAtTime((420 + rate*1380) * (1-.57*rug), t, .03)
    this.gain.gain.setTargetAtTime(rate*(.091-.054*rug)*bearing, t, .018)
    if (toy.rattle > .022 && t-this.lastImpact > .036 && rate > .03) {
      const oscillator = ctx.createOscillator(), volume = ctx.createGain()
      oscillator.type = 'triangle'
      oscillator.frequency.setValueAtTime(1020+110*bearing,t)
      oscillator.frequency.exponentialRampToValueAtTime(210,t+.016)
      volume.gain.setValueAtTime(Math.min(.075, toy.rattle*1.55)*rate, t)
      volume.gain.exponentialRampToValueAtTime(.0001,t+.042)
      oscillator.connect(volume).connect(ctx.destination)
      oscillator.start(t)
      oscillator.stop(t+.05)
      this.lastImpact = t
    }
  }
}
