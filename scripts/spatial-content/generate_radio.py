"""Rebuild the original Duet tabletop radio with Python 3, then regenerate @codexo/exojs-assets."""

import json
import struct
from math import cos, pi, sin
from pathlib import Path

target = Path(__file__).resolve().parents[2] / "examples/assets/models/radio.glb"
instancing = "EXT_mesh_gpu_instancing"
variants = "KHR_materials_variants"
lights = "KHR_lights_punctual"
materials, nodes, meshes, views, accessors = [], [], [], [], []
buffer = bytearray()
shared_accessors = {}


def material(name, color, metal=0, roughness=0.36):
    materials.append(dict(name=name, pbrMetallicRoughness=dict(
        baseColorFactor=[*color, 1], metallicFactor=metal, roughnessFactor=roughness)))
    return len(materials) - 1


shell = material("Clementine", (0.89, 0.083, 0.013))
finishes = [material("Lagoon", (0.012, 0.34, 0.33)), material("Honey", (1, 0.5, 0.035)),
            material("Iris", (0.26, 0.175, 0.63))]
ivory = material("Bakelite", (0.94, 0.8, 0.56))
ink = material("Graphite", (0.024, 0.025, 0.022), 0.1)
brass = material("Brass", (0.88, 0.49, 0.17), 0.65, 0.28)
leather = material("Leather", (0.13, 0.043, 0.018))
dial = material("Amber glass", (0.32, 0.12, 0.026), 0, 0.68)


def accessor(rows, indices=False):
    # Equal ring topologies reuse their exact index and normal streams.
    stream = b"".join(struct.pack("<H" if indices else "<3f", *row) for row in rows)
    key = (indices, stream)
    if key in shared_accessors:
        return shared_accessors[key]
    shared_accessors[key] = len(accessors)
    offset = len(buffer)
    buffer.extend(stream)
    views.append(dict(buffer=0, byteOffset=offset, byteLength=len(buffer) - offset,
                      target=34963 if indices else 34962))
    buffer.extend(bytes(-len(buffer) % 4))
    accessors.append(dict(bufferView=len(views) - 1, count=len(rows), componentType=5123 if indices else 5126,
                          type="SCALAR" if indices else "VEC3", min=list(map(min, zip(*rows))), max=list(map(max, zip(*rows)))))
    return len(accessors) - 1


def part(name, finish, at, size, radius, bevel, copies=None, segments=5):
    """Sweep a bevel around a rounded rectangle or disk in the XY plane."""
    w, h, depth = (s / 2 for s in size)
    positions, normals, triangles = [], [], []
    circle = w == h == radius
    count = 4 * (segments if circle else segments + 1)
    for side in (-1, 1):
        for step in (range(3, -1, -1) if side < 0 else range(4)):
            angle = pi * step / 6
            r = radius - bevel * (1 - cos(angle))
            z = side * (depth - bevel * (1 - sin(angle)))
            for i in range(count):
                quadrant, sample = divmod(i, count // 4)
                t = (quadrant + sample / segments) * pi / 2
                x = (w - radius) * (1 if quadrant in (0, 3) else -1)
                y = (h - radius) * (1 if quadrant < 2 else -1)
                a = len(positions)
                b = a + 1 if i + 1 < count else a + 1 - count
                positions.append((x + r * cos(t), y + r * sin(t), z))
                normals.append((cos(t) * cos(angle), sin(t) * cos(angle), side * sin(angle)))
                if a >= count:
                    triangles.extend([(a - count, b - count, b), (a - count, b, a)])
    for offset, side in ((0, -1), (7 * count, 1)):
        center = len(positions)
        positions.append((0, 0, depth * side))
        normals.append((0, 0, side))
        for i in range(count):
            triangles.append((center, offset + i, offset + (i + side) % count))

    primitive = dict(attributes=dict(POSITION=accessor(positions), NORMAL=accessor(normals)),
                     indices=accessor([(i,) for face in triangles for i in face], True), material=finish)
    if finish == shell:
        primitive["extensions"] = {variants: dict(mappings=[
            dict(material=value, variants=[index]) for index, value in enumerate(finishes)])}
    node = dict(name=name, mesh=len(meshes), translation=at)
    if copies:
        node["extensions"] = {instancing: dict(attributes=dict(TRANSLATION=accessor(copies)))}
    meshes.append(dict(name=name, primitives=[primitive]))
    nodes.append(node)


def disc(name, finish, at, radius, depth, bevel, copies=None, segments=12):
    part(name, finish, at, (2 * radius, 2 * radius, depth), radius, bevel, copies, segments)


# A two-piece moulded case with a carry strap, brass ferrules and four feet.
part("Feet", ink, (0, 0.09, 0), (0.41, 0.18, 0.24), 0.06, 0.035,
     [(x, 0, z) for x in (-1.35, 1.35) for z in (-0.46, 0.46)])
part("Case", shell, (0, 1.33, -0.14), (3.8, 2.4, 1.2), 0.32, 0.14, segments=10)
part("Piping", brass, (0, 1.33, 0.45), (3.75, 2.35, 0.095), 0.3, 0.036)
part("Baffle", shell, (0, 1.33, 0.59), (3.8, 2.4, 0.34), 0.32, 0.11, segments=10)
pair = [(-1.06, 0, 0), (1.06, 0, 0)]
part("Ferrules", brass, (0, 2.55, 0), (0.29, 0.09, 0.32), 0.03, 0.02, pair)
part("Posts", brass, (0, 2.74, 0), (0.12, 0.36, 0.18), 0.04, 0.02, pair)
part("Grip", leather, (0, 2.95, 0), (2.31, 0.2, 0.26), 0.095, 0.06)
disc("Rivets", brass, (0, 2.95, 0.13), 0.046, 0.023, 0.01, pair)

# Each dark aperture has a bevel that catches the dial light.
disc("Speaker surround", brass, (-0.73, 1.33, 0.775), 0.987, 0.112, 0.045, segments=24)
disc("Grille", ivory, (-0.73, 1.33, 0.817), 0.931, 0.07, 0.023, segments=24)
holes = [(x * 0.087 + (y % 2) * 0.0435, y * 0.075, 0) for x in range(-10, 11) for y in range(-11, 12)]
disc("Perforations", ink, (-0.73, 1.33, 0.852), 0.032, 0.012, 0.005,
     [(x, y, z) for x, y, z in holes if x*x + y*y < 0.855**2], segments=2)

part("Dial rim", brass, (1, 1.957, 0.784), (1.4, 0.52, 0.11), 0.096, 0.042)
part("Dial", dial, (1, 1.957, 0.836), (1.29, 0.41, 0.025), 0.065, 0.01)
part("Scale", ivory, (1, 1.936, 0.851), (1.14, 0.013, 0.009), 0.005, 0.002)
for step, height in ((True, 0.127), (False, 0.066)):
    part("Major" if step else "Minor", ivory, (1, 1.97 + height / 2, 0.852),
         (0.016, height, 0.009), 0.005, 0.002,
         [(i * 0.044, 0, 0) for i in range(-12, 13) if (i % 4 == 0) == step], 1)
part("Needle", ink, (1.192, 1.957, 0.869), (0.031, 0.35, 0.025), 0.009, 0.004)
nodes.append(dict(name="Backlight", translation=[1, 1.96, 1.14], extensions={lights: dict(light=0)}))
knobs = [(-0.355, 0, 0), (0.355, 0, 0)]
disc("Sockets", brass, (1, 1.256, 0.78), 0.3, 0.09, 0.025, knobs)
disc("Tuning wheels", ink, (1, 1.256, 0.89), 0.268, 0.216, 0.027, knobs)
disc("Caps", ivory, (1, 1.256, 0.997), 0.224, 0.046, 0.019, knobs)
disc("Bosses", brass, (1, 1.256, 1.021), 0.082, 0.018, 0.008, knobs)
part("Indicators", ink, (1, 1.411, 1.023), (0.024, 0.083, 0.01), 0.006, 0.003, knobs)
part("Key bed", ink, (1, 0.623, 0.768), (1.32, 0.325, 0.08), 0.062, 0.03)
part("Presets", ivory, (1, 0.623, 0.874), (0.186, 0.24, 0.21), 0.032, 0.024,
     [(i * 0.207, 0, 0) for i in (-2.5, -1.5, -0.5, 0.5, 1.5)])
part("Power", shell, (1.5175, 0.623, 0.84), (0.186, 0.24, 0.14), 0.032, 0.024)

document = dict(asset=dict(version="2.0", generator="ExoJS generate_radio.py"),
                extensionsUsed=[instancing, lights, variants], extensionsRequired=[instancing],
                extensions={variants: dict(variants=[dict(name=materials[i]["name"]) for i in finishes]),
                            lights: dict(lights=[dict(name="Dial light", type="point", color=[1, 0.59, 0.22],
                                                      intensity=0.95, range=0.69)])},
                scene=0, scenes=[dict(nodes=list(range(len(nodes))))], nodes=nodes, materials=materials,
                meshes=meshes, buffers=[dict(byteLength=len(buffer))], bufferViews=views, accessors=accessors)
header = json.dumps(document, separators=(",", ":")).encode()
header += b" " * (-len(header) % 4)
target.write_bytes(struct.pack("<4sIIII", b"glTF", 2, 28 + len(header) + len(buffer), len(header), 0x4E4F534A)
                   + header + struct.pack("<II", len(buffer), 0x004E4942) + buffer)
