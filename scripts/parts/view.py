"""Opens built models in Blender to look at, upright and side by side.

/Applications/Blender.app/Contents/MacOS/Blender --python scripts/parts/view.py -- public/models/parts/booster-engine.glb [more models]
"""
import math
import sys

import bpy
from mathutils import Matrix, Vector

for o in list(bpy.data.objects):
    bpy.data.objects.remove(o)
left = 0
for path in sys.argv[sys.argv.index('--') + 1:]:
    bpy.ops.import_scene.gltf(filepath=path)
    bpy.context.view_layer.update()
    tops = [o for o in bpy.context.selected_objects if o.parent is None]
    for o in tops:
        o.matrix_world = Matrix.Rotation(-math.pi / 2, 4, 'X') @ o.matrix_world  # The importer takes +Y for up; our parts have +Z.
    bpy.context.view_layer.update()
    corners = [o.matrix_world @ Vector(c) for o in bpy.context.selected_objects if o.type == 'MESH' for c in o.bound_box]
    low = Vector(min(c[i] for c in corners) for i in range(3))
    for o in tops:
        o.matrix_world = Matrix.Translation((left - low.x, 0, -low.z)) @ o.matrix_world
    left += max(c.x for c in corners) - low.x + 1


def show():
    for window in bpy.context.window_manager.windows:
        for area in window.screen.areas:
            if area.type != 'VIEW_3D':
                continue
            area.spaces.active.shading.type = 'MATERIAL'
            region = next(r for r in area.regions if r.type == 'WINDOW')
            with bpy.context.temp_override(window=window, area=area, region=region):
                bpy.ops.object.select_all(action='SELECT')
                bpy.ops.view3d.view_selected()
                bpy.ops.object.select_all(action='DESELECT')


# The window is not there yet while this runs.
bpy.app.timers.register(show, first_interval=1)
