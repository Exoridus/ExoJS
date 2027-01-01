# FBX 7.4 Compatibility Fixtures and Independent Oracle Reference

These unmodified FBX 7.4 test files come from the [ufbx](https://github.com/ufbx/ufbx) test suite, pinned to commit `29903ab594e6c569e41ec1bf683aff23a5356116`. Each file is dual-licensed under the MIT License or Public Domain (Unlicense), Copyright (c) 2020 Samuli Raivio; the complete license text is preserved in [LICENSE-ufbx.txt](LICENSE-ufbx.txt).

`ufbx` is used strictly as an independent test oracle and fixture reference. ExoJS has no runtime, build, or bundled dependency on `ufbx`.

Exact SHA-256 hashes and byte sizes are recorded in [manifest.json](manifest.json) and verified by tests before loading. Compact numerical oracle outputs (`ufbx_load_file` with `ufbx_axes_right_handed_y_up`, `target_unit_meters = 1.0`, `UFBX_SPACE_CONVERSION_TRANSFORM_ROOT`, and `ufbx_evaluate_scene`) are recorded in [oracle-reference.json](oracle-reference.json) so CI verifies geometry, world transforms, skinning, and animated poses deterministically without requiring a C compiler.

| Fixture                                             | Exporter / Format             | Coverage                                                                       |
| --------------------------------------------------- | ----------------------------- | ------------------------------------------------------------------------------ |
| `blender_279_sausage_7400_binary.fbx`               | Blender 2.79, FBX 7.4 binary  | Rigged 3-bone skeleton, inverse bind matrices, 3 animation stacks, quads       |
| `blender_282_suzanne_and_transform_7400_binary.fbx` | Blender 2.82, FBX 7.4 binary  | Non-uniform scale, rotation, translation, UVs, normals, 1,936 triangles        |
| `blender_293_embedded_textures_7400_binary.fbx`     | Blender 2.93, FBX 7.4 binary  | Embedded PNG textures, material bindings, unsupported channel diagnostics      |
| `blender_293_half_skinned_7400_binary.fbx`          | Blender 2.93, FBX 7.4 binary  | Partial skinning with unweighted vertices bound rigidly with diagnostic        |
| `blender_293_material_mapping_7400_binary.fbx`      | Blender 2.93, FBX 7.4 binary  | Transparency factor, roughness/shininess, material property conversion         |
| `blender_300_ngon_e_7400_binary.fbx`                | Blender 3.0, FBX 7.4 binary   | Concave E-shaped n-gon triangulation via native ear clipping                   |
| `blender_340_mirrored_normals_7400_binary.fbx`      | Blender 3.4, FBX 7.4 binary   | Negative scale / mirrored geometry and normals                                 |
| `blender_340_z_up_7400_binary.fbx`                  | Blender 3.4, FBX 7.4 binary   | Z-up coordinate axis conversion, cm-to-meter unit scaling, hierarchy, metadata |
| `maya_cube_7400_ascii.fbx`                          | Maya FBX SDK 2019.2 ASCII 7.4 | ASCII 7.4 parsing, Lambert material, UVs, cm units, animation stack            |
| `maya_cube_7400_binary.fbx`                         | Maya FBX SDK 2019.2 bin 7.4   | Binary twin of `maya_cube_7400_ascii.fbx` for binary/ASCII parity verification |
