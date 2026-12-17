import * as T from 'three/webgpu'
import { Floor, random, smooth } from './surface.ts'
import { dustMaterial } from './materials.ts'

const loose = dustMaterial(true), settled = dustMaterial(false)
const up = new T.Vector3(0,1,0)
const palette = [0xbfb8aa, 0x918475, 0x9a9994, 0x65554b, 0xb8a892, 0x87807a]

// One mesh per patch. All dimensions, including the thickness of lint, are mm.
class Dust {
  private positions: number[] = []
  private colors: number[] = []
  private indices: number[] = []
  private seed: number
  constructor(seed: number) { this.seed = seed }
  rand() { return random(this.seed++) }
  tint() { return new T.Color(palette[Math.floor(this.rand()*palette.length)]).multiplyScalar(.7+this.rand()*.42) }

  private vertex(p: T.Vector3, c: T.Color, gain: number) {
    this.positions.push(p.x,p.y,p.z)
    this.colors.push(c.r*gain,c.g*gain,c.b*gain)
  }

  flake(p: T.Vector3, n: T.Vector3, size: number, c: T.Color) {
    const start = this.positions.length / 3
    const a = this.rand()*Math.PI*2
    const t = new T.Vector3(Math.cos(a),0,Math.sin(a)).projectOnPlane(n).normalize()
    const b = new T.Vector3().crossVectors(n,t).multiplyScalar(.19+this.rand()*.59)
    const h = size*(.055+this.rand()*.115)
    this.vertex(p.clone().addScaledVector(n,h),c,.9)
    for (let j=0; j<7; j++) {
      const angle = (j+this.rand()*.44)*Math.PI*2/7, radius = size*(.28+this.rand()*.43)
      const rim = t.clone().multiplyScalar(radius*Math.cos(angle)).addScaledVector(b,radius*Math.sin(angle))
      const point = p.clone().addScaledVector(rim,.45+this.rand()*.33)
      this.vertex(point.addScaledVector(n,h*(.42+this.rand()*.56)),c,.45+this.rand()*.39)
      this.vertex(p.clone().add(rim), c,.16+this.rand()*.15)
      const v = start+1+j*2, next = start+1+(j+1)%7*2
      this.indices.push(start,v,next,v,v+1,next,next,v+1,next+1)
    }
  }

  strand(p: T.Vector3, n: T.Vector3, length: number, width: number, c: T.Color, floor?: Floor) {
    const a = this.rand()*Math.PI*2, turn = (this.rand()-.5)*5.2
    const curl = this.rand()**2, phase = this.rand()*6, wave = 8+this.rand()*10
    const q = p.clone(), side = new T.Vector3(), tangent = new T.Vector3()
    const steps = Math.max(8, Math.ceil(length*5))
    for (let j=0; j<=steps; j++) {
      const t = j/steps, angle = a + t*turn + Math.sin(t*wave+phase)*(.16+curl*1.25) + (this.rand()-.5)*.24
      const bend = Math.sin(t*Math.PI)
      tangent.set(Math.cos(angle),0,Math.sin(angle)).projectOnPlane(n).normalize()
      side.crossVectors(tangent,n).multiplyScalar(width*(.04+.44*bend)*(.62+.61*this.rand()))
      if (floor) q.y = floor.at(q.x,q.z).surface
      const lift = (.028+curl*.087)*(.6+.4*Math.sin(phase+t*wave))
      const center = q.clone().addScaledVector(n,width*.24+bend*lift)
      const i = this.positions.length/3
      if (j) this.indices.push(i-2,i,i-1,i-1,i,i+1)
      this.vertex(center.clone().sub(side), c, .46)
      this.vertex(center.add(side).addScaledVector(n,width*.38), c, .93)
      q.addScaledVector(tangent,length/steps)
    }
  }

  mesh(material: T.Material) {
    const g = new T.BufferGeometry()
    g.setAttribute('position',new T.Float32BufferAttribute(this.positions,3))
    g.setAttribute('color',new T.Float32BufferAttribute(this.colors,3))
    g.setIndex(this.indices)
    g.computeVertexNormals()
    const mesh = new T.Mesh(g,material)
    mesh.castShadow = mesh.receiveShadow = true
    return mesh
  }
}

// Sample actual upward-facing triangles inside the open cabin. The mask also
// drives a matte residue on the seat seams, dashboard, rear shelf and sills.
export function cabinDust(geometry: T.BufferGeometry) {
  const dust = new Dust(7251)
  const {position, normal, uv} = geometry.attributes
  const deposit = new Float32Array(position.count)
  const index = geometry.index!
  for (let i=0; i<position.count; i++) {
    const x = Math.abs(position.getX(i)), y = position.getY(i), z = position.getZ(i)
    const cabin = (1-smooth(6.65,8.05,x)) * smooth(-10,-8.6,z) * (1-smooth(5.8,7,z))
      * smooth(1.8,2.35,y) * (1-smooth(9.8,11,y))
    const ledge = smooth(-.12,.8,normal.getY(i))
    deposit[i] = cabin * (.04 + .54*ledge) * (1-.56*uv.getY(i))
  }
  geometry.setAttribute('deposit',new T.BufferAttribute(deposit,1))
  const a = new T.Vector3(), b = new T.Vector3(), c = new T.Vector3(), n = new T.Vector3()
  for (let i=0; i<index.count; i+=3) {
    const ia = index.getX(i), ib = index.getX(i+1), ic = index.getX(i+2)
    const density = (deposit[ia]+deposit[ib]+deposit[ic])/3
    if (density < .08) continue
    a.fromBufferAttribute(position,ia)
    b.fromBufferAttribute(position,ib).sub(a)
    c.fromBufferAttribute(position,ic).sub(a)
    n.crossVectors(b,c)
    const area = n.y * .5
    if (area <= 0 || n.normalize().y < .32) continue
    const count = Math.floor(area*density*3.8 + dust.rand())
    for (let k=0; k<count; k++) {
      const u = Math.sqrt(dust.rand()), v = dust.rand()
      const p = a.clone().addScaledVector(b,u*(1-v)).addScaledVector(c,u*v)
      const colour = dust.tint()
      if (dust.rand() < .12) dust.strand(p,n,.24+dust.rand()*.92,.018+dust.rand()*.025,colour)
      else dust.flake(p,n,.056+dust.rand()**2*.23,colour)
      // Debris lodges together in creases. Keep every seed on this triangle.
      if (density > .24 && dust.rand() < .16) {
        const count = 4+Math.floor(dust.rand()*8)
        for (let j=0; j<count; j++) {
          const u = Math.sqrt(dust.rand()), v = dust.rand()
          const q = a.clone().addScaledVector(b,u*(1-v)).addScaledVector(c,u*v)
          q.lerp(p,1-Math.min(1,.29*dust.rand()/Math.max(.001,q.distanceTo(p))))
          if (j%3 === 0) dust.strand(q,n,.16+dust.rand()*.52,.023,colour)
          else dust.flake(q,n,.04+dust.rand()*.15,dust.tint())
        }
      }
    }
  }
  return dust.mesh(settled)
}

const span = 96
function floorDust(floor: Floor, row: number, col: number) {
  const dust = new Dust(319 + (row*101+col)*100003)
  const point = (x: number,z: number) => new T.Vector3(x, floor.at(x,z).surface+.003, z)
  for (let i=0; i<195; i++) {
    const p = point((row+dust.rand()-.5)*span,(col+dust.rand()-.5)*span)
    const colour = dust.tint()
    if (i < 31) dust.strand(p,up,.84+dust.rand()**2*5.6,.028+dust.rand()*.054,colour,floor)
    else dust.flake(p,up,.084+dust.rand()**2*.39,colour)
    if (i < 10) {
      const size = .4+dust.rand()*.9
      for (let j=0; j<9+size*7; j++) {
        const q = point(p.x+(dust.rand()-.5)*size,p.z+(dust.rand()-.5)*size*.63)
        if (j%3) dust.strand(q,up,(.46+dust.rand()*1.3)*size,.022+dust.rand()*.039,colour,floor)
        else dust.flake(q,up,.085+dust.rand()*.28,dust.tint())
      }
    }
  }
  return dust.mesh(loose)
}

export function litter(floor: Floor) {
  const mesh = new T.Group()
  const tiles = new Map<number,T.Mesh>()
  let last = NaN
  return {mesh, update(x: number,z: number) {
    const cx = Math.round(x/span), cz = Math.round(z/span)
    if (last === cx*101+cz) return
    last = cx*101+cz
    for (const [id,tile] of tiles) {
      if (Math.abs(Math.round(id/101)-cx) <= 1 && Math.abs(id-Math.round(id/101)*101-cz) <= 1) continue
      mesh.remove(tile)
      tile.geometry.dispose()
      tiles.delete(id)
    }
    for (let r=cx-1; r<=cx+1; r++) for (let c=cz-1; c<=cz+1; c++) {
      const id = r*101+c
      if (tiles.has(id)) continue
      const tile = floorDust(floor,r,c)
      tiles.set(id,tile)
      mesh.add(tile)
    }
  }}
}
