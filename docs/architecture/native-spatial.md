# Native spatial production architecture

This document records the implemented architecture. The public guide is [`native-spatial.mdx`](../../site/src/content/guide/rendering/native-spatial.mdx), the executable examples are in [`examples/spatial`](../../examples/spatial), and the reproducible qualification procedure is [`docs/qualification/spatial.md`](../qualification/spatial.md). Research code remains in its original branches; it is not an engine runtime dependency.

## Decisions and boundaries

| Concern                       | Implemented decision                                                                                                                            | Reason and consequence                                                                                                                                                                                                    |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Package                       | Optional `@codexo/exojs/spatial`, implemented in the private workspace module `packages/exojs-spatial` and shipped in the existing Core package | Matches native physics, lighting and VFX packaging. Importing ordinary Core does not import the spatial entry or its shaders.                                                                                             |
| Dimensionality                | Dedicated `Node3D`, `Transform3D`, `Camera3D`, `Mesh3D` and `Sprite3D`; existing 2D names and aliases remain                                    | No optional Z, universal transform, automatic promotion or widened 2D GPU record. Runtime admission guards cover untyped JavaScript callers.                                                                              |
| Application and scene         | Existing `Application`, `Scene`, systems, Loader and native UI                                                                                  | Spatial rendering adds a world root and a native view, not another application loop or scene runtime.                                                                                                                     |
| Components                    | Dimension-neutral structural component-owner contracts; `Component` retains its existing default 2D owner type                                  | A spatial component opts into `Component<Node3D>`. An explicitly attached spatial component root participates in existing scene scheduling and queries. The optional root map is absent from ordinary 2D scene instances. |
| Rendering                     | Existing WebGL2/WebGPU backend, device, command/pass coordination, texture resources, color helpers and output transform                        | No embedded engine, extra GPU device, context or canvas. Three.js is only an optional external benchmark reference.                                                                                                       |
| Geometry                      | Indexed spatial position, normal, UV and color layout, plus declared custom float attributes                                                    | Spatial meshes do not use 2D vertex layouts or painter-order semantics. Ordinary nodes and data-oriented populations share the native execution paths.                                                                    |
| GPU population                | Persistent camera-independent 96-byte instance records and compact view-dependent slot streams                                                  | Static camera movement does not upload world transforms. Renderer-level global sort scratch is allocated only when sorting is required.                                                                                   |
| Backend strategy              | WebGL2 floating-point texture storage; WebGPU storage buffers and aligned draw controls                                                         | The portable contract does not require identical backend implementations. Both paths support precise dirty records.                                                                                                       |
| Transparency                  | Opaque/cutout depth writes, globally sorted transparency, optional approximate weighted blended OIT                                             | Sorted objects cannot exactly order every intersecting surface. WBOIT is explicitly approximate, with capability-dependent reported fallbacks.                                                                            |
| Lighting                      | Hemisphere ambient, one directional light, point and punctual lights, emissive/specular surfaces, distance fog, one filtered sun shadow map     | A coherent initial spatial material model. Existing 2D lighting retains its dimensional meaning. No claim of full PBR, image-based lighting or cascaded shadows.                                                          |
| Cross-dimensional composition | Native textures and render textures, explicit views and coordinate conversion                                                                   | 3D beneath 2D UI, embedded previews, multiple views and 2D content on spatial surfaces share native resources.                                                                                                            |
| Physics and VFX               | Explicit XY/XZ/YZ adapters and borrowed native field/texture resources                                                                          | Existing 2D simulation is presented in a spatial plane. This is not a new 3D physics or volumetric fluid solver.                                                                                                          |

## Scene, transformation and numerical contracts

`Node3D` uses an intrusive child hierarchy, direct parenting of renderable nodes, lazy transform propagation and hierarchical change epochs. Moving a parent invalidates the affected world transforms. Reparenting keeps the local pose; callers that need a preserved world pose explicitly convert through the new parent's inverse. Mixed 2D/3D parenting is rejected before either hierarchy changes.

`Transform3D` contains position, quaternion rotation, scale and origin. It has no shared storage or conversion relationship with `Transform2D`. The CPU math uses double-precision matrix coefficients; GPU instance data uses validated finite float values. GPU float limits still apply to extreme world coordinates. A numerically representable CPU result is not a promise that an equally extreme GPU scene is useful.

The spatial convention is right-handed, with +Y up and a camera looking along local -Z. Spatial rotations are radians. The matrix API is column-major. Perspective/orthographic projection and frustum extraction use the selected backend's depth interval: WebGL2 `[-1, 1]`, WebGPU `[0, 1]`. Viewports and input conversions use explicit surface dimensions. Camera world-to-screen conversion reports clipping separately from the computed output coordinates.

The math tests use analytic references independent of the implementation: composition and inversion, nonuniform scaling/reflection, singular rejection, ray/plane/triangle/sphere intersections, nested hierarchy movement, camera projection/unprojection and backend frustum boundaries. Scaled intersection algorithms avoid intermediate overflow/underflow for finite extreme inputs. Singular inversion rejects atomically. Camera aiming and orbiting account for the actual optical origin, including nonzero transform origins and parents.

Numerical shortcuts follow their storage domain. Validated Float32 geometry positions and packed instance basis coefficients can be squared in double precision without overflow or underflow. Geometry bounds accumulate the largest squared radius and take one outward-rounded square root; instance bounds retain a conservative Frobenius envelope. These rules do not apply to arbitrary Float64 `Matrix4` or vector inputs. Public extreme-range distance, intersection and normalization behavior remains independently qualified.

## Resource ownership

| Resource or relationship                                | Owner and disposal behavior                                                                                                                                                                                                   |
| ------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Node hierarchy                                          | Parent owns child hierarchy and components. Destroy is idempotent and preserves teardown progress when a callback throws.                                                                                                     |
| Explicit mesh geometry and material                     | Borrowed. Destroy the shared resource only after its consumers are finished.                                                                                                                                                  |
| Implicit mesh/sprite default material                   | Owned by that node. Replacing it releases that original owned material; a supplied replacement is borrowed.                                                                                                                   |
| Texture, texture region, spritesheet and render texture | Existing native ownership rules. Spatial use borrows the resource and observes changes/disposal.                                                                                                                              |
| Spatial shader                                          | Caller-owned, shared immutable shader identity. Explicit destruction invalidates native program/module/pipeline caches and borrowing material state. Destroying a material does not destroy another material's shared shader. |
| Native geometry/instance copies                         | Each `SpatialRenderer` owns and accounts for its copies, and subscribes to source disposal. Multiple renderer owners may use the same source.                                                                                 |
| `SpatialView` defaults                                  | Owns its default camera, depth render target and display. A supplied camera or target remains borrowed.                                                                                                                       |
| Scene component root                                    | `attachComponentRoot` borrows; `scene.track(root)` supplies explicit scene lifetime ownership.                                                                                                                                |
| Prefab instances                                        | Own independent node hierarchies and borrow shared prefab resources. The asset scope must outlive the instances.                                                                                                              |
| Planar physics and field adapters                       | Borrow their bodies, nodes, fields and materials. They do not construct, step or destroy another simulation runtime.                                                                                                          |

Source disposal releases retained frame selections as well as native GPU objects, so an old frame does not keep a destroyed large population alive. Texture-table entries use live references and reusable slots. Dynamic texture dimensions, whole-texture regions, explicit atlas frames, source flips and native ping-pong field handles have separate update paths; none is silently treated as an immutable upload.

## Adaptive rigid geometry

See [optional streaming admission](exopack-streaming-budget.md) for shared texture and geometry limits, ownership and timing.

For static opaque triangle meshes, pass a standard 48-byte `Geometry3D` to
`cookGeometryLods` from `@codexo/exojs-build` in a build script. This is opt-in.
The glTF processor does not infer eligibility or rewrite animated models.

```ts
const levels = await cookGeometryLods('district/roof', geometry, { ratios: [0.5, 0.125] });
await writeAssetPack(
  'district.exopack',
  levels.map(level => level.asset),
);
```

Level zero preserves the original. Each subsequent level uses the original
positions, normals, UVs and linear colors for attribute-aware simplification.
Open borders stay locked. If simplification removes an entire index-connected
component, the cooker restores its original triangles. Inspect small features
on connected surfaces separately. A target that cannot reduce the triangle count adds
no level. Optional `quantizeColors` rounds normalized color channels on reduced
levels to an 8-bit grid. This can improve compression and leaves the GPU
layout unchanged. Keep it off for precision-sensitive colors. Positions are
never rounded independently across tiles.

Each `<key>.<level>.geometry3d.json` entry contains a complete native asset.
Its index options include `radius` and `error` in local units. Use
`AssetPack.read` on the coarsest available entry first, check size and memory
budgets before each refinement, and decode with `SpatialGeometryAssetType.fromJSON`.
Keep the current geometry alive until its replacement has loaded successfully.
Limit decoded geometry and in-flight work separately from the pack block cache.

Import `GeometryLod` from `@codexo/exojs/spatial`. Create one selector
per object and view. Supply the errors in ascending
level order and the original radius. Before rendering, pass the camera, world
matrix, viewport pixel height and pixel tolerance to `select`. Set
`mesh.geometry` to the corresponding resident geometry. The projection bounds
the supplied estimate over the transformed sphere. Simplifier error is an
estimate, so check silhouettes and shading at the intended resolution.
Coarsening requires 20% headroom. Near-plane intersections select level zero.

Exact picking and shadows follow the selected triangles. Use independent
collision shapes and retain full detail for stable triangle IDs, skinned or
morphed meshes, custom layouts and transparency. A shared mesh has one
geometry across views. Choose the finest requested level for shared views.
For a rigid instance group, enclose all instances in the local radius and
switch visibility between fixed-geometry populations. See
[The Solar Foundry](../../examples/spatial/adaptive-geometry.ts) and
[Terraced Gardens](../../examples/spatial/geometry-districts.ts).

Solar Foundry loads an automatically cooked ring. To reproduce the fixture,
pass `createTorus3D(2.4, 0.12, 128, 48)` to `cookGeometryLods` with key
`ring` and ratios `[0.25, 1 / 12]`. Encode the resulting assets with
`encodeAssetPack` and `{ blockSize: 327680 }`. This keeps the three levels in
disjoint blocks for coarse-first reads. The immutable filename includes
the SHA-256 digest of the resulting bytes. The example retains all three
complete levels within 1 MiB of typed arrays. Its 256 KiB block cache,
temporary JSON data and GPU resources have separate lifetimes.

## Preparation and execution

`SpatialView` shares `SpatialPreparation` for the same world root. Automatic retained preparation keeps node membership, mesh entries, compatible groups and sampler slots across frames. Local changes visit the affected hierarchy branches; unchanged branches retain their compiled rows. Parent motion reconciles descendant world matrices without regrouping unchanged appearance. Structural changes reconcile membership, and a move within one prepared root preserves the mesh's slot when its group remains compatible. Ordinary `Mesh3D` and `Sprite3D` parents need no additional wrapper.

Explicit populations distinguish a pending full matrix edit from a position-only edit. `setPositionFast` retains synchronized linear rows, radius and winding when the standard world provider and its revision remain valid. A later translation never demotes an earlier full edit. Geometry changes, new or recycled instances and hierarchy changes rebuild the required data. A custom world provider conservatively disables this reuse until a complete standard world synchronization. `setMatrix` remains a full edit so dense changing matrices do not pay a component-comparison pass. World arithmetic retains its existing signed-zero and finite-storage validation behavior.

If world synchronization rejects an overflowing instance, successfully completed dirty entries are removed from the pending queue before the exception escapes. Correcting the failed value and editing other slots then preserves one pending entry per slot; a retry cannot silently lose a new edit through queue overflow.

Views of the same root also share native render resources when backend and execution options match. Independent roots retain independent renderer lifetimes. After a changed preparation, that root's renderer releases GPU copies of populations no longer in the prepared scene, including detached populations that remain alive on the CPU. Destroying the final compatible view releases its native renderer without destroying borrowed roots, cameras or explicit populations. Direct `SpatialRenderer` users retain explicit `disposeLayer` control over their own multi-scene cache.

Each preparation keeps its own revision cursor, including overlapping roots. Repeated mutations can coalesce until an observable read/preparation boundary. Public transform reads still reconcile immediately. Structural observers, resource destruction and reentrant callbacks remain correctness boundaries. Shared geometry and material observers use indexed signals so constructing or destroying many borrowers does not repeatedly scan a growing observer list.

Preparation resolves geometry/material/pass compatibility and texture-table grouping before the renderer's draw loop. Two views do not independently rebuild unchanged scene-node populations. Each CPU camera owns a retained selection, invalidated by its camera contract, population data, visibility policy or frustum planes. Light selections use the light frustum independently of main-camera visibility. This sharing does not imply that changed camera culling, transparent sorting or draw submission are free.

Ordinary compiled meshes allocate stable slots before writing their complete prepared records. Appearance-only edits preserve unchanged affine rows and bounds for the default matrix providers; custom world or render matrix providers retain conservative refresh behavior. Public instance allocation keeps its validation and initialization contract.

Selections without culling, shadow filtering or sorted transparency depend on membership and visibility policy rather than every data or camera change. World and material records still reconcile before reuse. Winding runs track selection order and cached determinant signs separately from other record changes. Each instance retains one winding byte, with no additional node or resource ownership.

The main stages are:

1. Prepare changed hierarchy/resources and persistent populations.
2. Update the camera, frustum and environment; upload only changed world records.
3. Build shadow selections independently of main-camera visibility, then render
   the configured directional shadow region.
4. Cull and submit opaque/cutout geometry with depth testing and writes.
5. Submit globally sorted transparency, or the supported weighted path and its
   composition pass, with depth rejection against opaque geometry.
6. Present the native render texture through ordinary 2D composition, native UI
   and the application's existing output transform.

World instances are 96 bytes: three affine basis columns with translation, then color, UV rectangle and appearance/selection data. Camera-facing billboard roll is quantized in unused flag bits, preserving the record width. Fixed sprites use their full quaternion transform. The CPU raycaster follows the same billboard orientation and roll convention as the shaders.

WebGL2 allocates texture storage in padded rows of 64 records, including tiny or non-aligned capacities. Uploads use partial first/last rows and contiguous whole rows. WebGPU uploads corresponding storage-buffer ranges. Native dirty tracking drains at most 256 reusable range structs per batch, retaining unreturned bitmap bits for the next batch. It joins gaps of at most 32 records to limit densely scattered API calls; more distant sparse edits remain separate beyond the first batch. This simple crossover policy comes from measured API costs and remains subject to physical-adapter qualification. The generic tracker's original `consume` operation retains its covering-span behavior. Multiple renderer owners detect consumed dirty epochs and perform a full synchronization when required for correctness, including after a failed partial upload.

The renderer retains the existing 96-byte Float32 record layout; its affine transform occupies 48 bytes. Isolated transform-only ranges upload those first 48 bytes on both backends. Appearance changes upload the full record. Dense ranges stay contiguous full-record transfers to avoid one API call per object. Separate record, membership and appearance revisions avoid uploading unchanged records on removal and avoid revalidating sampler indices during transform-only frames. Another renderer consuming dirty ranges still forces the required full synchronization; the optimization does not weaken multi-owner correctness.

Bounds use the finite Float32 affine data with a conservative outward-rounded Frobenius norm. WebGL2 establishes unpack state once per changed population before uploading its ranges. WebGPU can reuse consecutive equal texture resolutions within one table preparation, copying the borrowed native handles immediately. Later calls still resolve live content and sampler state. A changed handle or mask invalidates the stored bind group immediately, so a later binding exception cannot preserve a stale group for a retry.

Large populations lazily acquire one contiguous-slot cluster tree. Each leaf covers 64 slots; conservative sphere bounds refit into a binary AABB hierarchy. A query tests surviving leaf instances exactly and retains stable slot order. Heavy first-view mutation uses a linear scan; unchanged or sparse populations can reuse/refit the hierarchy. Spatially adjacent slot assignment improves rejection. Randomly interleaved objects and fully visible populations need not benefit. The index is not a second scene graph or a maintained picking tree.

Both implementations retain instance and ordering buffers, stable slot IDs, selection arrays and draw controls. Capacity growth is explicit. They do not recreate instance buffers each frame or synchronously read the GPU. Steady state is allocation-bounded, not claimed allocation-free: per-view descriptors, closures and pipeline-key strings still exist and are measured separately.

## Optional GPU execution

Import `gpuSpatialVisibility` from `@codexo/exojs/spatial` and supply it through `SpatialViewOptions.gpuVisibility` or `SpatialRenderer` options. The ordinary spatial entry does not include its compute shader or executor. The application still chooses its backend normally; WebGL2 uses the optimized CPU path. The provider creates no device, context, asynchronous startup phase or separate application runtime. Renderer ownership releases all provider buffers on source disposal, renderer disposal and device loss.

`InstancedMesh3D.visibility` selects `auto`, `cpu` or `gpu`. A request for GPU execution remains conditional on the supplied provider, native limits and valid ordering semantics. Automatic admission defaults to 4,096 active instances per explicit population or compiled compatible group, only when a provider is supplied. An explicit `visibility: 'gpu'` request bypasses the count threshold but still obeys provider, native-limit and ordering/material checks. The configurable threshold is an admission policy, not a measured hardware crossover.

The compute pass consumes the same persistent affine/appearance records plus aligned active-membership bytes. It writes four slot regions and indexed indirect arguments for regular/reflected main and shadow draws. Stable slot identities survive compaction. Reflection classification normalizes affine columns before evaluating orientation. Conservative frustum math handles shear, nonuniform scaling, infinite far planes and float rounding. Reset and compaction dispatches are batched; compatible unchanged selections reuse device output. Selection validity commits only after successful compute submission, so abandoning preparation cannot publish a nonexistent indirect result.

Opaque, alpha-tested and valid weighted transparency can use indirect draws. Conventionally sorted transparency, weighted-to-sorted fallback and every non-null custom `SpatialShader` use CPU selection. Compaction never substitutes for required back-to-front ordering. Atomic compaction does not preserve opaque slot order: exactly coplanar depth ties can choose a different winner, and floating-point weighted accumulation can vary with order. Applications requiring a specific tie winner should avoid coplanar overlap or select CPU execution. Main/shadow output is reused only when its respective camera/light, geometry, material, membership and record contracts match. Ordinary rendering performs no CPU readback. `visibilityCounts: 'gpu-pending'` explicitly excludes device-only populations from CPU visible/culled totals; indirect instance-count arguments remain device-resident.

## Renderer SDK and depth corrections

Spatial execution uses narrowly scoped native contracts: pending-work flush, depth-pass ownership, resource accounting, depth attachment semantics and capability queries. Flushing pending submissions is not waiting for GPU completion. The production renderer does not require a synchronous fence.

The prerequisite correction branch addresses independently reproduced Core defects:

- WebGPU must clear an owned depth attachment even when the pass has no
  depth-writing draw.
- WebGL2 must release a sampled depth attachment and prevent framebuffer
  feedback before sampling it in another pass.
- Depth-write requests with no depth attachment must not leave inconsistent
  state in either backend.
- Non-sampleable attachment depth works with MSAA. Sampleable depth and its
  supported combinations remain explicit; an MSAA-only depth target cannot
  silently satisfy weighted transparency's sampled-depth requirement.
- Native texture uploads and allocation/free accounting use actual byte ranges
  and storage sizes, including typed-array/DataView payloads.
- `RenderTexture.resize` updates color storage, source versions and the default
  view together with depth. Intermediate MSAA framebuffer validation occurs
  after compatible attachments have been installed.
- Native state restoration returns WebGL2 bindings, texture units and cached
  renderer state to the existing 2D renderer after the spatial pass.

The Core corrections are independently useful and separately reviewable. The production implementation is qualified on top of the separately completed Core Hardening work; its branch is not modified by spatial development.

## Materials, shadows and transparency

Native color storage performs texture sRGB decoding. Spatial lighting operates in linear light and produces premultiplied output for the existing working surface and output-transform pipeline. Packed authored material colors are sRGB, while light colors and per-instance color multipliers are linear. Native numeric textures retain their data semantics and compatible sampler type. `TextureArray3D` stores equal-sized RGBA8 layers in a documented linear premultiplied representation; quantization and adapter layer limits apply.

The default lit shader uses a scale-normalized cofactor normal transform with participating-axis scaling, preserving finite anisotropic normals without overflowing an intermediate determinant. Billboard axis offsets multiply the vertex coordinate before reconstructing very large axis lengths. Reflected instances split submission runs as needed to preserve front-facing lighting, including double-sided materials. Shadow filtering uses a 3 by 3 neighborhood. Main-camera culling does not remove offscreen shadow casters.

Shadow coverage is an explicit orthographic volume. `shadowExtent` controls the lateral half-width and half-height; `sun.shadowNear`, `sun.shadowFar` and `sun.shadowDistance` control light-view clipping and eye placement relative to `shadowTarget`. Their defaults preserve the original 1/68/28 depth contract. Increasing lateral extent alone does not extend depth. Authors must include both receivers and off-camera casters; there are no cascades or automatic infinite-world coverage.

One bounded shadow result is retained per shared renderer. Compatible views reuse it while light projection, caster records, geometry, materials and sampled textures remain unchanged. Billboard casters include the full camera pose in the cache contract. Authored shaders and sampled `RenderTexture` content conservatively redraw because their arbitrary uniforms or sampled-content epochs are not fully represented by ordinary resource versions. Cache validity commits after successful native submission and resets on loss/disposal. This is whole-map reuse, not a separate static/dynamic shadow-map composition system.

The environment admits up to `maxPointLights` registered point and punctual lights together (8 to 4096, default 4096). Effect lights draw from the same budget. The renderer combines point lights and visible, live punctual lights in that order. Custom scene uniforms retain the first eight point lights only.

`lightingMode` defaults to `auto`. The renderer chooses between a full list and a 16 x 9 x 24 grid using the light count, the fraction of cells touched by projected bounds and per-camera reuse. `fixed` forces the list. `clustered` forces the grid. Screen tiles use conservative tangent-plane sphere bounds. Depth slices run from the near plane to the furthest lit depth, logarithmically in perspective and linearly in orthographic views. Near-plane intersections span every tile. Unlimited and directional punctual lights cover the grid.

Both paths share one versioned RGBA32UI image on WebGL2 and WebGPU. A list uploads only parameters and records. Grid arrays are allocated on first use and both paths reuse texture capacity. Built-in forward, PBR and capture shaders read the same assignment. Auto falls back to the full list if any cluster would overflow. Forced clustering keeps up to 256 lights per cell by descending intensity times squared radius, breaking ties by original index. The renderer warns when drops begin. View metrics expose list views, cluster utilization, overflow, CPU time and upload bytes.

WebGL2 weighted transparency uses independent MRT blending when available. The fallback uses two valid accumulation/revealage passes with explicit draw-buffer routing. WebGPU uses per-attachment blending. Missing sampled depth, unsupported floating-point targets, mixed sorted/weighted populations or a custom shader without the weighted entries select sorted rendering with a reported reason. Neither weighted output nor object sorting is exact general transparency.

Custom shaders use `SpatialShader` and `createSpatialShaderSources()`. The returned complete GLSL/WGSL sources are the normative binding-layout contract; custom float attributes begin at location 5. The shader author declares shadow and weighted entries explicitly. Custom displacement must also update shadow logic and conservative CPU bounds. Exact CPU triangle picking tests authored positions; it does not execute a shader or sample texture alpha.

## Existing subsystem integration

| Existing subsystem                  | Spatial contract                                                                                        | Qualification focus                                                                                                                 |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| Loader / AssetType / scopes         | `SpatialGeometryAssetType`, `SpatialMaterialAssetType`, `SpatialPrefabAssetType` and `SpatialPrefab`    | Versioned inert JSON, native dependency scopes, relative texture paths, disposal/rollback, bounded and validated input.             |
| Animation clips/controllers/systems | `SpatialAnimationTarget`, `QuaternionAnimationSource`, existing transform tracks and sprite frame clips | Shortest-arc quaternion SLERP, normalized crossfades, native scheduling; additive quaternion composition is explicitly unsupported. |
| Components and scenes               | Explicit attached spatial roots and generic owner types                                                 | Ownership, queries, update/fixed scheduling, direct renderable parenting and 2D type compatibility.                                 |
| PhysicsWorld                        | `SpatialPlane` and `PlanarPhysicsBinding`                                                               | XY/XZ/YZ mapping, interpolation, copied origin/scale and explicit reverse synchronization; rejects off-plane tilt.                  |
| GpuField / FluidField               | `SpatialFieldBinding`                                                                                   | Borrowed ping-pong texture resolution, UV orientation, existing source attachment; no GPU readback or resource copy.                |
| FluidRenderer                       | `prepareTexture(backend)`                                                                               | Existing fluid colorization without 2D sprite presentation. Simulation advancement stays explicit.                                  |
| Existing particles                  | Render to native texture, sample from a real spatial surface                                            | Existing effect lifecycle, blending, native render-to-texture and correct coordinate/depth composition.                             |
| Native UI                           | Ordinary 2D UI and `view.display`                                                                       | UI-first routing, explicit display-local input conversion, embedded preview and multiple independent views.                         |

The three Playground scenes use these public paths. Lantern Vale combines authored pixel animation, actual spatial terrain/buildings, a traversable bridge/underpass, shadows, fog and lights. Aster Conservatory combines a large persistent texture-array population, indexed architecture, transparency, exact picking, a second spatial camera and a native 2D display inside the world. The Aether Foundry combines planar PhysicsWorld bodies, live fluid fields, zero-copy material sampling, native particles, pointer interactions and UI. All imagery is rendered by the engine from original procedural assets.

## Research reconciliation and measurement policy

The original research remains evidence, with limitations preserved. Its affected conclusions require corrected geometry scale and workload parity, valid WebGL2 weighted fallback, padded persistent allocation for small/nonaligned populations and failing process exit status for failed correctness checks. The corrected branch retains original measurements and failed attempts rather than rewriting their meaning.

Production measurements execute the shipped implementation. The qualification runner records sources, Git trees, package/bundle hashes, actual adapters, workload settings and raw observations. Its Three.js arms use idiomatic native instancing and an optimized sparse update reference, with matched geometry, scale, camera, coverage and offscreen/output boundaries. Software results are explicitly labeled and do not qualify physical RTX throughput. CPU submission, GPU duration, queue completion, RAF pacing and presentation latency are different quantities.

The initial sparse production result was unfavorable: two changed records uploaded 12,288 bytes. This led to the exact-record tracking and partial-row upload correction. The current full-record appearance fixtures use `setColor` and require 192 bytes for two records and 9,600 bytes for 100 scattered changes among 10,000 instances on both backends. Their 132-record cross-row range requires 12,672 bytes. A warm synchronized renderer transfers 48 bytes for one isolated transform-only single-record range; two separate such ranges total 96 bytes. Multi-record ranges, appearance changes and required full synchronization use 96-byte records. These are byte contracts for their stated mutations, not hardware speed claims. An ExoJS record contains appearance data as well as its transform; it must not be presented as the same 64-byte payload as a Three.js matrix-only update.

The earlier 20-25 kB compressed target remains an engineering target. A larger implemented module must be reported honestly, with its native renderer, integration and math contributions separated. Existing bundle limits and validation assertions are not raised to manufacture qualification.

The maintainer-approved spatial-only ceilings are 58.3 kB gzip for the complete export surface, 6.3 kB for math and 49.0 kB for rendering. The original ceilings were 54, 6.3 and 44 kB; the approved extension accommodates retained hierarchy, native resource/visibility preparation and shadow infrastructure after measured size-reduction experiments. These entries still externalize the existing Core and renderer SDK using the same measurement contract as other native modules. Initial production-distribution measurements were 51,261, 6,025 and 42,177 bytes respectively. Complete-consumer deltas include shared compression effects and are not interchangeable with these entry measurements. The math ceiling and all non-Spatial budgets remain unchanged; later code must pass the approved limits independently.

## Deliberate limits and extension points

The production path provides portable CPU frustum culling, persistent GPU storage and optional WebGPU culling/indirect execution through `@codexo/exojs/spatial`. Unsupported and ordering-sensitive cases retain CPU execution. Physical results qualify only their recorded source, adapter and workload; earlier frozen candidates do not qualify a later implementation automatically. The configurable automatic-admission threshold remains provisional and is not a universal hardware crossover.

There is no full glTF ecosystem, skeletal/morph-target runtime, comprehensive PBR/IBL, 3D physics, volumetric 3D fluid solver, navmesh or 3D editor. Indexed geometry, explicit custom attributes/material bindings, the existing animation runtime, inert asset types and dimension-specific scene nodes provide concrete extension points. No deferred audio work, package version change or release publication is part of this candidate.
