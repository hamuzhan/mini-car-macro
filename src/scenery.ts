import * as T from 'three/webgpu'
import { bevel, LENGTH, OAK_SIZE, plank, random, ROOM, rugEdge, rugHeight, WIDTH } from './surface.ts'
import { positionLocal, positionWorld, smoothstep, texture, vec2, vec3 } from 'three/tsl'

function geometry(positions: number[], indices: number[]) {
  const geo = new T.BufferGeometry()
  geo.setAttribute('position', new T.Float32BufferAttribute(positions, 3))
  geo.setIndex(indices)
  geo.computeVertexNormals()
  return geo
}

function quad(indices: number[], i: number, stride: number) {
  indices.push(i, i+stride, i+1, i+1, i+stride, i+stride+1)
}

export function parquet(mat: T.Material) {
  const points: number[] = [], indices: number[] = [], uvs: number[] = [], boards: number[] = []
  const rim = [.065, .16, .39, .66, .8, 1.15]
  const xs = [...rim, ...rim.map(v => WIDTH - v).reverse()]
  const zs = [...rim, ...rim.map(v => LENGTH - v).reverse()]
  const rows = Math.ceil(ROOM / WIDTH) + 1, cols = Math.ceil(ROOM / LENGTH) + 1
  for (let row = -rows; row <= rows; row++) {
    for (let col = -cols; col <= cols; col++) {
      const b = plank(row, col)
      for (let j = 0; j < zs.length; j++) {
        for (let i = 0; i < xs.length; i++) {
          const x = xs[i], z = zs[j], dist = Math.min(x, WIDTH-x, z, LENGTH-z)
          const h = bevel(dist)
          if (j+1 < zs.length && i+1 < xs.length) quad(indices, points.length/3, xs.length)
          points.push(b.x+x, b.level+h, b.z+z)
          uvs.push(b.u + x/OAK_SIZE, b.v - z/OAK_SIZE)
          boards.push(b.wear, b.tint, 1 + h * 2.25)
        }
      }
    }
  }
  const geo = geometry(points, indices)
  geo.setAttribute('uv', new T.Float32BufferAttribute(uvs, 2))
  geo.setAttribute('board', new T.Float32BufferAttribute(boards, 3))
  const mesh = new T.Mesh(geo, mat)
  mesh.receiveShadow = true
  const gaps = new T.Mesh(new T.PlaneGeometry(4100, 4700), new T.MeshBasicMaterial({color: 0x372519}))
  gaps.rotation.x = -Math.PI/2
  gaps.position.y = -.42
  mesh.add(gaps)
  return mesh
}

export function rug(mat: T.Material) {
  const points: number[] = [], indices: number[] = []
  const shape = [-1, -.65, -.2, .18, .78, 1.2, 1.7, 2.3, 3.5, 1540]
  for (let k = 0; k <= 2300; k++) {
    const z = 2 * k - 2300
    for (let i = 0; i < shape.length; i++) {
      if (i+1 < shape.length && k < 2300) quad(indices, points.length/3, shape.length)
      const dx = shape[i]
      points.push(rugEdge(z)+dx, rugHeight(dx) + random(k+41*i)*.085 - (i < 2 ? .18 : 0), z)
    }
  }
  const mesh = new T.Mesh(geometry(points, indices), mat)
  mesh.receiveShadow = true
  return mesh
}

export function baseboards(oak: T.Texture) {
  const edges = new T.Group()
  const trim = new T.MeshStandardNodeMaterial({roughness:.46})
  const grain = texture(oak, vec2(positionWorld.y, positionLocal.x).div(310))
  const occlusion = smoothstep(0, 7, positionWorld.y).mul(.8).add(.2)
  trim.colorNode = grain.rgb.mul(vec3(.75, .55, .39)).mul(occlusion)
  const wall = new T.MeshStandardMaterial({color: 0xc3b8a6, roughness: .94})
  for (let i = 0; i < 4; i++) {
    const group = new T.Group()
    group.rotation.y = i * Math.PI/2
    for (const [h, y, d, mat] of [[20,9,8,trim],[1,19.5,6,trim],[2,21,8,trim],[3,23.5,6,trim],[43,46,4,wall],[4,69,7,wall]] as const) {
      const box = new T.Mesh(new T.BoxGeometry(ROOM*2+16, h, d), mat)
      box.position.set(0, y, ROOM+4)
      box.receiveShadow = true
      group.add(box)
    }
    edges.add(group)
  }
  return edges
}
