"""Bake mutual light transport from the assembled toy using Blender's BVH.
Run after models.py: blender -b --factory-startup --python tools/wheel_light.py
"""
import math
import sys
from pathlib import Path
import numpy as np
from mathutils import Vector

sys.path.insert(0, str(Path(__file__).parent))
from mesh_bvh import ASSETS, bvh, mesh

AXLES = [-10.809, 10.047]
SIDE, PIN, RADIUS = 8.112, 2.282, 3.9
ANGLES, WIDTH, RAYS = 160, 96, 384


pos, normals, colors, faces = mesh('body')
body = bvh(pos, faces)
blue = (colors[:, 2].astype(float) - colors[:, 0])[faces].mean(1) > 7000
wheel, _, _, wheel_faces = mesh('wheel')
directions = []
for i in range(RAYS):
    y = (i + .5) * 2 / RAYS - 1
    theta = 2.39996323 * i
    r = math.sqrt(1-y*y)
    directions.append(Vector((math.cos(theta)*r, y, math.sin(theta)*r)))


def body_visibility():
    # Wheel-to-body shadowing, averaged across spoke rotations. Account for
    # only the directions the body itself did not already block.
    light = np.ones(len(pos))
    for z in AXLES:
        for side in [-1, 1]:
            hub = np.array([side*SIDE, PIN, z])
            trees = []
            for angle in (0, .7, 1.4):
                c, s = math.cos(angle), math.sin(angle)
                x, y, t = wheel.T
                trees.append(bvh(np.column_stack([t, x*s+y*c, y*s-x*c]) + hub, wheel_faces))
            near = (np.abs(pos[:, 0] - hub[0]) < 4.5) & (np.linalg.norm(pos[:, 1:] - hub[1:], axis=1) < 7.2)
            for i in np.flatnonzero(near):
                n = Vector(normals[i])
                p = Vector(pos[i]) + n*.012
                blocked, total = 0., 0.
                for j, ray in enumerate(directions):
                    w = n.dot(ray)
                    if w < .001 or body.ray_cast(p, ray, 8.)[3] is not None:
                        continue
                    total += w
                    if trees[j % 3].ray_cast(p, ray, 6.)[3] is not None:
                        blocked += w
                light[i] = 1 - blocked/max(1., total)
    print('Vertices shaded by wheels:', (light < .9).sum(), flush=True)
    return light


# Rounded meridian of the scanned tyre and inset wheel face (axial mm, radial
# mm). Points are ordered by distance along its profile, not the wheel's spin.
profile = np.array([[0,3.9], [1.07,3.9], [1.23,3.87], [1.42,3.8], [1.55,3.68],
                    [1.63,3.5], [1.65,3.23], [1.64,2.95], [1.58,2.7], [1.45,2.45],
                    [1.4,2.16], [1.05,2.02], [1.05,.8], [1.25,.64], [1.25,0]])


def meridian(u):
    # Extend the axial coordinate down the sidewall after the shoulder.
    s = profile[:, 0].copy()
    s += RADIUS - profile[:, 1]
    s[8:] = 1.65 + RADIUS - profile[8:, 1]
    axial, radius = (np.interp(abs(u), s, col) for col in profile.T)
    nr = np.interp(abs(u), s, [1, 1, .95, .8, .58, .3, 0, -.1, -.25, -.24, 0, 0, 0, 0, 0])
    nx = math.copysign(math.sqrt(1-nr*nr), u)
    return math.copysign(axial, u), radius, nx, nr


def wheel_lighting():
    # Integrate the solid angle of the loft, ground, blue plastic and neutral
    # moulding separately. The direct sun stays in the live shadow map.
    atlas = np.zeros((4, WIDTH, ANGLES, 4))
    sky = [(d, .045 + max(0, d.y)**1.6) for d in directions]
    for k in range(4):
        side = (-1, 1)[k % 2]
        hub = Vector((side*SIDE, PIN, AXLES[k//2]))
        for i in range(WIDTH):
            x, radius, nx, nr = meridian(((i+.5)/WIDTH*2-1)*5.55)
            for a in range(ANGLES):
                t = (a+.5)*math.tau/ANGLES
                c, s = math.cos(t), math.sin(t)
                p = hub + Vector((side*x, radius*c, radius*s))
                n = Vector((side*nx, nr*c, nr*s))
                incoming = closed = floor = shell = trim = 0.
                for ray, power in sky:
                    cosine = n.dot(ray)
                    if cosine <= 0:
                        continue
                    w = power*cosine
                    incoming += w
                    limit = 30. if ray.y >= 0 else min(30., (p.y+RADIUS-PIN)/-ray.y)
                    _, _, face, dist = body.ray_cast(p, ray, limit)
                    if face is not None:
                        closed += w
                        if blue[face]:
                            shell += cosine
                        else:
                            trim += cosine
                    elif ray.y < 0:
                        floor += cosine
                norm = 4/RAYS
                atlas[k,i,a] = [(incoming - closed)/max(incoming, .16/norm),
                                floor*norm, shell*norm, trim*norm]
        print('Arch', k, 'mean sky visibility', atlas[k,:,:,0].mean(), flush=True)
    # Smooth the low-frequency irradiance across the angular seam only.
    return (np.roll(atlas, 1, 2) + 2*atlas + np.roll(atlas, -1, 2))*.25


def packed(values):
    return np.round(np.clip(values, 0, 1)*255).astype('uint8').tobytes()


shading = body_visibility()
atlas = wheel_lighting()
(ASSETS / 'arches.bin').write_bytes(packed(shading) + packed(atlas))
