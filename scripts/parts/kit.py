"""Shapes, aged materials, baking and export shared by the part models. Runs inside Blender; see build.py.

Parts are built in metres from their top (z = 0) down, and exported centred on their origin with their
length along +Z, as the game expects. Every shape is laid out for texturing in metres as it is made, so
all of a part gets the same sharpness."""
import json
import math
import os

import bpy
import numpy as np
from mathutils import Matrix, Vector

TAU = 2 * math.pi
_shapes = []


# --- Shapes

def _add(verts, faces, uvs, material, at):
    me = bpy.data.meshes.new(material)
    me.from_pydata([at @ Vector(v) for v in verts], [], faces)
    me.uv_layers.new(name='UVMap').data.foreach_set('uv', [c for uv in uvs for c in uv])
    me.materials.append(MATERIALS[material]())
    ob = bpy.data.objects.new(material, me)
    bpy.context.collection.objects.link(ob)
    _shapes.append(ob)


def _grid(rows, lengths, widths, material, at, cuts, detail):
    """Joins rings of points. The outside is where the rings run clockwise, seen along their order."""
    n = len(rows[0])
    verts = [p for row in rows for p in row]
    faces, uvs = [], []
    for k in range(n):
        piece = k * cuts // n
        middle = (piece + .5) / cuts
        for i in range(len(rows) - 1):
            faces.append((i * n + k, (i + 1) * n + k, (i + 1) * n + (k + 1) % n, i * n + (k + 1) % n))
            for row, side in ((i, k), (i + 1, k), (i + 1, k + 1), (i, k + 1)):
                # Widest row for all: what runs along a tapering shape keeps its sharpness.
                uvs.append((((side / n - middle) * max(widths) + piece * max(widths) * 1.5) * detail, lengths[row] * detail))
    _add(verts, faces, uvs, material, at)


def turned(profile, material, at=Matrix(), sides=48, cuts=1, detail=1):
    """Spins (radius, z) points about Z. Listed downwards they face out, upwards they face in."""
    rows = [[(r * math.cos(TAU * k / sides), r * math.sin(TAU * k / sides), z) for k in range(sides)] for r, z in profile]
    lengths = [0]
    for a, b in zip(profile, profile[1:]):
        lengths.append(lengths[-1] + math.dist(a, b))
    _grid(rows, lengths, [TAU * max(r, .01) for r, _ in profile], material, at, cuts, detail)


def ring(radius, z, thickness, material, height=None, at=Matrix(), sides=64, cuts=1):
    """A hoop around a turned shape, with softened edges."""
    h, t, c = (height or thickness) / 2, thickness, min(height or thickness, thickness) * .25
    turned([(radius, z + h), (radius + t - c, z + h), (radius + t, z + h - c), (radius + t, z - h + c),
            (radius + t - c, z - h), (radius, z - h)], material, at, sides, cuts)


def torus(radius, thickness, material, at=Matrix(), sides=64, around=12, cuts=1):
    turned([(radius + thickness * math.cos(a), thickness * math.sin(a)) for a in
            (TAU * (.5 - i / around) for i in range(around + 1))], material, at, sides, cuts)


def along(start, end):
    """Places a shape so that its z = 0 is at `start` and it runs down towards `end`."""
    start, end = Vector(start), Vector(end)
    return Matrix.Translation(start) @ (start - end).to_track_quat('Z', 'Y').to_matrix().to_4x4()


def rod(start, end, radius, material, sides=12):
    length = math.dist(start, end)
    turned([(.001, 0), (radius, 0), (radius, -length), (.001, -length)], material, along(start, end), sides)


def pipe(points, radius, material, bend=None, sides=16, detail=1):
    """A tube through points, rounded at each corner."""
    points = [Vector(p) for p in points]
    bend = bend or radius * 2.5
    path = [points[0]]
    for before, corner, after in zip(points, points[1:], points[2:]):
        a, b = (before - corner).normalized(), (after - corner).normalized()
        half = a.angle(b) / 2
        if half > math.radians(89):
            continue
        back = min(bend / math.tan(half), (before - corner).length * .49, (after - corner).length * .49)
        steps = max(2, math.ceil((math.pi - 2 * half) / math.radians(15)))
        # A parabola is as good as an arc to the eye.
        for i in range(steps + 1):
            t = i / steps
            path.append((corner + a * back) * (1 - t) ** 2 + corner * 2 * t * (1 - t) + (corner + b * back) * t ** 2)
    path.append(points[-1])
    way = (path[1] - path[0]).normalized()
    aside = way.orthogonal().normalized()
    rows, lengths = [], [0]
    for i, p in enumerate(path):
        ahead = ((path[min(i + 1, len(path) - 1)] - p).normalized() + (p - path[max(i - 1, 0)]).normalized()).normalized()
        aside = way.rotation_difference(ahead) @ aside
        way = ahead
        other = aside.cross(way)
        rows.append([p + (aside * math.cos(TAU * k / sides) + other * math.sin(TAU * k / sides)) * radius for k in range(sides)])
        if i:
            lengths.append(lengths[-1] + (p - path[i - 1]).length)
    _grid(rows, lengths, [TAU * radius], material, Matrix(), 1, detail)


def box(size, material, at=Matrix(), chamfer=.01):
    """A box about its centre with its upright and top edges cut."""
    x, y, z = (s / 2 for s in size)
    c = chamfer
    outline = [(x, -y + c), (x, y - c), (x - c, y), (-x + c, y), (-x, y - c), (-x, -y + c), (-x + c, -y), (x - c, -y)]
    rows = [[(px * s, py * s, h) for px, py in outline] for s, h in
            ((.001, z), (1 - c / min(x, y), z), (1, z - c), (1, -z + c), (1 - c / min(x, y), -z), (.001, -z))]
    _grid(rows, [0, min(x, y), min(x, y) + c, min(x, y) + c + 2 * z, min(x, y) + 2 * c + 2 * z, 2 * min(x, y) + 2 * c + 2 * z],
          [4 * (x + y)], material, at, 1, 1)


def bolts(radius, z, count, size, material='steel', at=Matrix(), phase=0, flip=False):
    """A circle of hexagon heads. Tapered a little, so that one look from above lays them out."""
    height = size * (-.8 if flip else .8)
    for n in range(count):
        a = TAU * (n + phase) / count
        middle = Vector((radius * math.cos(a), radius * math.sin(a), z))
        corners = [(math.cos(TAU * k / 6) * size, math.sin(TAU * k / 6) * size) for k in range(6)]
        verts = [middle + Vector((x, y, 0)) for x, y in corners] + [middle + Vector((x * .8, y * .8, height)) for x, y in corners]
        faces = [(k, (k + 1) % 6, 6 + (k + 1) % 6, 6 + k) for k in range(6)] + [tuple(range(6, 12))]
        if flip:
            faces = [f[::-1] for f in faces]
        flat = corners + [(x * .5, y * .5) for x, y in corners]
        _add(verts, faces, [flat[v] for f in faces for v in f], material, at)


def flange(at, radius, material='steel', thickness=.025, width=.035, count=10, bolt=.011):
    """Two bolted plates around a pipe, across its run."""
    ring(radius * .98, 0, width + radius * .02, material, thickness, at, 32)
    bolts(radius + width * .55, thickness / 2, count, bolt, 'steel', at)
    bolts(radius + width * .55, -thickness / 2, count, bolt, 'steel', at, flip=True)


def bellows(start, end, radius, material='steel', folds=6, depth=.018):
    length = math.dist(start, end)
    turned([(radius + depth * (i % 2), -length * i / (folds * 2)) for i in range(folds * 2 + 1)], material, along(start, end), 32)


# --- Materials. Each answers with the sockets that are baked; soot, stains and grime are part of them.

class Nodes:
    """Writes shader maths as calls."""

    def __init__(self, name):
        self.material = bpy.data.materials.new(name)
        self.material.use_nodes = True
        self.tree = self.material.node_tree
        self.tree.nodes.clear()
        self.place = self.node('ShaderNodeTexCoord').outputs['Object']
        xyz = self.node('ShaderNodeSeparateXYZ', self.place)
        self.x, self.y, self.z = xyz.outputs

    def node(self, kind, *inputs, **settings):
        node = self.tree.nodes.new(kind)
        for key, value in settings.items():
            setattr(node, key, value)
        for socket, value in zip(node.inputs, inputs):
            self.set(socket, value)
        return node

    def set(self, socket, value):
        if isinstance(value, bpy.types.NodeSocket):
            self.tree.links.new(value, socket)
        elif value is not None:
            socket.default_value = (*value, 1) if isinstance(value, tuple) and len(value) == 3 and socket.type == 'RGBA' else value

    def math(self, operation, *inputs, clamp=False):
        return self.node('ShaderNodeMath', *inputs, operation=operation, use_clamp=clamp).outputs[0]

    def span(self, value, low, high, to_low=0., to_high=1.):
        return self.node('ShaderNodeMapRange', value, low, high, to_low, to_high, interpolation_type='SMOOTHSTEP').outputs[0]

    def noise(self, scale, detail=4., stretch=None):
        place = self.place
        if stretch:
            place = self.node('ShaderNodeVectorMath', place, stretch, operation='MULTIPLY').outputs[0]
        return self.node('ShaderNodeTexNoise', place, None, scale, detail).outputs[0]

    def mix(self, share, a, b):
        node = self.node('ShaderNodeMix', data_type='RGBA')
        for name, value in (('Factor_Float', share), ('A_Color', a), ('B_Color', b)):
            self.set(next(s for s in node.inputs if s.identifier == name), value)
        return next(s for s in node.outputs if s.identifier == 'Result_Color')

    def grime(self, reach=.12):
        """1 in corners, 0 in the open."""
        return self.span(self.node('ShaderNodeAmbientOcclusion', None, reach, samples=16).outputs['AO'], .9, .35)

    def done(self, color, roughness, metal, height=None):
        out = self.node('ShaderNodeOutputMaterial')
        shader = self.node('ShaderNodeBsdfPrincipled')
        if height is not None:
            bump = self.node('ShaderNodeBump')
            bump.inputs['Distance'].default_value = 1
            bump.inputs['Strength'].default_value = 1
            self.set(bump.inputs['Height'], height)
            self.tree.links.new(bump.outputs[0], shader.inputs['Normal'])
        self.tree.links.new(shader.outputs[0], out.inputs[0])
        glow = self.node('ShaderNodeEmission')
        gray = self.node('ShaderNodeCombineColor')
        for socket, value in zip(gray.inputs, (0., roughness, metal)):
            self.set(socket, value)
        self.material['ready'] = True
        BAKES[self.material.name] = (out, shader, glow, color, gray.outputs[0])
        return self.material


BAKES = {}
MATERIALS = {}


def material(make):
    """Registers a material under its function's name, made once a part uses it."""
    def once():
        return bpy.data.materials.get(make.__name__) or make(Nodes(make.__name__))
    MATERIALS[make.__name__] = once
    return make


def worn_metal(n, color, dark, roughness, grime=.8, scale=9.):
    patches = n.noise(scale)
    fine = n.noise(scale * 12, 2.)
    base = n.mix(n.span(patches, .35, .7), color, dark)
    base = n.mix(n.math('MULTIPLY', n.grime(), grime), base, (.035, .028, .022))
    rough = n.math('ADD', n.span(patches, .3, .7, roughness - .08, roughness + .1), n.span(fine, .3, .7, -.05, .05))
    return base, n.math('ADD', rough, n.math('MULTIPLY', n.grime(), .25), clamp=True)


@material
def steel(n):
    return n.done(*worn_metal(n, (.56, .55, .53), (.42, .41, .39), .36), 1.)


@material
def cast(n):
    """Sand-cast aluminium."""
    color, rough = worn_metal(n, (.50, .50, .49), (.38, .38, .37), .55)
    return n.done(color, rough, 1., n.math('MULTIPLY', n.noise(160., 2.), .0012))


@material
def hot_steel(n):
    """Steel that has run hot: straw, brown and blue."""
    heat = n.noise(3.5)
    color = n.mix(n.span(heat, .35, .5), (.46, .36, .25), (.27, .17, .12))
    color = n.mix(n.span(heat, .55, .68), color, (.17, .18, .26))
    color = n.mix(n.grime(), color, (.03, .025, .022))
    return n.done(color, n.span(n.noise(20.), .3, .7, .38, .6), 1.)


def paint(n, color, under=(.5, .5, .49), roughness=.5, chips=.66):
    """Old paint, chipped through to metal, with grime in the corners and streaks along the part."""
    chipped = n.span(n.noise(26., 6.), chips, chips + .02)
    faded = n.mix(n.span(n.noise(2.5), .3, .7), color, tuple(c * .82 for c in color))
    streaks = n.span(n.noise(7., 3., (1., 1., .12)), .52, .8, 0., .35)
    dirty = n.mix(n.math('MAXIMUM', n.math('MULTIPLY', n.grime(), .75), streaks), faded, (.06, .05, .04))
    return n.done(n.mix(chipped, dirty, under), n.span(n.noise(14.), .3, .7, roughness - .07, roughness + .12), chipped,
                  n.math('MULTIPLY', chipped, -.0006))


@material
def primer(n):
    """Zinc chromate, the yellow-green of bare structure in the sixties."""
    return paint(n, (.33, .37, .11), roughness=.62)


@material
def white(n):
    return paint(n, (.72, .71, .66), chips=.7)


@material
def black(n):
    return paint(n, (.022, .022, .024), roughness=.45)


@material
def cable(n):
    return n.done(n.mix(n.noise(30.), (.05, .045, .04), (.11, .10, .085)), .8, 0.)


# --- Baking and export

def _images(size):
    made = {}
    for name in ('color', 'normal', 'surface', 'shade'):
        made[name] = bpy.data.images.new(name, size, size, float_buffer=False)
        made[name].colorspace_settings.name = 'sRGB' if name == 'color' else 'Non-Color'
    return made


def use_gpu(scene):
    scene.render.engine = 'CYCLES'
    cycles = bpy.context.preferences.addons['cycles'].preferences
    try:
        cycles.compute_device_type = 'METAL'
        cycles.get_devices()
        for device in cycles.devices:
            device.use = True
        scene.cycles.device = 'GPU'
    except TypeError:
        pass  # Not a Mac: the processor gives the same picture, later.


def finish(name, length, radius, texture, folder):
    """Joins the shapes, bakes their materials into one set of textures, and writes the model and its size."""
    scene = bpy.context.scene
    use_gpu(scene)
    scene.world = bpy.data.worlds.new('world')
    bpy.ops.object.select_all(action='DESELECT')
    for ob in _shapes:
        ob.select_set(True)
    ob = bpy.context.view_layer.objects.active = _shapes[0]
    bpy.ops.object.join()
    ob.name = ob.data.name = name
    bpy.ops.object.shade_smooth_by_angle(angle=math.radians(32))
    bpy.ops.object.mode_set(mode='EDIT')
    bpy.ops.mesh.select_all(action='SELECT')
    bpy.ops.uv.select_all(action='SELECT')
    bpy.ops.uv.pack_islands(rotate=True, rotate_method='CARDINAL', margin_method='FRACTION', margin=3 / texture, shape_method='AABB')
    bpy.ops.object.mode_set(mode='OBJECT')

    images = _images(texture)
    targets = []
    for slot in ob.data.materials:
        node = slot.node_tree.nodes.new('ShaderNodeTexImage')
        slot.node_tree.nodes.active = node
        targets.append(node)
    for kind, bake, samples in (('color', 'EMIT', 16), ('surface', 'EMIT', 8), ('normal', 'NORMAL', 16), ('shade', 'AO', 128)):
        for node in targets:
            node.image = images[kind]
        for slot in ob.data.materials:
            out, shader, glow, color, surface = BAKES[slot.name]
            links = slot.node_tree.links
            if bake == 'EMIT':
                value = color if kind == 'color' else surface
                if isinstance(value, tuple):
                    glow.inputs[0].default_value = (*value, 1)
                else:
                    links.new(value, glow.inputs[0])
                links.new(glow.outputs[0], out.inputs[0])
            else:
                links.new(shader.outputs[0], out.inputs[0])
        scene.cycles.samples = samples
        bpy.ops.object.bake(type=bake, margin=6)
    # One picture holds shade, roughness and metal, as glTF wants it.
    pixels = {k: np.empty(texture * texture * 4, np.float32) for k in ('surface', 'shade')}
    for k, v in pixels.items():
        images[k].pixels.foreach_get(v)
    pixels['surface'][0::4] = pixels['shade'][0::4]
    images['surface'].pixels.foreach_set(pixels['surface'])
    for k in ('color', 'normal', 'surface'):
        images[k].pack()

    final = bpy.data.materials.new(name)
    final.use_nodes = True
    nodes, links = final.node_tree.nodes, final.node_tree.links
    shader = next(n for n in nodes if n.type == 'BSDF_PRINCIPLED')
    seen = {}
    for k in ('color', 'normal', 'surface'):
        seen[k] = nodes.new('ShaderNodeTexImage')
        seen[k].image = images[k]
    links.new(seen['color'].outputs[0], shader.inputs['Base Color'])
    bump = nodes.new('ShaderNodeNormalMap')
    links.new(seen['normal'].outputs[0], bump.inputs['Color'])
    links.new(bump.outputs[0], shader.inputs['Normal'])
    split = nodes.new('ShaderNodeSeparateColor')
    links.new(seen['surface'].outputs[0], split.inputs[0])
    links.new(split.outputs[1], shader.inputs['Roughness'])
    links.new(split.outputs[2], shader.inputs['Metallic'])
    # The exporter looks for a group of this name to find the shade.
    group = bpy.data.node_groups.new('glTF Material Output', 'ShaderNodeTree')
    group.interface.new_socket('Occlusion', in_out='INPUT', socket_type='NodeSocketFloat')
    extra = nodes.new('ShaderNodeGroup')
    extra.node_tree = group
    links.new(split.outputs[0], extra.inputs[0])
    ob.data.materials.clear()
    ob.data.materials.append(final)
    ob.data.polygons.foreach_set('material_index', [0] * len(ob.data.polygons))

    low, high = (f(v.co.z for v in ob.data.vertices) for f in (min, max))
    wide = max(math.hypot(v.co.x, v.co.y) for v in ob.data.vertices)
    assert abs(high) < .002 and abs(low + length) < .002 and wide < radius + .002, (high, low, wide)
    ob.data.transform(Matrix.Translation((0, 0, length / 2)))
    os.makedirs(folder, exist_ok=True)
    path = os.path.join(folder, f'{name}.glb')
    bpy.ops.export_scene.gltf(filepath=path, export_format='GLB', export_yup=False, export_image_format='WEBP', export_image_quality=88)
    with open(os.path.join(folder, f'{name}.params.json'), 'w') as f:
        f.write(json.dumps({'radius': radius, 'length': length}, indent=2) + '\n')
    print('BUILT', name, sum(len(p.vertices) - 2 for p in ob.data.polygons), 'triangles,', round(os.path.getsize(path) / 1e6, 2), 'MB')
