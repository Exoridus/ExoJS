# Native FBX assets and cooking

`@codexo/exojs/fbx` adds native FBX 7.4 (2014/2015) ingestion as an opt-in browser asset format with zero third-party runtime dependencies. `@codexo/exojs/fbx/formats` provides the Node-safe format descriptor, typed-import analyzer, and offline `exofbx` cooker used by `@codexo/exojs-build` (`FbxAssetProcessor`). Direct runtime loading and offline ExoPack cooking share one parser (`parseFbxDocument`) and one normalized converter (`convertFbxDocument`), without a glTF/GLB intermediate or a parallel runtime asset representation.

The importer targets current DCC FBX 7.4 exports, especially Blender 2.79 through 4.x and Autodesk Maya 7.4 binary and ASCII scenes, and maps them directly onto canonical ExoJS spatial contracts (`Geometry3D`, `PbrMaterial3D`, `SkeletonDefinition3D`, `SkeletonPose3D`, `SkinWeights3D`, `AnimationClip3D`, `ModelAnimationTarget3D`, `Node3D`, `Mesh3D`, `DeformedMesh3D`, and `AnimationController`). Unsupported versions, unsupported authoring semantics, and malformed inputs fail with typed `FbxError` diagnostics or emit structured `model.diagnostics` entries rather than silently corrupting a rig.

## Architecture and shared cooking path

Both runtime import and offline asset cooking execute the same front-end pipeline:

1. Container detection (`detectFbxFormat` / `isCookedFbx`) distinguishes raw FBX 7.4 binary, raw FBX 7.4 ASCII, and pre-cooked `EXOFBX\0\0` v1 payloads.
2. Bounded parsing (`parseFbxDocument`) reads FBX 7.4 binary nodes (with zlib-compressed property arrays decoded through `#core/Codec` `DecompressionStream`) or FBX 7.4 ASCII nodes into one shared AST (`FbxDocument`) while enforcing `FBX_LIMITS`.
3. Normalization (`convertFbxDocument`) resolves `OO` and `OP` connections, evaluates Autodesk pivot transforms and geometric offsets, converts axes and units into ExoJS right-handed +Y-up meters, triangulates polygons, packs the canonical 72-byte ExoJS vertex buffer, builds skin bindings and inverse bind matrices, and samples animation stacks into `FbxNormalizedModel`.
4. Direct browser loading constructs `FbxModel` immediately from `FbxNormalizedModel`, while offline ExoPack cooking (`cookFbx` / `FbxAssetProcessor`) serializes `FbxNormalizedModel` deterministically into an 8-byte aligned `EXOFBX\0\0` v1 binary payload (`format: 'exofbx'`, `type: 'spatial-fbx'`). At runtime, `FbxAssetType` decodes `EXOFBX\0\0` directly into `FbxModel` without re-parsing FBX or inflating zlib arrays.

### Public entry points

| Entry point                 | Canonical exports                                                                                                                                                                                                                                                                 | Environment         | Purpose                                                                                                                                                                                                                                                        |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@codexo/exojs/fbx`         | `FbxAssetType`, `FbxModel`, `FbxInstance`, `FbxError`, `FBX_LIMITS`                                                                                                                                                                                                               | Browser and Node    | Runtime asset loading, shared GPU model resources, independent scene instantiation, and error/limit inspection.                                                                                                                                                |
| `@codexo/exojs/fbx/formats` | `fbxFormat`, `fbxImport`, `createFbxAssetProcessor`, `cookFbx`, `encodeCookedFbx`, `decodeCookedFbx`, `parseFbxDocument`, `parseFbxStructure`, `convertFbxDocument`, `detectFbxFormat`, `isCookedFbx`, `inspectFbxExternalTextures`, `FBX_COOKED_VERSION`, `FBX_KTIME_PER_SECOND` | Node-safe           | Typed asset import analysis, offline `exofbx` cooking, and standalone AST/normalized inspection without pulling renderer dependencies.                                                                                                                         |
| `@codexo/exojs-build`       | `FbxAssetProcessor`                                                                                                                                                                                                                                                               | Node build pipeline | Built-in `fbx` recipe for `AssetPipeline` and `exo assets pack`. Dynamically resolves `@codexo/exojs/fbx/formats` from the consumer project (or accepts an injected `delegate`) to keep `@codexo/exojs-build` free of a runtime dependency on `@codexo/exojs`. |

## Usage patterns

The snippets below illustrate the public API shape and are non-runnable fragments.

Direct runtime loading through `Loader` (also works transparently when an `AssetPack` containing cooked `exofbx` entries is mounted under the same logical key):

```ts
import { FbxAssetType } from '@codexo/exojs/fbx';

const scope = app.loader.createScope({ name: 'characters' });
const model = await scope.load({
  type: FbxAssetType,
  source: 'models/character.fbx',
});

const actor = model.instantiate({ name: 'Hero', loop: true });
world.addChild(actor);
actor.playAnimation(0);
```

Offline ExoPack cooking with `FbxAssetProcessor` and typed imports with `fbxImport`:

```ts
import { AssetPipeline, FbxAssetProcessor } from '@codexo/exojs-build';
import { fbxImport } from '@codexo/exojs/fbx/formats';

const pipeline = new AssetPipeline(
  {
    assets: {
      rules: [{ include: '**/*.fbx', processor: 'fbx', options: { animationSampleRate: 24 } }],
    },
  },
  {
    projectRoot,
    formats: [fbxImport],
    processors: [new FbxAssetProcessor()],
  },
);
await pipeline.pack();
```

`FbxModel` owns shared native geometries, materials, skeleton definitions, skin weights, and animation clips. Each `FbxInstance` owns independent `Node3D` transforms, `Mesh3D` / `DeformedMesh3D` renderables, `SkeletonPose3D` instances, and `AnimationController` playback state. Live instances retain one shared Loader claim on the model until the last instance is destroyed.

## Version and container support matrix

The parser isolates binary node header layout behind an internal `FbxHeaderProfile` seam (32-bit offsets and 13-byte null sentinel for 7.4 vs 64-bit offsets and 25-byte null sentinel for 7.5+) so FBX 7.5+ support can be added cleanly once verified fixtures and semantic tests exist. Versions outside 7.4 are rejected explicitly today.

| Container / version                                   | Status              | Behavior and rationale                                                                                                                                                       |
| ----------------------------------------------------- | ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| FBX 7.4 (`7400`) Binary little-endian                 | Supported           | Primary production target. Full bounded parsing, raw and zlib-compressed property arrays, connections, transforms, geometry, materials, skinning, and sampled animations.    |
| FBX 7.4 (`7400`) ASCII                                | Supported           | Full bounded lexer/parser with line diagnostics, `*N { a: ... }` array normalization, non-finite literal rejection (`NaN`, `Inf`, `-1.#NAN`), and shared normalization path. |
| Cooked `EXOFBX\0\0` v1 (`exofbx`)                     | Supported           | Deterministic 8-byte aligned binary payload produced by `cookFbx` / `FbxAssetProcessor` and decoded directly by `FbxAssetType`.                                              |
| FBX 7.4 Binary big-endian (`bytes[22] === 1`)         | Explicitly rejected | Fails with `FbxError('unsupported')`.                                                                                                                                        |
| FBX 7.5+ (`>= 7500`) Binary or ASCII                  | Explicitly rejected | Header profile seam exists in `fbxAst.ts`, but 7.5+ is not claimed until verified fixtures and timebase checks are added. Fails with `FbxError('unsupported')`.              |
| FBX 7.0-7.3 (`7000`-`7300`) and FBX 6.1 (`< 7000`)    | Explicitly rejected | Fails with `FbxError('unsupported')`. Export as FBX 7.4 (2014/2015) from your DCC.                                                                                           |
| Truncated, out-of-bounds, cyclic, or malformed inputs | Explicitly rejected | Fails with `FbxError('invalid')` or `FbxError('limit')` naming the failing path or line.                                                                                     |

## Feature support matrix

| Area                 | Feature                                                                                                                                                                            | Status                    | Contract and limitations                                                                                                                                                                                                                                                                                                         |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Coordinates & units  | `GlobalSettings` axis system (`UpAxis`, `UpAxisSign`, `FrontAxis`, `FrontAxisSign`, `CoordAxis`, `CoordAxisSign`) and `UnitScaleFactor`                                            | Supported                 | Converted into ExoJS right-handed +Y-up, +Z-forward meters (default FBX centimeters scale by `0.01`).                                                                                                                                                                                                                            |
| Transforms           | `Lcl Translation`, `Lcl Rotation`, `Lcl Scaling`, `PreRotation`, `PostRotation`, `RotationOffset`, `RotationPivot`, `ScalingOffset`, `ScalingPivot`, all 6 `RotationOrder` values  | Supported                 | Evaluates the official Autodesk pivot chain `T * Roff * Rp * Rpre * R * Rpost^-1 * Rp^-1 * Soff * Sp * S * Sp^-1`. Negative scales and reflections are preserved cleanly through matrix decomposition.                                                                                                                           |
| Transforms           | Geometric transforms (`GeometricTranslation`, `GeometricRotation`, `GeometricScaling`)                                                                                             | Supported                 | Applied to mesh geometry and skin inverse bind matrices without leaking onto child nodes; rigid meshes with non-identity geometric offsets receive an internal child wrapper node so sibling children stay unaffected.                                                                                                           |
| Transforms           | `InheritType` (`RrSs` = 0, `RSrs` = 1, `Rrs` = 2)                                                                                                                                  | Partial with diagnostic   | Standard `RSrs` (1) is native. Non-standard `InheritType` values (`RrSs`, `Rrs`) emit `unsupported-inherit-type` diagnostics and fall back to standard TRS inheritance.                                                                                                                                                          |
| Geometry             | Polygons (triangles, quads, concave and convex n-gons)                                                                                                                             | Supported                 | Ear-clipping triangulation via `#math/triangulate` with polygon winding preserved and negative index end-markers decoded.                                                                                                                                                                                                        |
| Geometry             | Layer mapping modes (`ByControlPoint`, `ByPolygonVertex`, `ByPolygon`, `AllSame`) and reference modes (`Direct`, `IndexToDirect`)                                                  | Supported                 | Supported across normals, UV0, UV1, vertex colors, tangents, and material assignments. Multi-material meshes split cleanly into per-material primitives.                                                                                                                                                                         |
| Geometry             | Vertex attributes                                                                                                                                                                  | Supported                 | Packed once into ExoJS's canonical 72-byte interleaved float layout (`position`, `normal`, `uv0`, `color`, `tangent`, `uv1`). Missing normals generate flat triangle normals. UVs apply V-flip (`1 - v`) from FBX bottom-left origin to ExoJS top-left origin.                                                                   |
| Geometry             | Mesh sharing across multiple `Model` nodes                                                                                                                                         | Supported                 | Unskinned meshes referenced by multiple nodes share one `Geometry3D` resource in `FbxModel`.                                                                                                                                                                                                                                     |
| Materials & textures | Phong / Lambert / Blender Principled BSDF properties (`DiffuseColor`, `BaseColor`, `Metallic`, `Roughness`, `ShininessExponent`, `EmissiveColor`, `TransparencyFactor`, `Opacity`) | Supported                 | Mapped to native `PbrMaterial3D` factors. Specular/Phong shininess converts conservatively to perceptual roughness when explicit roughness is absent.                                                                                                                                                                            |
| Materials & textures | Embedded binary textures (`Video.Content`) and safe relative external textures                                                                                                     | Supported                 | Embedded PNG/JPEG/WebP bytes load through native `TextureAssetType` with color/numeric role separation. External paths are sanitized (`sanitizeFbxRelativePath`); absolute, drive-letter, UNC, and `..` traversal paths are skipped with an `external-texture-skipped` diagnostic.                                               |
| Materials & textures | Unsupported material slots (`Bump`, `SpecularColor`, non-packed maps)                                                                                                              | Reported                  | Unmapped texture slots emit `unsupported-material-property` diagnostics rather than failing the import.                                                                                                                                                                                                                          |
| Skinning             | `Deformer` (`Skin` / `Cluster`), 4 or 8 influences per vertex, `Normalize` and `TotalOne` link modes                                                                               | Supported                 | Inverse bind matrices use `Cluster.Transform * M_geom` (falling back to `inv(TransformLink) * meshWorld * M_geom`). Vertices with >8 influences keep the top 8 by weight, renormalize, and emit `skin-influence-truncated`. Unweighted vertices in a skinned mesh bind rigidly to the mesh node with `skin-unweighted-vertices`. |
| Skinning             | `Additive` cluster `LinkMode`                                                                                                                                                      | Explicitly rejected       | Fails with `FbxError('unsupported')` to avoid silent rig corruption.                                                                                                                                                                                                                                                             |
| Morphs / BlendShapes | `Deformer` (`BlendShape` / `BlendShapeChannel`)                                                                                                                                    | Reported (not yet mapped) | Emits `unsupported-deformer` diagnostic and preserves the base mesh and skeleton.                                                                                                                                                                                                                                                |
| Animation            | `AnimationStack`, `AnimationLayer`, `AnimationCurveNode`, `AnimationCurve` (`Constant`, `Linear`, `Cubic` Hermite tangents), `FBX_KTIME_PER_SECOND = 46186158000n`                 | Supported                 | Sampled at a configurable uniform rate (default 30 Hz, configurable via `animationSampleRate`) into `AnimationClip3D` TRS channels with hemisphere-aligned quaternions and pivot-coupled translation evaluation.                                                                                                                 |
| Animation            | Multi-layer blending within one `AnimationStack`                                                                                                                                   | Reported                  | Only the base `AnimationLayer` is evaluated; additional layers emit `unsupported-anim-layer`.                                                                                                                                                                                                                                    |
| Authoring metadata   | Cameras, lights, constraints, NURBS, subdivision metadata                                                                                                                          | Reported                  | Ignored cleanly during scene instantiation; camera and light nodes emit `unsupported-node-attribute` diagnostics when present.                                                                                                                                                                                                   |

## Resource limits and malformed-input handling

Hard admission bounds are exported as the frozen `FBX_LIMITS` object from `@codexo/exojs/fbx`:

| Limit                                  | Value                               |
| -------------------------------------- | ----------------------------------- |
| Raw FBX source bytes                   | 128 MiB                             |
| Decoded numeric and array budget       | 256 MiB                             |
| Single embedded image bytes            | 32 MiB                              |
| Maximum tree / hierarchy nesting depth | 256                                 |
| Total AST nodes                        | 262,144                             |
| Single property array elements         | 4,194,304                           |
| Scene nodes (`Model`)                  | 16,384                              |
| Meshes / materials / textures          | 4,096 each                          |
| Primitives / animation channels        | 16,384 each                         |
| Skins / animations                     | 1,024 each                          |
| Skin joints per skin                   | 256 (max total skin joints: 65,536) |
| Animation samples per channel          | 65,536                              |

All binary offsets, array lengths, compressed sizes, zlib inflation outputs, and ASCII token counts are validated against `FBX_LIMITS` and an active `FbxDecodeBudget` before allocation. Every failure throws `FbxError` with a stable `code` (`'invalid'`, `'unsupported'`, or `'limit'`) and structural `path`.

## Independent oracle qualification and fixtures

Numerical accuracy is validated against `ufbx` (commit `29903ab594e6c569e41ec1bf683aff23a5356116`, dual-licensed MIT OR Unlicense) strictly as an offline test oracle, never as a runtime or build dependency. Compact reference truth (`test/domains/spatial/fbx/fixtures/oracle-reference.json`) records `ufbx` world transforms, triangulated vertex bounds, and evaluated animation poses across 10 verified MIT/Unlicense real DCC FBX 7.4 fixtures in `test/domains/spatial/fbx/fixtures/` (with SHA-256 verification in `manifest.json` and license attribution in `README.md` and `LICENSE-ufbx.txt`):

- Blender 2.79/2.82/2.93/3.0/3.4 binary 7.4 exports covering static transforms (`blender_282_suzanne_and_transform_7400_binary.fbx`), full skeletal skinning and multi-take animation (`blender_279_sausage_7400_binary.fbx`, max animated skinned vertex bound error `3.73e-8` vs `ufbx`), partial skinning (`blender_293_half_skinned_7400_binary.fbx`), multi-material mapping (`blender_293_material_mapping_7400_binary.fbx`), concave n-gon triangulation (`blender_300_ngon_e_7400_binary.fbx`), negative-scale reflections and mirrored normals (`blender_340_mirrored_normals_7400_binary.fbx`), Z-up axis conversion (`blender_340_z_up_7400_binary.fbx`), and embedded PNG textures (`blender_293_embedded_textures_7400_binary.fbx`).
- Maya 7.4 binary and ASCII exports (`maya_cube_7400_binary.fbx`, `maya_cube_7400_ascii.fbx`) verifying binary/ASCII parity and centimeter-to-meter unit conversion, paired with synthetic semantic fixtures covering full Autodesk pivot chains, geometric offset isolation, negative scale decomposition, and explicit big-endian rejection.
- Malformed and adversarial regression tests covering truncated binary headers, overlapping offsets, zlib bomb limits, out-of-range polygon/skin indices, cyclic hierarchies, NaN/Inf ASCII literals, version 7.5/7.3/6.1 rejection, Additive LinkMode rejection, and path traversal filtering.
- Installed consumer and ExoPack qualification verifying Bundler and NodeNext TypeScript declarations, zero core bundle growth, deterministic `exofbx` caching, zero loose fetches when mounted, and WebGL2 browser renders across direct and cooked assets.
