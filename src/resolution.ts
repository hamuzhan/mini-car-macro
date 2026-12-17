// Use whole windows of presented frames. Individual shader compilations, photo
// exports and tab switches shouldn't cause a resize of every render target.
export class Resolution {
  scale = 1
  private elapsed = 0
  private frames = 0
  private slow = 0
  private fast = 0

  ratio(width: number, height: number, dpr: number) {
    const cap = Math.sqrt((2560 * 1440) / (width * height))
    return Math.min(dpr, cap) * this.scale
  }

  sample(dt: number) {
    if (dt <= 0 || dt > .15) return false
    this.elapsed += dt
    this.frames++
    if (this.elapsed < 1) return false
    const fps = this.frames / this.elapsed
    this.frames = this.elapsed = 0
    this.slow = fps < 51 ? this.slow + 1 : 0
    this.fast = fps > 57 ? this.fast + 1 : 0
    if (this.slow >= 2 && this.scale > .5) this.scale -= .125
    else if (this.fast >= 6 && this.scale < 1) this.scale += .125
    else return false
    this.slow = this.fast = 0
    return true
  }
}
