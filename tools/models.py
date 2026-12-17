"""Rebuild the two compact meshes from the unmodified GLBs with Blender 5.x.
Run from project root: blender -b --factory-startup --python tools/models.py
"""
from pathlib import Path
from math import cos, sin, sqrt
import bpy
import numpy as np
from mathutils import Vector
from mathutils.bvhtree import BVHTree


OUT = Path('public/assets').resolve()
OUT.mkdir(parents=True, exist_ok=True)


def read(seq, key, width, dtype=np.float32):
    a = np.empty(len(seq) * width, dtype=dtype)
    seq.foreach_get(key, a)
    return a.reshape(-1, width)


def sample(im, uv):
    pixels = np.empty(im.size[0] * im.size[1] * 4, dtype=np.float32)
    im.pixels.foreach_get(pixels)
    ix, iy = np.minimum((uv * im.size).astype(np.int32), np.array(im.size)-1).T
    return pixels.reshape(im.size[1], im.size[0], 4)[iy, ix, :3]


def occlusion(mesh):
    # Deterministic hemispherical visibility at the scale of the moulded parts.
    tree = BVHTree.FromPolygons([v.co for v in mesh.vertices],
                               [f.vertices[:] for f in mesh.polygons], all_triangles=True)
    rays = []
    for i in range(80):
        z = (i + .5) / 40 - 1
        r, t = sqrt(1 - z * z), 2.39996323 * i
        rays.append(Vector((cos(t)*r, sin(t)*r, z)))
    result = []
    for v in mesh.vertices:
        normal = v.normal
        p = v.co + normal * .008
        blocked = 0.
        for ray in rays:
            weight = ray.dot(normal)
            if weight > .02:
                dist = tree.ray_cast(p, ray, 8.)[3]
                if dist is not None:
                    blocked += weight * (1 - dist / 8.)
        result.append(max(.09, 1 - blocked/20.))
    return np.array(result)


def bake(file, name, triangles):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=str(Path(file).resolve()), merge_vertices=True)
    o = bpy.context.object
    m = o.data
    wheel = name == 'wheel'
    # Convert from independently normalised models to millimetres. Blender +Z = Three +Y.
    xyz = read(m.vertices, 'co', 3)
    xyz -= (xyz.min(0)+xyz.max(0)) * .5
    xyz *= 7.8/np.ptp(xyz[:, 2]) if wheel else 40/np.ptp(xyz[:, 1])
    if wheel:
        # The original bore is 0.70 mm; make room for the 1.16 mm axle stubs.
        r = np.hypot(xyz[:, 0], xyz[:, 2])
        extra = np.clip((.84 - r) / (.84 - .35), 0, 1) * .276
        xyz[:, [0, 2]] *= (1 + extra / r)[:, None]
    else:
        xyz[:, 2] -= xyz[:, 2].min()
    m.vertices.foreach_set('co', xyz.flatten())
    # Transfer the fragmented 4K atlases to the dense original vertices before reduction.
    indices = read(m.loops, 'vertex_index', 1, np.int32).flatten()
    pick = np.zeros(len(xyz), dtype=np.int32)
    pick[indices] = np.arange(len(indices))
    uv = read(m.uv_layers.active.data, 'uv', 2)[pick]
    nodes = o.active_material.node_tree.nodes
    base = sample(nodes['Image Texture'].image, uv)
    rough = sample(nodes['Image Texture.001'].image, uv)[:, 1]
    m.materials.clear()
    m.uv_layers.remove(m.uv_layers.active)
    if m.has_custom_normals:
        bpy.ops.mesh.customdata_custom_splitnormals_clear()
    m.attributes.new('paint', 'FLOAT_VECTOR', 'POINT').data.foreach_set('vector', base.flatten())
    m.attributes.new('rough', 'FLOAT', 'POINT').data.foreach_set('value', rough.copy())
    weld = o.modifiers.new('Close atlas seams', 'WELD')
    weld.merge_threshold = .00025
    bpy.ops.object.modifier_apply(modifier=weld.name)
    smooth = o.modifiers.new('Mould smoothing', 'SMOOTH')
    smooth.factor = .56
    smooth.iterations = 4
    bpy.ops.object.modifier_apply(modifier=smooth.name)
    reduce = o.modifiers.new('Reduce', 'DECIMATE')
    reduce.ratio = triangles / len(o.data.polygons)
    reduce.use_collapse_triangulate = True
    bpy.ops.object.modifier_apply(modifier=reduce.name)
    bpy.ops.object.shade_smooth()
    m = o.data
    print(name, len(m.vertices), len(m.polygons), o.dimensions[:], flush=True)
    paint = read(m.attributes['paint'].data, 'vector', 3)
    rough = read(m.attributes['rough'].data, 'value', 1).flatten()
    m.attributes.remove(m.attributes['paint'])
    m.attributes.remove(m.attributes['rough'])
    # Colour carries the scan albedo; UV carries (roughness, baked cavity visibility).
    # Blender's glTF importer tags the shared base colour image as data in
    # this scan. Store true linear colours in the exported glTF attribute.
    if np.percentile(paint[:, 1], 90) > .60:
        paint = np.where(paint < .04045, paint / 12.92, ((paint + .055) / 1.055)**2.4)
    rgba = np.column_stack([paint, np.ones(len(paint))]).astype(np.float32)
    colors = m.color_attributes.new(name='Albedo', type='BYTE_COLOR', domain='POINT')
    colors.data.foreach_set('color', rgba.flatten())
    masks = np.column_stack([rough, 1 - occlusion(m)]).astype(np.float32)
    indices = read(m.loops, 'vertex_index', 1, np.int32).flatten()
    m.uv_layers.new(name='Surface').data.foreach_set('uv', masks[indices].flatten())
    o.name = name
    bpy.ops.export_scene.gltf(filepath=str(OUT / f'{name}.glb'), export_materials='NONE',
                              export_vertex_color='ACTIVE', export_texcoords=True,
                              export_normals=True, export_animations=False)


bake('20261218013722_d90981da.glb', 'body', 123000)
bake('20261218014849_d6db1b1a.glb', 'wheel', 26000)
