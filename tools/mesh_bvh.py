"""Read the tightly packed, Y-up GLBs written by models.py in vertex order."""
import json
import struct
from pathlib import Path
import numpy as np
from mathutils.bvhtree import BVHTree

ASSETS = Path('public/assets')


def mesh(name):
    data = (ASSETS / f'{name}.glb').read_bytes()
    end = 20 + struct.unpack_from('<I', data, 12)[0]
    gltf = json.loads(data[20:end])
    prim = gltf['meshes'][0]['primitives'][0]

    def array(i, width):
        a = gltf['accessors'][i]
        view = gltf['bufferViews'][a['bufferView']]
        dtype = {5126: '<f4', 5123: '<u2', 5125: '<u4'}[a['componentType']]
        offset = end + 8 + view.get('byteOffset', 0) + a.get('byteOffset', 0)
        return np.frombuffer(data, dtype, a['count']*width, offset).reshape(-1, width)

    attrs = prim['attributes']
    return (array(attrs['POSITION'], 3), array(attrs['NORMAL'], 3),
            array(attrs['COLOR_0'], 4), array(prim['indices'], 1).reshape(-1, 3))


def bvh(points, indices):
    return BVHTree.FromPolygons(points.tolist(), indices.tolist(), all_triangles=True)
