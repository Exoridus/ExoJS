# Khronos glTF compatibility fixtures

These are unmodified files from the maintained [Khronos glTF Sample Assets](https://github.com/KhronosGroup/glTF-Sample-Assets) repository, pinned to commit `e124e8d8d7330a5372bc2b4d00d39a4a9d7997ea`. Each original file's Git blob SHA-1 is recorded in [manifest.json](manifest.json), and the fixture test verifies those hashes before using the payloads.

| Model                | Author             | License   | Purpose                                                                               |
| -------------------- | ------------------ | --------- | ------------------------------------------------------------------------------------- |
| Triangle             | Marco Hutter, 2017 | CC0 1.0   | External buffer and minimal indexed geometry                                          |
| SimpleSkin           | Marco Hutter, 2017 | CC0 1.0   | Joint hierarchy, inverse bind matrices, interleaved influences and rotation animation |
| SimpleMorph          | Marco Hutter, 2017 | CC0 1.0   | Position morphs and flattened weight animation                                        |
| SimpleSparseAccessor | Marco Hutter, 2017 | CC BY 4.0 | Sparse position replacement                                                           |
| BoxInterleaved       | Cesium, 2017       | CC BY 4.0 | Interleaved position/normal data and retained U16 indices                             |
| AnimatedMorphCube    | Microsoft, 2017    | CC0 1.0   | Morph target animation in a larger authored mesh                                      |

Original locations follow `Models/<Model>/glTF/<filename>` within the pinned repository. The per-model source and attribution pages are:

- [Triangle](https://github.com/KhronosGroup/glTF-Sample-Assets/tree/e124e8d8d7330a5372bc2b4d00d39a4a9d7997ea/Models/Triangle)
- [SimpleSkin](https://github.com/KhronosGroup/glTF-Sample-Assets/tree/e124e8d8d7330a5372bc2b4d00d39a4a9d7997ea/Models/SimpleSkin)
- [SimpleMorph](https://github.com/KhronosGroup/glTF-Sample-Assets/tree/e124e8d8d7330a5372bc2b4d00d39a4a9d7997ea/Models/SimpleMorph)
- [SimpleSparseAccessor](https://github.com/KhronosGroup/glTF-Sample-Assets/tree/e124e8d8d7330a5372bc2b4d00d39a4a9d7997ea/Models/SimpleSparseAccessor)
- [BoxInterleaved](https://github.com/KhronosGroup/glTF-Sample-Assets/tree/e124e8d8d7330a5372bc2b4d00d39a4a9d7997ea/Models/BoxInterleaved)
- [AnimatedMorphCube](https://github.com/KhronosGroup/glTF-Sample-Assets/tree/e124e8d8d7330a5372bc2b4d00d39a4a9d7997ea/Models/AnimatedMorphCube)

The complete licenses are included in [licenses/CC0-1.0.txt](licenses/CC0-1.0.txt) and [licenses/CC-BY-4.0.txt](licenses/CC-BY-4.0.txt). No endorsement by Khronos or the asset authors is implied.

The separate Wayfarer integration test uses the repository's original Blender-exported `examples/assets/models/wayfarer.glb`. Its authoring source and provenance are maintained with that demonstration asset.
