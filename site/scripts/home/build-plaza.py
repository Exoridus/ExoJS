"""Builds the letters of the wordmark as a small place and bakes its soft light.

blender -b --factory-startup --python-exit-code 1 -P site/scripts/home/build-plaza.py -- <letterforms.json> <outlines.json> <out dir> [samples]

The outlines come from `pnpm brand:build --outlines <file>`.
Writes plaza.glb (letters, lamps) and four light maps: the open sky by day and the lamps by
night, once for the letters and once for the ground. The sun stays a real-time light.
"""
import bpy, bmesh, json, math, os, sys
import numpy as np
from mathutils import Vector

source, outline_file, out, *rest = sys.argv[sys.argv.index('--') + 1:]
samples = int(rest[0]) if rest else 1024
forms = json.load(open(source))
outlines = json.load(open(outline_file))
U, DEPTH = forms['metresPerUnit'], forms['depth'] / 2
SHIFT = forms['width'] / 2
GROUND = (48.0, 32.0, 4.0)  # width, depth and forward offset in metres of the baked ground
os.makedirs(out, exist_ok=True)

for data in list(bpy.data.objects):
    bpy.data.objects.remove(data)
scene = bpy.context.scene
scene.render.engine = 'CYCLES'
prefs = bpy.context.preferences.addons['cycles'].preferences
for backend in ('OPTIX', 'METAL', 'HIP', 'ONEAPI', 'NONE'):
    try:
        prefs.compute_device_type = backend
        prefs.get_devices()
    except TypeError:
        continue
    if backend == 'NONE' or any(d.type == backend for d in prefs.devices):
        break
prefs.get_devices()
for device in prefs.devices:
    device.use = device.type != 'CPU'
scene.cycles.device = 'CPU' if prefs.compute_device_type == 'NONE' else 'GPU'
scene.cycles.samples = samples
scene.cycles.diffuse_bounces = 6
scene.view_settings.view_transform = 'Standard'


def linear(hex_colour):
    c = [int(hex_colour[i:i + 2], 16) / 255 for i in (1, 3, 5)]
    return [v / 12.92 if v <= 0.04045 else ((v + 0.055) / 1.055) ** 2.4 for v in c] + [1]


def material(name, colour, emission=0.0):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    bsdf = m.node_tree.nodes['Principled BSDF']
    bsdf.inputs['Base Color'].default_value = linear(colour)
    bsdf.inputs['Roughness'].default_value = 0.9
    bsdf.inputs['Specular IOR Level'].default_value = 0.0
    bsdf.inputs['Emission Color'].default_value = (1.0, 0.72, 0.38, 1)
    bsdf.inputs['Emission Strength'].default_value = emission
    return m


yellow, floor, lamp = material('letter', '#ffc21c'), material('ground', '#e4dfe9'), material('lamp', '#ffffff')


def place(x, y, z):
    """Unit coordinates with y up and z towards the viewer, to Blender metres."""
    return Vector(((x - SHIFT) * U, -z * U, y * U))


def add(name, mesh, mat):
    o = bpy.data.objects.new(name, mesh)
    scene.collection.objects.link(o)
    mesh.materials.append(mat)
    return o


def ring_centre(points):
    return (sum(p[0] for p in points) / len(points) - SHIFT) * U, sum(p[1] for p in points) / len(points) * U


def ring_radius(points):
    xs = [p[0] for p in points]
    return (max(xs) - min(xs)) / 2 * U


def prism(name, outlines, z0, z1, mat, bevel=0.045):
    """Extrudes closed outlines. The first is the shape, further ones are holes."""
    curve = bpy.data.curves.new(name, 'CURVE')
    curve.dimensions = '2D'
    curve.fill_mode = 'BOTH'
    curve.extrude = (z1 - z0) / 2 * U
    for points in outlines:
        s = curve.splines.new('POLY')
        s.points.add(len(points) - 1)
        for p, (x, y) in zip(s.points, points):
            p.co = ((x - SHIFT) * U, y * U, 0, 1)
        s.use_cyclic_u = True
    o = bpy.data.objects.new(name, curve)
    scene.collection.objects.link(o)
    o.rotation_euler.x = math.pi / 2
    o.location.y = -(z0 + z1) / 2 * U
    bpy.context.view_layer.update()
    mesh = bpy.data.meshes.new_from_object(o.evaluated_get(bpy.context.evaluated_depsgraph_get()))
    mesh.transform(o.matrix_world)
    bpy.data.objects.remove(o)
    b = bmesh.new()
    b.from_mesh(mesh)
    bmesh.ops.remove_doubles(b, verts=b.verts, dist=1e-4)
    bmesh.ops.recalc_face_normals(b, faces=b.faces)
    bmesh.ops.dissolve_limit(b, angle_limit=0.01, verts=b.verts, edges=b.edges)
    edges = [e for e in b.edges if len(e.link_faces) == 2 and e.calc_face_angle(0) > 0.6]
    if len(outlines) > 1:
        # A rounded inner edge would split the light map into slivers next to the brightest lamp.
        centre, limit = ring_centre(outlines[0]), ring_radius(outlines[1]) * 1.1
        for e in edges:
            e.smooth = False
        edges = [e for e in edges if min(math.hypot(v.co.x - centre[0], v.co.z - centre[1]) for v in e.verts) > limit]
    if bevel:
        bmesh.ops.bevel(b, geom=edges, offset=bevel, segments=3, profile=0.55, affect='EDGES', clamp_overlap=True)
    for f in b.faces:
        f.smooth = True
    b.to_mesh(mesh)
    b.free()
    mesh.materials.clear()
    o = add(name, mesh, mat)
    mod = o.modifiers.new('normals', 'WEIGHTED_NORMAL')
    mod.keep_sharp = True
    mod.weight = 100
    return o


def strip(name, x0, x1, y, z0=-0.62, z1=0.62, height=0.035):
    return prism(name, [[(x0, y - height), (x1, y - height), (x1, y), (x0, y)]], z0, z1, lamp, 0)


def arc(name, cx, cy, start, end, radius, z=0.55, thick=0.035):
    """A lamp that follows the inside of a turned stroke. Angles in degrees."""
    count = max(4, int(abs(end - start) / 7.5))
    at = lambda r, i: (cx + r * math.cos(math.radians(start + (end - start) * i / count)), cy + r * math.sin(math.radians(start + (end - start) * i / count)))
    outer = [at(radius - 0.004, i) for i in range(count + 1)]
    inner = [at(radius - thick, i) for i in range(count, -1, -1)]
    return prism(name, [outer + inner], -z, z, lamp, 0)


letters, lamps = [], []
for letter in forms['letters']:
    n, x = letter['id'], letter['x']
    for i, part in enumerate(outlines[n]):
        name = f"letter_{n}_{'back' if part['z'][1] == 0 else 'front'}" if len(outlines[n]) > 1 else 'letter_' + n
        letters.append(prism(name, [[tuple(p) for p in ring] for ring in part['rings']], *part['z'], yellow))
    if 'ring' in letter:
        r = letter['ring']
        circle = lambda q, count=96: [(x + r['cx'] + q * math.cos(i / count * math.tau), r['cy'] + q * math.sin(i / count * math.tau)) for i in range(count)]
        lamps.append(prism('lamp_' + n, [circle(r['inner'] - 0.004), circle(r['inner'] - 0.03)], -0.06, 0.06, lamp, 0))
at = {l['id']: l['x'] for l in forms['letters']}
lamps += [
    strip('lamp_E_1', at['E'] + 1.12, at['E'] + 1.78, 2.0, -0.55, 0.55), strip('lamp_E_2', at['E'] + 1.12, at['E'] + 2.45, 4.0, -0.55, 0.55),
    strip('lamp_x_1', at['x'] + 1.5, at['x'] + 2.7, 0.03, -0.16, 0.16),
    arc('lamp_J_1', at['J'] + 1.5, 1.5, 190, 350, 0.5),
    arc('lamp_S_1', at['S'] + 2.45, 1.5, -80, 80, 0.5), strip('lamp_S_2', at['S'] + 2.05, at['S'] + 2.4, 2.0, -0.55, 0.55),
    arc('lamp_S_3', at['S'] + 2.05, 3.5, 100, 260, 0.5), strip('lamp_S_4', at['S'] + 2.1, at['S'] + 3.0, 4.0, -0.55, 0.55),
]

for group, name in ((letters, 'letters'), (lamps, 'lamps')):
    for o in group:
        bpy.context.view_layer.objects.active = o
        for m in list(o.modifiers):
            bpy.ops.object.modifier_apply(modifier=m.name)

bpy.ops.object.select_all(action='DESELECT')
for o in letters:
    o.select_set(True)
bpy.context.view_layer.objects.active = letters[0]
for o in letters:
    if not o.data.uv_layers:
        o.data.uv_layers.new(name='light')
bpy.ops.object.mode_set(mode='EDIT')
bpy.ops.mesh.select_all(action='SELECT')
bpy.ops.uv.smart_project(angle_limit=math.radians(50), island_margin=0.004, margin_method='FRACTION', scale_to_bounds=False)
bpy.ops.object.mode_set(mode='OBJECT')

W, D, F = GROUND
bpy.ops.mesh.primitive_plane_add(size=1, location=(0, -F, 0))
ground = bpy.context.object
ground.name = 'ground'
ground.scale = (W, D, 1)
bpy.ops.object.transform_apply(scale=True)
ground.data.materials.append(floor)
# Everything beyond the baked rectangle still reflects the sky.
bpy.ops.mesh.primitive_plane_add(size=400, location=(0, 0, -0.01))
bpy.context.object.data.materials.append(floor)

world = bpy.data.worlds.new('sky')
scene.world = world
world.use_nodes = True
background = world.node_tree.nodes['Background']


def bake(objects, mats, size, name, scale):
    image = bpy.data.images.new(name, *size, float_buffer=True, alpha=False)
    image.colorspace_settings.name = 'Linear Rec.709'
    nodes = []
    for m in mats:
        node = m.node_tree.nodes.new('ShaderNodeTexImage')
        node.image = image
        m.node_tree.nodes.active = node
        nodes.append((m, node))
    bpy.ops.object.select_all(action='DESELECT')
    for o in objects:
        o.select_set(True)
    bpy.context.view_layer.objects.active = objects[0]
    scene.render.bake.margin = 10
    bpy.ops.object.bake(type='DIFFUSE', pass_filter={'DIRECT', 'INDIRECT'}, use_clear=True)
    for m, node in nodes:
        m.node_tree.nodes.remove(node)
    pixels = np.empty(size[0] * size[1] * 4, np.float32)
    image.pixels.foreach_get(pixels)
    rgb = pixels.reshape(size[1], size[0], 4)[::-1, :, :3]
    print(name, 'mean', rgb.mean(axis=(0, 1)), 'p99', np.percentile(rgb, 99), 'max', rgb.max(), flush=True)
    np.save(os.path.join(out, name + '.npy'), rgb / scale)


def light(day):
    background.inputs['Color'].default_value = (1, 1, 1, 1)
    background.inputs['Strength'].default_value = 1.0 if day else 0.0
    lamp.node_tree.nodes['Principled BSDF'].inputs['Emission Strength'].default_value = 0.0 if day else 30.0


for day, tag, scale in ((True, 'day', 1.25), (False, 'night', 6.0)):
    light(day)
    bake(letters, [yellow], (2048, 2048), 'letters-' + tag, scale)
    bake([ground], [floor], (2304, 1536), 'ground-' + tag, scale)

bpy.ops.object.select_all(action='DESELECT')
for o in letters + lamps:
    o.select_set(True)
bpy.ops.export_scene.gltf(filepath=os.path.join(out, 'plaza.glb'), use_selection=True, export_format='GLB', export_materials='PLACEHOLDER', export_yup=True)
bpy.ops.wm.save_as_mainfile(filepath=os.path.join(out, 'plaza.blend'))
print('triangles', sum(len(p.vertices) - 2 for o in letters + lamps for p in o.data.polygons))
