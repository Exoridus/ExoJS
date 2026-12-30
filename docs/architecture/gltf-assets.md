# Native glTF assets

`@codexo/exojs/gltf` adds glTF 2.0 JSON and GLB as an opt-in native asset format. `GltfAssetType` uses the ordinary Loader for the document, external buffers, encoded images and decoded textures. It builds native geometry, PBR materials, skeleton definitions, morph targets and animation sources. A model instance is an ordinary `Node3D` hierarchy whose controller participates in the existing scene animation lifecycle.

The implementation follows the [Khronos glTF 2.0 specification](https://registry.khronos.org/glTF/specs/2.0/glTF-2.0.html), with the explicit feature and resource limits below. It does not import a third-party scene runtime, renderer, asset registry or animation scheduler.

## Load, instantiate and release

```ts
import { Node3D } from '@codexo/exojs/spatial';
import { GltfAssetType } from '@codexo/exojs/gltf';

const scope = app.loader.createScope({ name: 'characters' });
const model = await scope.load({
  type: GltfAssetType,
  source: 'models/wayfarer.glb',
});

const hero = model.instantiate({ name: 'Hero', loop: true });
const companion = model.instantiate({ name: 'Companion', loop: true });
world.addChild(hero, companion);
companion.position.x = 2;
hero.playAnimation('Idle');
companion.playAnimation('Walk');
hero.playAnimation('Run', { fade: 0.25 });
hero.attach('RightHandSocket', new Node3D('held-object'));

// Live instances keep the model resident after the loading scope is gone.
scope.destroy();
hero.destroy();
companion.destroy();
```

In this example, `world` is the application's spatial root. Register it once through `scene.attachComponentRoot(world)`, as the spatial showcase helper does. Use `scene.track(world)` if the scene also owns the root's destruction. A model with clips attaches its native `AnimationController` to the instance during construction. The scene's existing component lifecycle then schedules it. An instance outside a registered component tree can be driven explicitly through the existing `AnimationSystem` for offline evaluation or tests.

Clips do not start automatically. `playAnimation` accepts a source index or unique authored name and ordinary native `AnimationPlayOptions`, including `fade`. `animator` is undefined for a model without clips. Otherwise the familiar controller controls pause, speed, seek, transitions, events and evaluation. `instantiate({ clock: 'fixed' })` selects the native fixed clock; frame is the default. glTF declares no looping policy, so imported clips default to one-shot playback. `instantiate({ loop: true })` configures every default controller state to loop through native state options, without changing shared clip data. Custom controllers can choose looping independently per state.

Direct input is also supported:

```ts
const fromGlb = await scope.load({ type: GltfAssetType, source: glbArrayBuffer });
const fromDocument = await scope.load({
  type: GltfAssetType,
  source: { json: parsedDocument, buffers: [firstBuffer, secondBuffer] },
});
```

Supplied buffers are indexed by the document's buffer table. Missing entries use their authored URI. Direct input has no document locator, so its relative external references resolve from the Loader's normal base path. URL-backed documents resolve references relative to the document before the Loader applies its base path. The parser copies the needed source buffer ranges before native construction, so later caller mutations do not change a loaded model.

Naming `GltfAssetType` directly installs it and its typed dependencies on a fresh Loader; no hidden binary or texture registry bootstrap is required. Applications wanting suffix-based loading can also install an instance on their existing extension's `assets` list.

## Shared resources and independent instances

| Value                 | Owner and behavior                                                                                                                                                                             |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GltfModel`           | Loader-owned reusable resource. Its native geometries, materials, skin weights, skeleton definitions, morph targets and clip data are shared by all instances.                                 |
| Model definitions     | Frozen source relationships, names, scene roots, transforms, material/image descriptions, camera metadata and accessor layouts. They contain no parser `DataView` or source buffer references. |
| `GltfInstance.nodes`  | Independent source-indexed `Node3D` transforms. Source indices remain stable even for nodes outside the selected scene.                                                                        |
| `GltfInstance.meshes` | Independent native `Mesh3D` or `DeformedMesh3D` nodes borrowing the model's resources.                                                                                                         |
| Skeleton poses        | One per source skin per instance, resolving the shared definition against that instance's nodes.                                                                                               |
| Morph weights         | One independent vector per source mesh node, shared by its primitive children. Node weights override mesh defaults.                                                                            |
| Controller and target | Independent playback, transition, layer and channel-binding state. Clip keys remain shared.                                                                                                    |
| Texture dependencies  | Owned by normal Loader claims. Model materials borrow them; destroying a model does not directly destroy a texture another model still uses.                                                   |

Live instances collectively hold one Loader claim on the model and its dependencies. The last instance releases that claim after tearing down its nodes. An ordinary JavaScript reference to the model does not hold a claim. Use `instance.destroy()` or destroy the owning hierarchy to release the instance. `Loader.destroy()` or explicitly calling `model.destroy()` permanently destroys the model and any remaining instances.

Instance destruction attempts all owned cleanup, including source nodes or primitive nodes a caller detached from the hierarchy. A thrown destroy listener does not skip the remaining resources. Model destruction follows the same attempt-all policy. Both are idempotent. Scope cancellation propagates to pending document, buffer and image dependencies; completed dependencies from an ultimately failed load are released by ordinary Loader ownership.

Resource definitions and clip data are immutable by contract. Native geometry and material objects retain their existing editable APIs. Editing a shared material changes all meshes that still borrow it. For an instance-specific finish, clone and own the replacement:

```ts
const mesh = hero.getMesh('Wayfarer', 0);
const original = hero.getMaterial('Teal canvas');
const local = original.clone({ roughnessFactor: 0.25 });
mesh.material = local;

// Later, after the mesh stops using it:
hero.destroy();
local.destroy();
```

The clone owns its material parameters and borrows textures, environment and the shared native shader. The model does not adopt or destroy a caller-created replacement. See [native PBR ownership](spatial-pbr.md) for binding edits and environment lifetimes.

## Lookup and scene selection

An instance accepts `instantiate({ scene: nameOrIndex })`. The default is the document's `scene`, otherwise its first scene. A document with no scenes creates an empty instance root. The full source node index space remains available for binding and inspection, while only the chosen scene's roots are attached to the instance.

Use `instance.getNode(nameOrIndex)` for a transform node, `instance.getMesh(nodeNameOrIndex, primitiveIndex)` for one of its native primitive children, and `instance.getMaterial(materialNameOrIndex)` for a shared PBR material. `model.getMesh(meshNameOrIndex)` returns the shared source mesh resource. Duplicate authored names are valid glTF, but name-based lookup rejects ambiguity; use the original numeric index.

`setMorphWeight(node, target, value)` accepts a target index or an unambiguous `mesh.extras.targetNames` entry. It uses native weight invalidation. Negative and greater-than-one values are supported. A clip targeting the same weights owns those channels when evaluated, so independent facial control should use an appropriate native layer or mask.

Wayfarer's body clips also contain facial weight channels. The [Wayfarer Workshop example](../../examples/spatial/imported-character.ts) uses a masked facial layer so expressions remain active while locomotion continues.

`attach(node, child)` delegates to the ordinary hierarchy. Attaching to a named joint or socket inherits animation without an attachment updater. The child retains its local transform and belongs to that node's destruction lifetime.

## Coordinates and native layout

The loader preserves the [glTF coordinate conventions](https://registry.khronos.org/glTF/specs/2.0/glTF-2.0.html#coordinate-system-and-units): a right-handed world, +Y up, +Z forward and meters. Matrices are column-major. Node matrices compose as `T * R * S`, so scale applies first to a column-vector vertex. Authored matrices are decomposed once into native TRS; non-affine or sheared matrices are rejected. Zero scales and reflected transforms are supported. An animated TRS node must not also carry an authored matrix.

The existing native geometry representation requires an interleaved float layout, so imported attributes are repacked once:

| Offset in bytes | Attribute                          |
| --------------- | ---------------------------------- |
| 0               | Position, three floats             |
| 12              | Normal, three floats               |
| 24              | UV0, two floats                    |
| 32              | Linear vertex color, four floats   |
| 48              | Tangent, four floats at location 5 |
| 64              | UV1, two floats at location 6      |

The stride is 72 bytes. Unsigned 16-bit and 32-bit triangle indices are retained when their topology and normal generation permit; unsigned 8-bit indices are widened because the native index contract supports 16-bit and 32-bit indices. Triangle strips and fans become triangle lists. Sparse values and normalized components are read with their declared semantics. Source component type, normalization, stride, offset, sparse flag and bounds remain available as compact metadata. Parser accessor objects and copied input buffers are not retained by the model after conversion.

For standalone inspection, `readGltfBufferViews(definitions, buffers)` and `new GltfAccessor(definition, views)` expose validated component reads and explicit `copyArray()` or `copyFloat32()` conversion. These utilities borrow their supplied parser buffers. Retaining one is a caller choice; model runtime metadata does not retain one.

Missing base normals produce flat triangles, expanding vertices where needed. Supplied tangents are ignored in that case, as required by glTF. Each morph target receives a flat normal delta derived from its fully applied target positions. Runtime normal deltas then follow the glTF weighted attribute calculation. This interpolated result is not a recomputation of the exact face normal for every arbitrary combination of target weights. Authored normals and target normal deltas are preferable when the asset requires a particular intermediate shading response.

Missing tangents use a zero-W sentinel and the PBR shader's derivative frame. UV1 normal maps and transformed normal-map coordinates also use the selected mapped UV derivatives. This fallback does not generate MikkTSpace tangents. Export tangents for assets whose normal maps depend on that specific basis.

Skinning and morphing use the native GPU deformation path, with morph deltas applied before skinning. Joint transforms include non-joint ancestors. The skinned mesh node's transform is ignored according to glTF; the native effective rendering basis preserves this behavior without requiring that node's transform to be invertible. See [spatial animation and deformation](spatial-animation.md) for matrix equations, conservative bounds, crossfade behavior and picking limits.

## Material extensions

The importer maps `KHR_materials_emissive_strength`, `KHR_materials_ior`, `KHR_materials_specular` and `KHR_materials_clearcoat` to [native PBR factors and maps](spatial-pbr.md#material-layers). Each can be listed in `extensionsRequired` in addition to the core importer capabilities below. They require a lit material. All layer texture infos support UV0, UV1 and `KHR_texture_transform`. Clearcoat normal scale comes from `clearcoatNormalTexture.scale`. The cooker preserves these extensions and retains source images used by layer maps to protect packed channels. Basis clearcoat roughness and volume thickness require green.

The importer and glTF cooker also support required or optional [KHR_materials_transmission](https://github.com/KhronosGroup/glTF/tree/main/extensions/2.0/Khronos/KHR_materials_transmission) and [KHR_materials_volume](https://github.com/KhronosGroup/glTF/tree/main/extensions/2.0/Khronos/KHR_materials_volume). A packed data map can provide transmission in red and thickness in green. Each binding keeps its own transform and sampler. Cooking preserves those image bytes and the material JSON. Mount the cooked GLB and its external image dependencies together in ExoPack. See [transmission and volume](spatial-pbr.md#transmission-and-volume) for layout limits, coverage, screen-space behavior and capture costs.

## Images, color and sampling

Core PNG/JPEG, `EXT_texture_webp`, `KHR_texture_basisu` and ecosystem `EXT_texture_avif` images may use external URIs, base64 data URIs or GLB buffer views. Selected images pass a bounded header preflight before browser decode or Basis transcoding. It verifies the actual format, declared MIME type, dimensions and aggregate RGBA-plus-mip expansion. WebP and AVIF material textures are static. The Loader uses the core PNG/JPEG source when an optional alternate decoder is unavailable. Invalid selected payloads fail with the image path. Required extensions fail if their decoder is unavailable.

`EXT_texture_avif` follows glTF Transform's [texture source contract](https://github.com/donmccurdy/glTF-Transform/blob/b5fa6008ea213cd6acbdbce478920a7a80f3249a/packages/extensions/src/ext-texture-avif/texture-avif.ts). This is an ecosystem extension. Use core PNG/JPEG fallbacks when interoperability with other glTF loaders matters. JPEG XL is a standalone ExoJS texture format and remains outside the glTF importer.

Basis KTX2 uses the Loader's native module worker and compressed-format profile. Required Basis checks worker availability before loading asset dependencies. Optional Basis starts the worker only when a material needs a selected Basis source. A missing Worker API or a confirmed execution denial selects the authored core representation for optional Basis. Required Basis reports how to enable module workers and allow the script in the page policy.

The startup probe listens for policy violations on the Loader's document or worker global scope. A browser that withholds usable policy evidence leaves an opaque startup failure as a diagnostic.

Concurrent requests share a startup attempt. The worker has 10 seconds to acknowledge startup, allowing time to fetch and evaluate the module on a cold load. A missing script, an unresponsive worker or a malformed selected texture fails the import. Startup failure or cancellation of the last startup request releases the worker and allows the same Loader to retry.

The importer accepts Red, Red-Green, RGB and RGBA layouts for ETC1S and UASTC. Red and Red-Green are numeric data. A core texture slot that samples blue requires an RGB or RGBA source. The ETC1S Red-Green second slice supplies green. Supported BC4/BC5 formats retain ETC1S single- or dual-channel compression. Otherwise these layouts use RGBA8. Numeric UASTC uses BC7 or ASTC where available and RGBA8 elsewhere. Color textures preserve sRGB and authored alpha. Basis textures sample their authored mip levels. Export the full chain for textures used with mipmapped samplers.

Color textures use sRGB storage; metallic/roughness, normal and occlusion textures use numeric storage. glTF vertex colors and material factors are linear. The browser is instructed to ignore embedded color-profile conversion, and decoded textures use straight alpha, no premultiplication and no vertical flip. One encoded image used in both color and numeric roles has two native decode identities. Different samplers using the same image and role share a decoded texture.

The narrow Core prerequisite is `TextureAssetOptions.colorSpaceConversion: 'none'`. It preserves sRGB storage for color data while suppressing ICC/browser conversion; it is separate from `textureOptions.colorSpace: 'none'`, which denotes numeric data. Unsupported image-decoder environments fail explicitly. Normal texture loads without this option retain their existing behavior. Compressed texture metadata retains its existing authoritative role.

External images first become bounded native Binary assets, then native Texture assets over those acquired bytes. Models using the same external image under the same admission policy share the Binary resource and the role-specific decode. A separately loaded URL Texture uses its own URL decode identity; it is not the same resource as the glTF path's preflighted direct-byte Texture. There is no separate glTF texture cache.

Each PBR binding preserves independent minification, magnification, S wrap and T wrap settings. Omitted sampler fields use linear mipmapped minification, linear magnification and repeat wrapping. Raster textures request mip generation. UV0 and UV1 are supported, including `KHR_texture_transform` offsets, rotation, scale and coordinate-set overrides. See [spatial PBR](spatial-pbr.md) for channel packing and alpha behavior.

## Mesh compression

Configure one decoder on the Loader's first use of glTF. The default `GltfAssetType` installs none. Required meshopt fails before buffer acquisition if the decoder is absent or unsupported. Optional compression requires an authored fallback. With a decoder installed, the importer skips fallback-only buffers and reports decode errors without retrying another codec. It validates source ranges and budgets decoded bytes before decoding, then uses ordinary accessor, bounds and geometry checks.

Use the native module worker for gameplay streaming. Create one pool per application and reuse it across scopes and loads.

```ts
import { GltfAssetType, MeshoptWorkerPool } from '@codexo/exojs/gltf';

const meshopt = new MeshoptWorkerPool({ workers: 2, maxBytes: 128 * 1024 * 1024 });
const type = new GltfAssetType(meshopt);
const environment = await scope.load({ type, source: 'models/environment.glb' });

// At application teardown, after releasing the scene and its scopes
meshopt.destroy();
```

Workers start on demand. The pool admits up to 64 outstanding models and 16,384 views across one to four workers. Its byte limit covers all compressed snapshots and decoded outputs until each model settles, including queued work. The original GLB, worker heaps, object overhead, textures, geometry and renderer allocations are additional. Overload rejects before copying. Defer the load or reduce the working set. Batches group up to 64 views within 256 KiB of input plus output. A larger view travels alone. When several models are waiting, the pool takes turns dispatching one batch per model. It preserves view order within each result. Only owned buffers transfer. Cancelling a load discards its pending packets and terminates workers executing its packets. Other loads continue. A subsequent load can start replacements.

The installed ESM entry resolves the sibling `meshopt.worker.js` as a module. With a bundler that does not copy worker URLs, serve the packaged `dist/esm/spatial/gltf/meshopt/meshopt.worker.js` as JavaScript and pass `workerUrl: new URL('/meshopt.worker.js', location.href)`. Allow the worker origin in `worker-src`. Missing worker support, policy failures, startup or decode timeouts and malformed data reject the load. There is no inline retry.

Use [StreamingBudget](../../src/assets/StreamingBudget.ts) for scene admission. Begin the reservation before loading, commit before activation, finish in a finally block and release residency after retirement. Include post-decode geometry and upload costs. Worker decoding does not move accessor conversion, material creation or the first draw off the main thread.

Servers and loading screens can explicitly run the same algorithm inline with `new GltfAssetType(new NativeMeshoptDecoder())` from `@codexo/exojs/gltf`. Existing application-supplied `GltfMeshoptDecoder` implementations still work. Implementing the optional `decodeGltfBuffersAsync` method opts into ordered, all-or-nothing batches.

### Native buffer views

The native decoder follows [EXT_meshopt_compression](https://github.com/KhronosGroup/glTF/blob/main/extensions/2.0/Vendor/EXT_meshopt_compression/README.md) and experimental [KHR_meshopt_compression](https://github.com/KhronosGroup/glTF/blob/3e9dfff91d52cd79fa0169e8453b7fdaca663fd8/extensions/2.0/Khronos/KHR_meshopt_compression/README.md). Its reference is the MIT-licensed [meshoptimizer v1.1.1](https://github.com/zeux/meshoptimizer/tree/b22872835dbabc56a6e4a366ea9917f62b7daf1a) by Arseny Kapoulkine. Tests use the independent compiled decoder in the pinned development package.

| Mode       | EXT header | KHR header           | Decoded stride in bytes         | Filters                                                                                                    |
| ---------- | ---------- | -------------------- | ------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| ATTRIBUTES | v0 `0xa0`  | v0 `0xa0`, v1 `0xa1` | 4 through 256 in multiples of 4 | NONE or EXPONENTIAL at any allowed stride, OCTAHEDRAL at 4 or 8, QUATERNION at 8, KHR-only COLOR at 4 or 8 |
| TRIANGLES  | v1 `0xe1`  | v1 `0xe1`            | 2 or 4                          | NONE only, index count divisible by 3                                                                      |
| INDICES    | v1 `0xd1`  | v1 `0xd1`            | 2 or 4                          | NONE only                                                                                                  |

An omitted filter means NONE. The native profile requires zero-filled attribute tail padding and unused group selector bits for both versions, as emitted by the reference encoder. Other combinations, legacy v0 indices and future headers are unsupported. Attribute stride here describes the compressed extension's decoded records. Core glTF still limits a declared parent stride to 252. Filtered KHR views with real fallback data may use authored fallback bounds. Normalized filters allow one unit of rounding variation across implementations. EXPONENTIAL is exact. The bitstreams have no checksum, so structurally valid byte changes can decode to different values.

Direct `decodeGltfBufferAsync(count, stride, source, mode, filter, signal?)` calls accept the union of the two profiles. The importer enforces the declared extension. Keep the input slice unchanged until settlement. Each call returns an independent little-endian `Uint8Array`. The inline decoder runs on the calling thread and yields between large chunks when given an abort signal. Small views run synchronously before promise settlement. The Loader checks cancellation around batch dispatch and individual calls, including for five-argument external adapters that ignore the optional signal.

The [offline cooker](exopack-pipeline.md) keeps its own encoder, validation decoder and simplifier. It can emit EXT v0 ATTRIBUTES or v1 INDICES when smaller, and accepts existing KHR input only with `experimental: true`. Choosing a runtime decoder leaves the asset bytes unchanged.

## Validation and admission limits

Malformed input fails with a source path and an invalid, unsupported or limit diagnostic. Native acquisition and image-decoder failures retain their native Loader error wrapping. The parser checks required extensions before acquiring dependencies. It validates safe integer arithmetic, accessor byte ranges, strides and component alignment; matrix column padding; sparse indices; finite values and declared min/max; triangle and joint indices; influence sums; hierarchy cycles and parent ownership; inverse bind matrices; strictly increasing nonnegative timestamps; sampler/output shapes; and quaternion keys.

Hard limits are exposed as the frozen `GLTF_LIMITS` object:

| Limit                                              | Value       |
| -------------------------------------------------- | ----------- |
| JSON source                                        | 32 MiB      |
| Aggregate declared buffer data                     | 256 MiB     |
| Accounted decoded numeric data and image expansion | 256 MiB     |
| One encoded image                                  | 32 MiB      |
| Image width or height                              | 16,384      |
| Accessors / buffer views / nodes                   | 16,384 each |
| Elements in one accessor                           | 3,145,728   |
| Buffers / scenes                                   | 256 each    |
| Hierarchy depth                                    | 256         |
| Meshes / materials / textures / images / samplers  | 4,096 each  |
| Source primitives / expanded instance primitives   | 16,384 each |
| Skins / animations                                 | 1,024 each  |
| Aggregate skin joints                              | 65,536      |
| Animation channels                                 | 16,384      |
| Morph targets in one mesh                          | 64          |

The expanded primitive limit counts every source node's mesh references before any instance allocates native primitive nodes. Reusing one small mesh many times cannot multiply the instance beyond this cap. Structural counts and numeric budgets are admission policy, not a byte-exact bound on total JavaScript heap, browser decoder internals, GPU storage or application-created instance count. Backend texture and rendering limits still apply.

The main document stream is bounded before concatenation. External buffer streams are bounded by their declared `byteLength`; oversized trailing network data is rejected. External image streams are bounded by the smaller of the per-image cap and remaining aggregate budget. Images are acquired and charged sequentially, so parallel acquisitions cannot independently spend the same remaining budget. All distinct image-role expansion is charged before browser decoding begins.

These downloads use the existing `BinaryAssetType` with its optional `maxBytes`. The limit must be a nonnegative safe integer. It is checked while reading responses and again for cached, container and direct inputs. Exceeding it cancels the stream. The admission limit participates in source and resource identity, preventing a resident, cached or in-flight request with a different limit from bypassing the stricter read. Requests with different limits may therefore acquire the same URL separately. Omitting `maxBytes` preserves ordinary unrestricted Binary behavior.

## Instancing, finishes and authored lighting

The [Duet showroom](../../examples/spatial/radio-showroom.ts) ([open in Playground](https://exoridus.github.io/ExoJS/next/playground/?example=spatial/radio-showroom)) loads one GLB. The two radio cases can have different finishes, while each grille remains a GPU population. With a loaded radio model, a spatial root and the view's environment:

```ts
const left = model.instantiate({ environment });
const right = model.instantiate({ environment });
world.addChild(left, right);
left.position.x = -2.45;
right.position.x = 2.45;
left.selectVariant('Iris');
right.selectVariant('Lagoon');
console.log(model.variants, left.selectedVariant, left.instancedMeshes[0]?.activeCount);
left.resetVariant();
```

All three extensions work as optional or required declarations. The glTF cooker preserves their JSON and repacks referenced accessors, including with meshopt. Mount the resulting ExoPack and load its original logical key normally. As for other glTF assets, a model with unsupported optional properties can load with diagnostics but be rejected for conversion. Use a copy recipe when the source bytes must stay intact.

- [EXT_mesh_gpu_instancing](https://github.com/KhronosGroup/glTF/tree/main/extensions/2.0/Vendor/EXT_mesh_gpu_instancing) creates one native batch per rigid primitive with local slots in accessor order. Use `instance.getInstancedMesh(node, primitive)` or `instance.instancedMeshes`. The node transform multiplies each local TRS. Native culling, reflected winding and transparent sorting still apply. Mixed winding can split draws. Custom underscore attributes contribute to count validation and produce diagnostics, without shader bindings. A morph population falls back to individual deformed meshes sharing geometry and weights in `instance.meshes` (16,384 expanded primitives per model). `getMesh` returns the first copy. Export separate skeleton nodes for skinned meshes because skinning discards the mesh transform. The decode budget charges 40 bytes per transform plus 256 bytes per primitive slot.
- [KHR_materials_variants](https://github.com/KhronosGroup/glTF/tree/main/extensions/2.0/Khronos/KHR_materials_variants) uses source indices. Inspect `model.variants` and `primitive.source.variantMaterials`. Select by index or unique name. An unmapped choice on a participating primitive restores its default. Selection replaces any local override on those primitives. The caller still owns any replacement it created. Imported materials and textures remain shared. Select on separate model instances for different finishes, as all slots of one primitive share a material.
- [KHR_lights_punctual](https://github.com/KhronosGroup/glTF/tree/main/extensions/2.0/Khronos/KHR_lights_punctual) stores definitions in `model.lights`. Each selected-scene reference creates its own `instance.lights[i].light` following the node. Omit `environment` to inspect without registering. Passing it adds lights to `environment.punctualLights` until destruction. Application sun and ambient contributions remain active unless explicitly disabled. Built-in shaders use linear RGB, lux for directional lights, candela and inverse-square attenuation for point and spot, optional range cutoff and spot half-angles in radians. A world unit represents a meter. These unshadowed lights share `environment.maxPointLights` with point and effect lights (8 to 4096, default 256). Instantiation checks the combined count before registering any lights. Only visible, live nodes participate in automatic list or cluster selection. Custom shaders using only the legacy uniform block must supply their own lighting.

## Supported and explicit unsupported features

| Feature                                 | Behavior                                                                                                                                                                         |
| --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| glTF 2.0 JSON and GLB 2                 | Supported, including external, data-URI and embedded resources. Unknown GLB chunks are ignored after structural validation.                                                      |
| Triangle lists, strips and fans         | Supported through native triangle geometry. Points and lines are rejected.                                                                                                       |
| Metallic-roughness materials            | All five core texture roles, factors, alpha modes, alpha cutoff and double-sided state are supported.                                                                            |
| Required extensions                     | Unlit, texture transform, mesh quantization, Basis KTX2, static WebP, EXT meshopt, ecosystem AVIF and experimental KHR meshopt are recognized. Decoder availability is checked.  |
| Optional unknown extensions             | The Loader reports the ignored extension. It can only render the remaining core data. Always review the result.                                                                  |
| Skinning                                | Four or eight influences, independent poses, shared inverse binds and joint attachments. Higher influence sets are rejected.                                                     |
| Morphs                                  | Position, normal and tangent deltas. Unsupported UV, color or custom target semantics are rejected.                                                                              |
| Animation                               | Translation, rotation, scale and morph weights; STEP, LINEAR and CUBICSPLINE. Channels without a target node are reported and ignored.                                           |
| Cameras                                 | Validated projection and node-reference metadata is retained. The model does not instantiate or select an application camera; referenced cameras produce an explicit diagnostic. |
| Compression and alternate image formats | Basis KTX2, static WebP, ecosystem AVIF and opt-in EXT/KHR meshopt. Required Draco and unrecognized extensions fail. Optional unsupported extensions can use authored core data. |
| Additional material extensions          | Sheen, anisotropy, iridescence and other unsupported required extensions fail. Optional use retains only the core fallback.                                                      |

Animation layer masks must treat all four quaternion components equally. Additive quaternion layers are rejected by `createSpatialAnimationController`; native numeric additive layers may exclude rotations. Crossfade quaternion contributions are aligned and normalized, while each clip's LINEAR quaternion interpolation uses shortest-arc spherical interpolation. These are distinct operations. Imported model controllers use that validated native factory.

## Review an export before shipping

Typed imports check the container, tables and extension declarations to discover names. They do not test playback, image decoders or rendering. After loading a production asset, inspect `model.diagnostics` before instantiation. The first affected material or node is named when available. A successful load can still change the appearance or omit animation.

```ts
console.table(model.diagnostics);
const losses = model.diagnostics.filter(item => item.code === 'optional-extension' || item.code === 'ignored-channel');
if (losses.length > 0) {
  throw new Error(losses.map(item => `${item.path} - ${item.message}`).join('\n'));
}
```

This example treats ignored features as a review failure. A `decoder-fallback` identifies an alternate image or mesh stream that was skipped in favor of core data. Review `unused-attribute` and `camera-metadata` separately. No diagnostic guarantees pixel equivalence.

| Export feature                                                                                                       | Runtime when optional                                                                                                                | Before shipping                                                                                                               |
| -------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------- |
| [KHR_animation_pointer](https://github.com/KhronosGroup/glTF/tree/main/extensions/2.0/Khronos/KHR_animation_pointer) | Skips the channel and reports its pointer. Core tracks, clip indices and duration remain. A pointer-only clip has no playable paths. | Bake supported motion into node transforms or morph weights. Pointer syntax is checked, target properties are never resolved. |
| KHR_draco_mesh_compression                                                                                           | Reads only uncompressed core accessors.                                                                                              | Disable Draco or export meshopt and install a decoder.                                                                        |

Both extensions fail when required. The opt-in `gltf` processor refuses to repack unsupported extensions even when optional. Use the default `copy` processor for byte preservation. Copying does not add runtime capabilities. Cooking accepts the recognized runtime extensions above with these restrictions. Enable `experimental: true` for AVIF or KHR meshopt. Use one meshopt family per cook and supply uncompressed input or required compression. Repacking optional meshopt would discard fallback data. Optional compressed views need actual fallback buffers even on decoder-equipped clients. Alternate textures need a core image or a required image extension.

For separate Blender exports, keep the on-disk filenames unchanged. A relative URI such as `W%C3%BCrfel%201.bin` resolves to the local dependency and mounted pack key `Würfel 1.bin`. Use literal path separators and relative directory segments. Avoid percent signs, query strings and fragments in local filenames.

## Typed imports

The optional Node-safe `@codexo/exojs/gltf/formats` entry exports `gltfImport` and the shared `gltfFormat`. Its stable id is `spatial-gltf`, matching the runtime type. Register it with the existing build plugin:

```ts
import { exojs } from '@codexo/exojs-build';
import { gltfImport } from '@codexo/exojs/gltf/formats';
import { defineConfig } from 'vite';

export default defineConfig({ plugins: exojs({ assetTypes: [gltfImport] }) });
```

```ts
import character from '../public/models/wayfarer.glb';

const model = await scene.loader.load(character);
const actor = model.instantiate();
actor.playAnimation('Walk');
actor.getNode('RightHandSocket');
actor.setMorphWeight('Wayfarer', 'Smile', 0.5);
```

The generated descriptor narrows model/instance helpers to unique authored node, mesh, material, animation, scene and morph-target names. Numeric indices remain available. Duplicate names are omitted from generated name unions. Analysis only extracts metadata; it does not fetch external resources, decode images or initialize the renderer. Runtime loading still performs complete validation.

The build plugin keeps multi-file relative references under its asset root and generates adjacent declarations. Enable `allowArbitraryExtensions`; use the existing `exo assets types` command or build plugin declaration check for generated-type freshness. See the [build package's typed-import documentation](../../packages/exojs-build/GUIDE.md#typed-asset-imports).

## Fixtures and qualification

The parser tests use six byte-exact fixtures from the maintained Khronos glTF Sample Assets repository, pinned to commit `e124e8d8d7330a5372bc2b4d00d39a4a9d7997ea`. Original Git blob hashes are checked by tests. [Fixture attribution and complete licenses](../../packages/exojs-spatial/test/gltf/fixtures/README.md) identify Triangle, SimpleSkin, SimpleMorph, SimpleSparseAccessor, BoxInterleaved and AnimatedMorphCube.

An additional integration test loads the original BoxTextured document, external binary and PNG from the public demo assets through actual native Loader dependencies. It verifies byte acquisition, image preflight, decode options, sampler settings, sharing and last-owner release. Its browser image decoder is mocked in the unit environment; this test alone is not image rasterization evidence.

The Wayfarer integration test uses the actual Blender-exported GLB with 24 joints, five primitives, four clips, named facial targets and a hand socket. It verifies native loading, independent animation and morph state, resource sharing, crossfades, attachment motion and cleanup. The [authoring and independent Khronos-validator workflow](../../scripts/spatial-content/README.md) records exporter versions, source provenance, licenses and validator diagnostics. Numerical tests and official format validation complement backend rendering tests; they do not prove GPU execution by themselves.

The Native Asset Gallery loads BoxTextured, SimpleSkin, SimpleMorph and Wayfarer from separate native Loader scopes. Its inspector changes shared roughness, switches materials, duplicates independent animated instances and unloads/reloads one exhibit while the others remain resident. It uses the existing spatial showcase, native widgets and native renderer. The gallery's HDR target requires renderable and filterable RGBA16F support.
