# FBX 7.4 test fixtures and provenance

All `.fbx` files in this directory are genuine native FBX 7.4 (`7400`) exports with unmodified container versions. No header-rewritten 7.5+/7.7+ files are stored or claimed as native 7.4 evidence here.

## Upstream sources and licenses

1. **ufbx** (`https://github.com/ufbx/ufbx`, commit `29903ab594e6c569e41ec1bf683aff23a5356116`, repository license `MIT OR Unlicense`, see [LICENSE-ufbx.txt](LICENSE-ufbx.txt); note that `ufbx/data/` relies on the repository-level license and carries no separate per-file license files):
   - `blender_279_sausage_7400_binary.fbx`: Blender 2.79 binary 7.4 skinned and multi-take animated mesh.
   - `blender_282_suzanne_and_transform_7400_binary.fbx`: Blender 2.82 binary 7.4 static mesh with transform hierarchy.
   - `blender_293_embedded_textures_7400_binary.fbx`: Blender 2.93 binary 7.4 mesh with embedded PNG textures.
   - `blender_293_half_skinned_7400_binary.fbx`: Blender 2.93 binary 7.4 partially skinned mesh with unweighted vertices.
   - `blender_293_material_mapping_7400_binary.fbx`: Blender 2.93 binary 7.4 per-polygon multi-material assignment.
   - `blender_300_ngon_e_7400_binary.fbx`: Blender 3.0 binary 7.4 concave n-gon triangulation fixture.
   - `blender_340_mirrored_normals_7400_binary.fbx`: Blender 3.4 binary 7.4 negative-scale reflection and mirrored normals.
   - `blender_340_z_up_7400_binary.fbx`: Blender 3.4 binary 7.4 Z-up coordinate system conversion fixture.
   - `blender340_tangent_sign_7400_binary.fbx`: Blender 3.4 binary 7.4 authored tangent handedness and mirrored UV islands.
   - `maya_cube_7400_ascii.fbx`: Autodesk Maya 2019.2 ASCII 7.4 cube (centimeters, Y-up, `lambert1`).
   - `maya_cube_7400_binary.fbx`: Autodesk Maya 2019.2 binary 7.4 twin of `maya_cube_7400_ascii.fbx` with authored tangents and binormals.
   - `maya_human_ik_7400_binary.fbx`: Autodesk Maya 2020.1 binary 7.4 155-node HumanIK skeleton hierarchy.

2. **Open Asset Import Library (Assimp)** (`https://github.com/assimp/assimp`, commit `e25729f2a0d3ba1678c01493c32ec0a22de460f1`, explicitly BSD-3-Clause directory `test/models/FBX`, see [LICENSE-assimp.txt](LICENSE-assimp.txt)):
   - `assimp_max_box_7400_binary.fbx` (`test/models/FBX/box.fbx`): Autodesk FBX SDK 2017.1 Z-up 30 fps 3ds Max-style native 7.4 export.
   - `assimp_maya_phong_cube_7400_binary.fbx` (`test/models/FBX/phong_cube.fbx`): Autodesk FBX SDK 2017.0.1 Y-up 24 fps Maya Phong native 7.4 export.
   - `assimp_animation_with_skeleton_7400_binary.fbx` (`test/models/FBX/animation_with_skeleton.fbx`): 21-node Blender 2.90.1 native 7.4 skinned and animated rig.

## Verification

- [manifest.json](manifest.json) pins exact SHA-256 digests, byte lengths, native versions, and upstream sources checked by `test/domains/spatial/fbx/fbx-fixtures-oracle.test.ts`.
- [oracle-reference.json](oracle-reference.json) stores compact independent `ufbx` ground truth (world transforms, triangulated bounds, materials, and evaluated animation poses). Live verification against the locally compiled `ufbx` oracle runs automatically when `.workspace/ufbx-oracle/oracle` is present and is required when `EXO_REQUIRE_UFBX_ORACLE=1` is set.
- First-party native 7.4 Maya-semantics animated rig tests (covering `InheritType=2`, `PreRotation`, cubic user tangents, `map1` UV resolution, and skinning) live in `test/domains/spatial/fbx/fbx-review-regressions.test.ts`.
