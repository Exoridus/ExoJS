# Native spatial content fixtures

`generate_character.py` builds Wayfarer, an original stylized courier, inside Blender and asks Blender's bundled Khronos exporter to write the GLB. The native loader never participates in authoring the file. The script reads the resulting JSON chunk only to check the fixture's advertised contents; it does not construct, rewrite or patch the export.

## Reproduce the character

Use Blender 4.3.2 with its bundled Khronos glTF Blender I/O v4.3.47 exporter. From the repository root:

```sh
blender --background --factory-startup --python scripts/spatial-content/generate_character.py
pnpm --filter @codexo/exojs-demo-assets generate --media
```

The first command replaces `examples/assets/models/wayfarer.glb`. The second refreshes the typed demo catalog, hash manifest, notices and copied media. The exported asset is MIT-licensed; its full license and provenance are in `examples/assets/licenses/wayfarer-character.txt`.

Optional `--output`, `--blend-output` and `--preview` arguments after Blender's `--` separator select a different GLB destination, save the authoring scene, or render an independent Blender reference image. These optional outputs are for inspection and are not shipped with the catalog. For example:

```sh
blender --background --factory-startup --python scripts/spatial-content/generate_character.py -- --output /tmp/wayfarer.glb --blend-output /tmp/wayfarer.blend --preview /tmp/wayfarer.png
```

The GLB contains one skinned mesh split into five material primitives, 24 joints, a named `RightHandSocket` attachment node, and the `Smile` and `Blink` morph targets. The character is authored at roughly two meters tall. Its hierarchy has a root, pelvis, spine, chest, neck and head, plus clavicle, upper arm, forearm, hand, finger, thigh, shin, foot and toe joints on each side. Limbs and the torso use blended vertex weights, so playback exercises deformation between joints as well as rigid accessories.

Blender NLA tracks named `Idle`, `Walk`, `Run` and `Action` combine skeletal motion with facial weights. The `Action` clip is a raised-hand greeting. The tracks export at 24 samples per second with the exporter's keyframe optimization. Materials use linear base-color factors, differing metallic and roughness values, and no external images. UVs, normals, tangents, morph position/normal/tangent deltas and inverse bind matrices are exported by Blender. The mesh contains no more than four skin influences per vertex; separate numerical and backend fixtures exercise eight influences.

The native `imported-character` Playground example loads this exact catalog asset, shares its geometry and animation sources across instances, attaches a prop to `RightHandSocket`, and uses the existing animation controller for motion crossfades and a facial layer. Its crowd control changes the number of independent poses without duplicating the mesh, skin weights or morph deltas.

## References

- [Blender 4.3 glTF export manual](https://docs.blender.org/manual/en/4.3/addons/import_export/scene_gltf2.html): animation tracks, shape keys and export behavior.
- [Khronos glTF 2.0 specification](https://registry.khronos.org/glTF/specs/2.0/glTF-2.0.html): skinning, morph targets and animation interpolation.
- [Spatial animation architecture](../../docs/architecture/spatial-animation.md): native ownership, controller composition, deformation order and qualification limits.

## Independent glTF examples

Triangle, SimpleSkin and SimpleMorph were authored by Marco Hutter (2017) and dedicated to the public domain under CC0 1.0. Their glTF documents and external buffers are byte-exact copies from [Khronos glTF Sample Assets](https://github.com/KhronosGroup/glTF-Sample-Assets/tree/e124e8d8d7330a5372bc2b4d00d39a4a9d7997ea), commit `e124e8d8d7330a5372bc2b4d00d39a4a9d7997ea`, under each model's `glTF/` folder. The source files use unique basenames and now share `examples/assets/models/` without changing their relative buffer references. The full license is in `examples/assets/licenses/khronos-gltf-cc0.txt`; the catalog manifest records every shipped file's hash and provenance.

BoxTextured comes from the same pinned commit and retains its exact glTF, binary buffer and `CesiumLogoFlat.png` bytes. Its model and image are copyright (c) 2017 Cesium, under CC-BY-4.0. The Cesium logo also carries the upstream 2015 legal mark notice; `examples/assets/licenses/khronos-box-textured.txt` includes both full notices and attribution. This small external-texture example exercises actual image acquisition and sampler settings as well as native geometry. The model license grants no additional use of the mark in other contexts.

## Official validator qualification

`validate-assets.ts` runs the official [Khronos glTF Validator](https://github.com/KhronosGroup/glTF-Validator) independently of the native importer. Install the pinned tool into a temporary local prefix; it is not an engine or production dependency:

```sh
npm install --prefix .workspace/gltf-validator-tool --no-save --ignore-scripts --package-lock=false gltf-validator@2.0.0-dev.3.10
node --import tsx scripts/spatial-content/validate-assets.ts
```

The runner validates all authored `.gltf`/`.glb` model assets and all committed Khronos test fixtures, including their external buffers. It writes complete JSON reports and a hash summary to an untracked qualification directory, retains every warning, info and hint, and exits nonzero on errors or truncated results. `--validator <prefix>`, `--output <directory>` and optional positional asset paths select other local locations. It never fetches a validation dependency from the network and rejects references outside the checkout.

The current fixture set has zero validator errors. Wayfarer retains one `NODE_SKINNED_MESH_NON_ROOT` warning because Blender parents its skinned mesh in the model hierarchy; joint ancestry, rather than the mesh node's transform, drives the skin. Ten informational messages identify its deliberately retained UVs and tangents on untextured materials. The Khronos examples have no warnings; the upstream AnimatedMorphCube has one unused-tangent info and ten missing-buffer-target hints, while SimpleSkin and SimpleSparseAccessor each have one missing-buffer-target hint. These reports are preserved without severity overrides or ignored-issue filters.
