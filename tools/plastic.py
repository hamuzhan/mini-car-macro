"""Cache short internal chords and visibility at the far side of the moulding.
Run after models.py: blender -b --factory-startup --python tools/plastic.py
"""
import math
import struct
import sys
from pathlib import Path
import numpy as np
from mathutils import Vector

sys.path.insert(0, str(Path(__file__).parent))
from mesh_bvh import ASSETS, bvh, mesh

# 10 micrometres per code. Past 2.55 mm even the longest mean free path
# in this toy contributes less than 0.02% first-order transmitted energy.
LIMIT = 2.55
EPS = .004
SKY = []
for i in range(64):
    y = (i+.5)/32 - 1
    r, a = math.sqrt(1-y*y), i*2.39996323
    SKY.append(Vector((r*math.cos(a), y, r*math.sin(a))))


def bake(name):
    positions, normals, colors, faces = mesh(name)
    tree = bvh(positions, faces)
    # Match the half-way points of the pigment ramps in materials.ts.
    if name == 'body':
        region = colors[:, 2].astype(float) - colors[:, 0] > .15*65535
    else:
        region = np.linalg.norm(positions[:, :2], axis=1) < 2.395
    face_region = np.sum(region[faces], axis=1) >= 2
    path = np.zeros((len(positions), 4))
    back = np.zeros_like(path)
    path[:, :3] = back[:, :3] = -normals
    path[:, 3] = LIMIT

    for i in range(len(positions)):
        if name == 'wheel' and not region[i]:
            continue
        p, n = Vector(positions[i]), Vector(normals[i]).normalized()
        u = n.orthogonal().normalized()
        v = n.cross(u)
        # Prefer the inward normal. Around a curved lip a cone of rays finds
        # the local wall even when that normal points along the entire part.
        hits = []
        for j in range(13):
            r, a = math.sqrt(j/12)*.63, j*2.39996323
            d = u*(r*math.cos(a)) + v*(r*math.sin(a)) - n*math.sqrt(1-r*r)
            q, other, face, length = tree.ray_cast(p+d*EPS, d, LIMIT-EPS)
            if face is None or face_region[face] != region[i]:
                continue
            if other.dot(d) < .15 or length < .018:
                continue
            hits.append((length+EPS, d, q, other))
        # Conservative default on missing faces, the axle bore and bad seams.
        if len(hits) < 3:
            continue
        hits.sort(key=lambda hit: hit[0])
        length, d, q, other = hits[0] if hits[0][0] > .88*hits[2][0] else hits[2]
        if length >= LIMIT:
            continue
        path[i, :3], path[i, 3] = d, length
        back[i, :3] = other
        origin = q + other*EPS
        # The direct light is tested against the moving shadow map at runtime.
        # Only self-visibility of the diffuse environment is baked here.
        visibility = sum(other.dot(ray) for ray in SKY if other.dot(ray) > 0
                         and tree.ray_cast(origin, ray, 20.)[0] is None)
        back[i, 3] = min(1, visibility * 4/len(SKY))

    print(name, 'sub-mm chords:', (path[:, 3] < 1).sum(), 'of', len(path), flush=True)
    path[:, 3] /= LIMIT
    for field in (path, back):
        field[:, :3] = field[:, :3]*.5 + .5
    return len(path), np.rint(np.vstack([path, back]).clip(0, 1)*255).astype('uint8').tobytes()


body_count, shell = bake('body')
wheel_count, rim = bake('wheel')
(ASSETS / 'plastic.bin').write_bytes(struct.pack('<II', body_count, wheel_count) + shell + rim)
