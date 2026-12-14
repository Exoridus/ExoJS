"""Create the original Wayfarer fixture and export it with Blender's glTF exporter.

Run with Blender 4.3.2:
  blender --background --factory-startup --python scripts/spatial-content/generate_character.py

Optional arguments after --: --output PATH --blend-output PATH --preview PATH.
The exporter writes the GLB. This script never constructs or patches GLB data.
"""

import argparse
import json
import math
from pathlib import Path
import struct
import sys

import bpy
from mathutils import Vector


ROOT = Path(__file__).resolve().parents[2]
FPS = 24
VERTICES = []
FACES = []
FACE_MATERIALS = []
WEIGHTS = []
TAGS = []


def vertex(position, weights, tag="body"):
    VERTICES.append(tuple(position))
    WEIGHTS.append(dict(weights))
    TAGS.append(tag)
    return len(VERTICES) - 1


def face(indices, material):
    if len(indices) > 4:
        for index in range(1, len(indices) - 1):
            face((indices[0], indices[index], indices[index + 1]), material)
        return
    FACES.append(tuple(indices))
    FACE_MATERIALS.append(material)


def sphere(center, scale, weights, material, tag="body", segments=16, rings=10):
    center = Vector(center)
    top = vertex(center + Vector((0, 0, scale[2])), weights, tag)
    first = len(VERTICES)
    for row in range(1, rings):
        phi = math.pi * row / rings
        for column in range(segments):
            theta = math.tau * column / segments
            offset = Vector((scale[0] * math.sin(phi) * math.cos(theta),
                             scale[1] * math.sin(phi) * math.sin(theta),
                             scale[2] * math.cos(phi)))
            vertex(center + offset, weights, tag)
    bottom = vertex(center - Vector((0, 0, scale[2])), weights, tag)
    for column in range(segments):
        following = (column + 1) % segments
        face((top, first + column, first + following), material)
        for row in range(rings - 2):
            a = first + row * segments + column
            b = first + row * segments + following
            face((a, a + segments, b + segments, b), material)
        last = first + (rings - 2) * segments
        face((bottom, last + following, last + column), material)


def torso():
    rows = [(.91, .18, .13, {"Root": .12, "Hips": .88}),
            (1.01, .22, .155, {"Hips": .8, "Spine": .2}),
            (1.18, .23, .165, {"Hips": .1, "Spine": .75, "Chest": .15}),
            (1.35, .255, .16, {"Spine": .35, "Chest": .65}),
            (1.48, .275, .145, {"Spine": .1, "Chest": .9}),
            (1.54, .18, .11, {"Chest": 1})]
    start = len(VERTICES)
    count = 20
    for z, width, depth, weights in rows:
        for column in range(count):
            angle = math.tau * column / count
            vertex((math.cos(angle) * width, math.sin(angle) * depth, z), weights)
    for row in range(len(rows) - 1):
        for column in range(count):
            following = (column + 1) % count
            a = start + row * count + column
            b = start + row * count + following
            face((a, b, b + count, a + count), 0)
    face(tuple(start + i for i in reversed(range(count))), 0)
    face(tuple(start + (len(rows) - 1) * count + i for i in range(count)), 0)


def limb(points, radii, bones, material=0, segments=12):
    points = [Vector(point) for point in points]
    rings = []
    samples = 5
    for segment in range(len(points) - 1):
        tangent = (points[segment + 1] - points[segment]).normalized()
        across = tangent.cross(Vector((0, 1, 0))).normalized()
        forward = tangent.cross(across).normalized()
        for step in range(samples + 1):
            if segment > 0 and step == 0:
                continue
            t = step / samples
            center = points[segment].lerp(points[segment + 1], t)
            radius = radii[segment] * (1 - t) + radii[segment + 1] * t
            weights = {bones[segment]: 1.0}
            if segment > 0 and t < .3:
                blend = .5 * (1 - t / .3)
                weights = {bones[segment - 1]: blend, bones[segment]: 1 - blend}
            if segment + 1 < len(bones) and t > .7:
                blend = .5 * (t - .7) / .3
                weights = {bones[segment]: 1 - blend, bones[segment + 1]: blend}
            ring = []
            for column in range(segments):
                angle = math.tau * column / segments
                p = center + across * (math.cos(angle) * radius) + forward * (math.sin(angle) * radius * .9)
                ring.append(vertex(p, weights))
            rings.append(ring)
    for before, after in zip(rings, rings[1:]):
        for column in range(segments):
            following = (column + 1) % segments
            face((before[column], before[following], after[following], after[column]), material)
    face(tuple(reversed(rings[0])), material)
    face(rings[-1], material)


def create_material(name, color, metallic, roughness):
    material = bpy.data.materials.new(name)
    material.use_nodes = True
    shader = material.node_tree.nodes.get("Principled BSDF")
    shader.inputs["Base Color"].default_value = (*color, 1)
    shader.inputs["Metallic"].default_value = metallic
    shader.inputs["Roughness"].default_value = roughness
    material.diffuse_color = (*color, 1)
    return material


def create_rig(parent):
    data = bpy.data.armatures.new("WayfarerSkeleton")
    rig = bpy.data.objects.new("WayfarerRig", data)
    bpy.context.collection.objects.link(rig)
    rig.parent = parent
    bpy.context.view_layer.objects.active = rig
    rig.select_set(True)
    bpy.ops.object.mode_set(mode="EDIT")
    descriptions = [
        ("Root", (0, 0, 0), (0, 0, .2), None),
        ("Hips", (0, 0, .95), (0, 0, 1.12), "Root"),
        ("Spine", (0, 0, 1.12), (0, 0, 1.34), "Hips"),
        ("Chest", (0, 0, 1.34), (0, 0, 1.55), "Spine"),
        ("Neck", (0, 0, 1.55), (0, 0, 1.66), "Chest"),
        ("Head", (0, 0, 1.66), (0, 0, 2.12), "Neck"),
    ]
    for side, sign in (("Left", 1), ("Right", -1)):
        descriptions.extend([
            (side + "Clavicle", (sign * .06, 0, 1.5), (sign * .29, 0, 1.5), "Chest"),
            (side + "UpperArm", (sign * .29, 0, 1.5), (sign * .47, 0, 1.17), side + "Clavicle"),
            (side + "Forearm", (sign * .47, 0, 1.17), (sign * .53, -.01, .89), side + "UpperArm"),
            (side + "Hand", (sign * .53, -.01, .89), (sign * .55, -.045, .75), side + "Forearm"),
            (side + "Finger", (sign * .55, -.045, .75), (sign * .55, -.075, .67), side + "Hand"),
            (side + "Thigh", (sign * .14, 0, .98), (sign * .15, .015, .55), "Hips"),
            (side + "Shin", (sign * .15, .015, .55), (sign * .15, -.005, .12), side + "Thigh"),
            (side + "Foot", (sign * .15, -.005, .12), (sign * .15, -.2, .06), side + "Shin"),
            (side + "Toe", (sign * .15, -.2, .06), (sign * .15, -.31, .06), side + "Foot"),
        ])
    for name, head, tail, parent_name in descriptions:
        bone = data.edit_bones.new(name)
        bone.head = head
        bone.tail = tail
        if parent_name is not None:
            bone.parent = data.edit_bones[parent_name]
    bpy.ops.object.mode_set(mode="OBJECT")
    for bone in rig.pose.bones:
        bone.rotation_mode = "XYZ"
    rig["license"] = "MIT"
    rig["description"] = "Original Wayfarer courier; 24-joint native spatial fixture"
    return rig


def create_mesh(rig):
    torso()
    sphere((0, .12, 1.22), (.205, .17, .245), {"Spine": .6, "Chest": .4}, 4)
    sphere((0, 0, 1.6), (.09, .09, .11), {"Neck": .8, "Chest": .2}, 1)
    sphere((0, -.015, 1.86), (.265, .225, .265), {"Head": 1}, 2, "head", segments=24, rings=16)
    sphere((0, -.01, 2.085), (.28, .24, .085), {"Head": 1}, 0, segments=20, rings=8)
    sphere((0, -.06, 2.045), (.30, .255, .025), {"Head": 1}, 1, segments=20, rings=6)
    sphere((.16, -.005, 2.18), (.016, .016, .07), {"Head": 1}, 1, segments=8, rings=6)
    sphere((.16, -.005, 2.25), (.045, .045, .045), {"Head": 1}, 4, segments=12, rings=8)
    sphere((0, -.005, 1.595), (.16, .135, .055), {"Neck": .25, "Chest": .75}, 4, segments=20, rings=6)
    sphere((.055, -.175, 1.43), (.058, .026, .16), {"Chest": 1}, 4, segments=12, rings=8)
    for side, sign in (("Left", 1), ("Right", -1)):
        limb([(sign * .29, 0, 1.5), (sign * .47, 0, 1.17), (sign * .53, -.01, .89)], [.105, .078, .064], [side + "UpperArm", side + "Forearm"])
        sphere((sign * .29, 0, 1.49), (.125, .115, .105), {side + "Clavicle": .5, side + "UpperArm": .5}, 1)
        sphere((sign * .47, 0, 1.17), (.079, .079, .08), {side + "UpperArm": .5, side + "Forearm": .5}, 1)
        sphere((sign * .535, -.018, .83), (.078, .075, .12), {side + "Hand": .85, side + "Forearm": .15}, 2)
        sphere((sign * .55, -.052, .72), (.067, .055, .065), {side + "Hand": .3, side + "Finger": .7}, 1)
        limb([(sign * .14, 0, .98), (sign * .15, .015, .55), (sign * .15, -.005, .12)], [.118, .096, .075], [side + "Thigh", side + "Shin"], 3)
        sphere((sign * .15, -.035, .55), (.105, .10, .095), {side + "Thigh": .5, side + "Shin": .5}, 1)
        sphere((sign * .15, -.08, .14), (.12, .21, .14), {side + "Foot": .8, side + "Shin": .2}, 0)
        sphere((sign * .15, -.22, .09), (.118, .13, .085), {side + "Foot": .3, side + "Toe": .7}, 1)
        sphere((sign * .087, -.226, 1.875), (.034, .018, .055), {"Head": 1}, 3, "eye", segments=16, rings=10)
        sphere((sign * .087, -.226, 1.952), (.058, .017, .013), {"Head": 1}, 1, "brow", segments=12, rings=6)
        sphere((sign * .26, -.005, 1.86), (.035, .07, .08), {"Head": 1}, 1, segments=12, rings=8)
    mouth = []
    for sample in range(13):
        x = -.075 + sample * .15 / 12
        z = 1.755 - .005 * (1 - (x / .075) ** 2)
        mouth.extend([vertex((x, -.218, z - .007), {"Head": 1}, "mouth"), vertex((x, -.218, z + .007), {"Head": 1}, "mouth")])
    for sample in range(12):
        a = sample * 2
        face((mouth[a], mouth[a + 2], mouth[a + 3], mouth[a + 1]), 3)
    emblem = [vertex((0, -.166, 1.365), {"Chest": 1})]
    for index in range(10):
        angle = math.pi / 2 + math.tau * index / 10
        radius = .072 if index % 2 == 0 else .035
        emblem.append(vertex((math.cos(angle) * radius, -.173, 1.365 + math.sin(angle) * radius), {"Chest": 1}))
    for index in range(10):
        face((emblem[0], emblem[index + 1], emblem[(index + 1) % 10 + 1]), 1)
    mesh = bpy.data.meshes.new("WayfarerGeometry")
    mesh.from_pydata(VERTICES, [], FACES)
    mesh.update()
    obj = bpy.data.objects.new("Wayfarer", mesh)
    bpy.context.collection.objects.link(obj)
    obj.parent = rig
    materials = [
        create_material("Teal canvas", (.025, .24, .255), .05, .72),
        create_material("Brushed brass", (.68, .39, .115), .78, .31),
        create_material("Warm porcelain", (.82, .72, .52), .06, .42),
        create_material("Ink leather", (.022, .035, .045), .08, .53),
        create_material("Persimmon scarf", (.66, .16, .065), .02, .76),
    ]
    for material in materials:
        mesh.materials.append(material)
    for polygon, material in zip(mesh.polygons, FACE_MATERIALS):
        polygon.material_index = material
        polygon.use_smooth = True
    uv = mesh.uv_layers.new(name="UVMap")
    for polygon in mesh.polygons:
        for loop_index in polygon.loop_indices:
            co = mesh.vertices[mesh.loops[loop_index].vertex_index].co
            uv.data[loop_index].uv = (co.x * .75 + .5, co.z / 2.3)
    for name in rig.data.bones.keys():
        obj.vertex_groups.new(name=name)
    for index, weights in enumerate(WEIGHTS):
        for name, weight in weights.items():
            obj.vertex_groups[name].add([index], weight, "REPLACE")
    modifier = obj.modifiers.new("NativeSkin", "ARMATURE")
    modifier.object = rig
    obj.shape_key_add(name="Basis", from_mix=False)
    smile = obj.shape_key_add(name="Smile", from_mix=False)
    blink = obj.shape_key_add(name="Blink", from_mix=False)
    for index, tag in enumerate(TAGS):
        base = Vector(VERTICES[index])
        if tag == "mouth":
            smile.data[index].co.x *= 1.18
            smile.data[index].co.z += .06 * (base.x / .075) ** 2
        elif tag == "head" and base.y < -.12 and 1.70 < base.z < 1.86:
            smile.data[index].co.z += .018 * abs(base.x) / .265
        if tag == "eye":
            blink.data[index].co.z = 1.875 + (base.z - 1.875) * .075
        elif tag == "brow":
            blink.data[index].co.z -= .014
    obj["license"] = "MIT"
    obj["authoring"] = "scripts/spatial-content/generate_character.py"
    return obj


def apply_motion(rig, clip, phase):
    for bone in rig.pose.bones:
        bone.location = (0, 0, 0)
        bone.rotation_euler = (0, 0, 0)
        bone.scale = (1, 1, 1)
    bones = rig.pose.bones
    cycle = math.sin(math.tau * phase)
    if clip == "Idle":
        bones["Hips"].location.y = .012 * cycle
        bones["Spine"].rotation_euler.x = .023 * cycle
        bones["Chest"].scale.x = 1 + .014 * cycle
        bones["Head"].rotation_euler.y = .07 * math.sin(math.tau * phase + .6)
        for side in ("Left", "Right"):
            bones[side + "Forearm"].rotation_euler.x = -.10
    elif clip in ("Walk", "Run"):
        running = clip == "Run"
        amplitude = .85 if running else .45
        bones["Hips"].location.y = (.05 if running else .025) * (1 - math.cos(math.tau * phase * 2))
        bones["Spine"].rotation_euler.x = .16 if running else .035
        bones["Chest"].rotation_euler.y = (.12 if running else .07) * cycle
        bones["Head"].rotation_euler.x = -.06 if running else -.025
        for side, direction in (("Left", 1), ("Right", -1)):
            swing = cycle * direction
            bones[side + "Thigh"].rotation_euler.x = amplitude * swing
            bones[side + "Shin"].rotation_euler.x = -.10 - max(0, -swing) * (1.0 if running else .65)
            bones[side + "Foot"].rotation_euler.x = .12 * swing
            bones[side + "Toe"].rotation_euler.x = -.12 * max(0, swing)
            bones[side + "UpperArm"].rotation_euler.x = -amplitude * swing * .8
            bones[side + "Forearm"].rotation_euler.x = -.60 if running else -.2 - .12 * swing
            bones[side + "Hand"].rotation_euler.y = .05 * swing
    else:
        lift = math.sin(math.pi * min(1, phase / .25)) if phase < .125 else 1
        if phase > .8:
            lift = max(0, (1 - phase) / .2)
        bones["Chest"].rotation_euler.y = -.13 * lift
        bones["Head"].rotation_euler.y = .18 * lift
        bones["RightUpperArm"].rotation_euler.z = -1.6 * lift
        bones["RightForearm"].rotation_euler.x = -.5 * lift
        bones["RightHand"].rotation_euler.z = .35 * math.sin(math.tau * phase * 3) * lift
        bones["LeftForearm"].rotation_euler.x = -.25


def create_actions(rig, mesh):
    rig.animation_data_create()
    keys = mesh.data.shape_keys
    keys.animation_data_create()
    for name, frames in (("Idle", 72), ("Walk", 36), ("Run", 24), ("Action", 60)):
        action = bpy.data.actions.new(name + "_Rig")
        action.use_fake_user = True
        rig.animation_data.action = action
        facial = bpy.data.actions.new(name + "_Face")
        facial.use_fake_user = True
        keys.animation_data.action = facial
        for frame in range(0, frames + 1, 3):
            phase = frame / frames
            apply_motion(rig, name, phase)
            for bone in rig.pose.bones:
                bone.keyframe_insert("rotation_euler", frame=frame, group=bone.name)
                if bone.name == "Hips":
                    bone.keyframe_insert("location", frame=frame, group=bone.name)
                elif bone.name == "Chest":
                    bone.keyframe_insert("scale", frame=frame, group=bone.name)
            blink = max(0, 1 - abs(phase - .62) / .065)
            keys.key_blocks["Smile"].value = .75 * math.sin(math.pi * phase) if name == "Action" else .08
            keys.key_blocks["Blink"].value = blink
            keys.key_blocks["Smile"].keyframe_insert("value", frame=frame)
            keys.key_blocks["Blink"].keyframe_insert("value", frame=frame)
        for owner, source in ((rig, action), (keys, facial)):
            track = owner.animation_data.nla_tracks.new()
            track.name = name
            strip = track.strips.new(name, 0, source)
            strip.action_frame_start = 0
            strip.action_frame_end = frames
            strip.extrapolation = "NOTHING"
            track.mute = True
            owner.animation_data.action = None
    apply_motion(rig, "Idle", 0)
    keys.key_blocks["Smile"].value = 0
    keys.key_blocks["Blink"].value = 0


def aim(obj, point):
    obj.rotation_euler = (Vector(point) - obj.location).to_track_quat("-Z", "Y").to_euler()


def render_preview(path, rig):
    apply_motion(rig, "Idle", .15)
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.samples = 32
    scene.cycles.use_denoising = False
    scene.world.color = (.12, .12, .12)
    scene.render.resolution_x = 600
    scene.render.resolution_y = 760
    scene.render.resolution_percentage = 100
    bpy.ops.object.camera_add(location=(3.3, -6.5, 3.05))
    camera = bpy.context.object
    camera.data.type = "ORTHO"
    camera.data.ortho_scale = 2.85
    aim(camera, (0, 0, 1.13))
    scene.camera = camera
    for location, power, size, color in (((-3, -4, 6), 700, 4, (1, .84, .64)), ((4, -1, 4), 450, 3, (.6, .83, 1)), ((0, 3, 5), 900, 3, (1, .58, .24))):
        bpy.ops.object.light_add(type="AREA", location=location)
        light = bpy.context.object
        light.data.energy = power
        light.data.shape = "DISK"
        light.data.size = size
        light.data.color = color
        aim(light, (0, 0, 1))
    bpy.ops.mesh.primitive_plane_add(size=200, location=(0, 0, -.03))
    floor = bpy.context.object
    floor.data.materials.append(create_material("Preview floor", (.12, .15, .14), 0, .9))
    scene.render.image_settings.file_format = "PNG"
    scene.render.filepath = str(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    bpy.ops.render.render(write_still=True)


def verify_export(path):
    data = path.read_bytes()
    magic, version, declared = struct.unpack_from("<III", data)
    assert magic == 0x46546C67 and version == 2 and declared == len(data)
    length, kind = struct.unpack_from("<II", data, 12)
    assert kind == 0x4E4F534A
    document = json.loads(data[20:20 + length])
    names = {animation.get("name") for animation in document.get("animations", [])}
    assert {"Idle", "Walk", "Run", "Action"} <= names, names
    assert max(len(skin["joints"]) for skin in document["skins"]) >= 24
    assert any(node.get("name") == "RightHandSocket" for node in document["nodes"])
    assert any(mesh.get("extras", {}).get("targetNames") == ["Smile", "Blink"] for mesh in document["meshes"])
    print(json.dumps({"output": str(path), "bytes": len(data), "generator": document["asset"].get("generator"),
                      "joints": max(len(skin["joints"]) for skin in document["skins"]),
                      "animations": sorted(names), "verticesAuthored": len(VERTICES), "morphTargets": ["Smile", "Blink"]}, indent=2))


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--output", type=Path, default=ROOT / "examples/assets/models/wayfarer.glb")
    parser.add_argument("--blend-output", type=Path)
    parser.add_argument("--preview", type=Path)
    args = parser.parse_args(sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else [])
    if bpy.app.version != (4, 3, 2):
        raise RuntimeError("This fixture is qualified with Blender 4.3.2; use that version for reproducible exports.")
    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.object.delete(use_global=False)
    scene = bpy.context.scene
    scene.render.fps = FPS
    scene.frame_start = 0
    scene.frame_end = 72
    parent = bpy.data.objects.new("WayfarerModel", None)
    bpy.context.collection.objects.link(parent)
    parent["license"] = "MIT"
    rig = create_rig(parent)
    mesh = create_mesh(rig)
    socket = bpy.data.objects.new("RightHandSocket", None)
    bpy.context.collection.objects.link(socket)
    socket.parent = rig
    socket.parent_type = "BONE"
    socket.parent_bone = "RightHand"
    socket.location = (0, .015, 0)
    socket["purpose"] = "Attach a native Mesh3D using the ordinary node hierarchy."
    create_actions(rig, mesh)
    scene.frame_set(0)
    bpy.context.view_layer.update()
    bpy.ops.object.select_all(action="DESELECT")
    for obj in (parent, rig, mesh, socket):
        obj.select_set(True)
    bpy.context.view_layer.objects.active = rig
    args.output.parent.mkdir(parents=True, exist_ok=True)
    bpy.ops.export_scene.gltf(
        filepath=str(args.output), export_format="GLB", use_selection=True,
        export_yup=True, export_materials="EXPORT", export_normals=True, export_tangents=True,
        export_animations=True, export_animation_mode="NLA_TRACKS", export_frame_range=False,
        export_force_sampling=True, export_frame_step=1, export_anim_slide_to_zero=True,
        export_optimize_animation_size=True, export_skins=True, export_def_bones=False,
        export_all_influences=False, export_morph=True, export_morph_normal=True,
        export_morph_tangent=True, export_morph_animation=True, export_apply=False,
        export_extras=True, export_copyright="Copyright (c) 2026 Codexo. MIT License.",
    )
    verify_export(args.output)
    if args.blend_output is not None:
        args.blend_output.parent.mkdir(parents=True, exist_ok=True)
        bpy.ops.wm.save_as_mainfile(filepath=str(args.blend_output))
    if args.preview is not None:
        render_preview(args.preview, rig)


if __name__ == "__main__":
    main()
