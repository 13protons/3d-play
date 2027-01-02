"""Pictures of a built model, from the file the game loads.

/Applications/Blender.app/Contents/MacOS/Blender --background --factory-startup --python-exit-code 1 \\
  --python scripts/parts/render.py -- public/models/parts/booster-engine.glb out.png [x,y,z of the view] [zoom] [x,y,z looked at]
"""
import math
import os
import sys

import bpy
from mathutils import Vector

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.dont_write_bytecode = True
import kit  # noqa: E402

model, picture, *rest = sys.argv[sys.argv.index('--') + 1:]
numbers = lambda text: Vector([float(v) for v in text.split(',')])
view = numbers(rest[0]) if rest else Vector((1, -1.5, -.2))
zoom = float(rest[1]) if len(rest) > 1 else 1
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=model)
scene = bpy.context.scene
meshes = [o for o in scene.objects if o.type == 'MESH']
for o in meshes:
    o.rotation_mode = 'XYZ'
    o.rotation_euler = (-math.pi / 2, 0, 0)  # The importer takes +Y for up; our parts have +Z.
bpy.context.view_layer.update()
size = max((o.matrix_world @ Vector(c)).length for o in meshes for c in o.bound_box)
target = numbers(rest[2]) if len(rest) > 2 else Vector()


def put(name, data, place, at):
    o = bpy.data.objects.new(name, data)
    scene.collection.objects.link(o)
    o.location = place
    o.rotation_euler = (at - o.location).to_track_quat('-Z', 'Y').to_euler()
    return o


camera = bpy.data.cameras.new('camera')
camera.lens = 50 * zoom
scene.camera = put('camera', camera, target + view.normalized() * size * 3.3, target)
aside = view.cross(Vector((0, 0, 1))).normalized()
for strength, color, place in ((5, (1, .95, .88), view.normalized() + aside * 1.1 + Vector((0, 0, .7))),
                               (.7, (.6, .75, 1), -view.normalized() * .4 - aside + Vector((0, 0, -.3)))):
    sun = bpy.data.lights.new('sun', 'SUN')
    sun.energy, sun.color, sun.angle = strength, color, .009
    put('sun', sun, place * 20, Vector())
# Metal needs something to reflect, like the game's sky; the camera sees near black.
scene.world = bpy.data.worlds.new('world')
scene.world.use_nodes = True
nodes, links = scene.world.node_tree.nodes, scene.world.node_tree.links
nodes.clear()
up = nodes.new('ShaderNodeSeparateXYZ')
links.new(nodes.new('ShaderNodeTexCoord').outputs['Generated'], up.inputs[0])
ramp = nodes.new('ShaderNodeMapRange')
links.new(up.outputs[2], ramp.inputs[0])
ramp.inputs[1].default_value, ramp.inputs[2].default_value = -.4, .4
sky = nodes.new('ShaderNodeMix')
sky.data_type = 'RGBA'
links.new(ramp.outputs[0], sky.inputs[0])
sky.inputs[6].default_value, sky.inputs[7].default_value = (.09, .11, .10, 1), (.42, .50, .60, 1)
bright, dark = nodes.new('ShaderNodeBackground'), nodes.new('ShaderNodeBackground')
links.new(sky.outputs[2], bright.inputs[0])
dark.inputs[0].default_value = (.012, .014, .02, 1)
mix, out = nodes.new('ShaderNodeMixShader'), nodes.new('ShaderNodeOutputWorld')
links.new(nodes.new('ShaderNodeLightPath').outputs['Is Camera Ray'], mix.inputs[0])
links.new(bright.outputs[0], mix.inputs[1])
links.new(dark.outputs[0], mix.inputs[2])
links.new(mix.outputs[0], out.inputs[0])
kit.use_gpu(scene)
scene.cycles.samples, scene.cycles.use_denoising = 64, True
scene.render.resolution_x, scene.render.resolution_y = 1200, 1200
scene.render.filepath = os.path.abspath(picture)
bpy.ops.render.render(write_still=True)
