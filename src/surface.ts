// All geometry and contact queries use millimetres. The plank layout is continuous
// in world coordinates, including outside the current camera frustum.
export const WIDTH = 185
export const LENGTH = 1250
export const EDGE = 36
export const OAK_SIZE = 755
export const RUG = 460
export const ROOM = 1830

export const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, n))
export const fract = (x: number) => x - Math.floor(x)
export const random = (x: number) => fract(Math.sin(x * 37.719 + .219) * 43758.5453)
export function smooth(a: number, b: number, x: number) {
  const t = clamp((x - a) / (b - a), 0, 1)
  return t * t * (3 - 2 * t)
}

export function zStart(row: number) {
  return (row % 3) * LENGTH/3 + 124 + Math.sin(row * 34.6) * 52
}

export function plank(row: number, col: number) {
  const id = row * 517 + col * 71
  return {
    x: row * WIDTH - EDGE, z: col * LENGTH + zStart(row),
    u: random(id + 1), v: random(id + 2), level: (random(id + 3) - .5) * .16,
    wear: random(id + 5), tint: random(id + 9),
  }
}

export function bevel(distance: number) {
  return -.26 * (1 - smooth(.06, .8, distance))
}

export function rugEdge(z: number) {
  return RUG + 1.25 * Math.sin(z * .04) + .46 * Math.sin(z * .097)
}

export function rugHeight(dx: number) {
  return 1.65 * smooth(-.8, 2.2, dx)
}

export class Floor {
  private boards = new Map<number, ReturnType<typeof plank>>()
  private relief: Uint8ClampedArray | undefined
  private size = 0

  setRelief(image: HTMLImageElement) {
    const canvas = document.createElement('canvas')
    this.size = canvas.width = canvas.height = image.width
    const ctx = canvas.getContext('2d')!
    ctx.drawImage(image, 0, 0)
    this.relief = ctx.getImageData(0, 0, this.size, this.size).data
  }

  private sample(u: number, v: number) {
    const pixels = this.relief
    if (!pixels) return 0
    const n = this.size
    const x = fract(u) * n - .5, y = fract(1 - v) * n - .5
    const ix = Math.floor(x), iy = Math.floor(y), a = x - ix, b = y - iy
    const x0 = (ix + n) % n, x1 = (ix + 1) % n, y0 = ((iy + n) % n) * n, y1 = ((iy + 1) % n) * n
    const top = pixels[4 * (y0 + x0)] * (1 - a) + pixels[4 * (y0 + x1)] * a
    const bottom = pixels[4 * (y1 + x0)] * (1 - a) + pixels[4 * (y1 + x1)] * a
    return (top * (1 - b) + bottom * b) / 255 - .5
  }

  at(x: number, z: number) {
    const row = Math.floor((x + EDGE) / WIDTH)
    const col = Math.floor((z - zStart(row)) / LENGTH)
    const key = row * 65536 + col
    let board = this.boards.get(key)
    if (!board) {
      board = plank(row, col)
      this.boards.set(key, board)
    }
    const dx = x - board.x, dz = z - board.z
    const edge = Math.min(dx, WIDTH - dx, dz, LENGTH - dz)
    const fiber = x - rugEdge(z)
    const rug = smooth(-1, 2, fiber)
    const grain = this.sample(board.u + dx / OAK_SIZE, board.v - dz / OAK_SIZE)
    const grooves = bevel(edge)
    const wood = board.level + grooves + grain * .072
    const weave = .037 * Math.sin(z * 7) + .02 * Math.sin(x * 12)
    const height = wood * (1 - rug) + rugHeight(fiber) + rug * weave
    // The textile covers the plank seams. Its rolling loss is high, but below
    // the force of a sustained push, even when starting from rest on a ridge.
    const woodDrag = .019 + .014 * board.wear + .016 * Math.abs(grain) - grooves * .126
    const drag = woodDrag * (1 - rug) + (.109 + .08 * weave) * rug
    const grip = (.26 + board.wear * .13) * (1 - rug) + .64 * rug
    // Loose debris rests on the plank mesh. Its normal map contributes to the
    // rolling height but does not actually displace the visible surface.
    const surface = fiber > 0 ? rugHeight(fiber) + .045 : board.level + grooves
    return { height, drag, grip, rug, surface, seam: -grooves * (1 - rug) }
  }
}
