# External rendering architecture research

Research date: 2026-12-08. Scope: primary specifications, official documentation, and selected source files. This is an architectural comparison, not a cross-engine performance benchmark. No external renderer implementation was copied into the experiments or proposed as an ExoJS dependency.

## 1. Findings that affect the decision

The external evidence supports sharing device, resource, shader, and pass infrastructure while allowing specialized 2D and spatial submission. It does not establish that one universal vertex format, scene node, batcher, or ordering algorithm is the best implementation. Three especially relevant counterexamples are:

1. **PixiJS now has an official spatial extension.** Its current `@pixi/3d` 0.1.0 beta uses a `View3D` in the 2D display list and a separate `Container3D` hierarchy. The inspected implementation breaks the 2D batch at the view boundary and uses spatial batches through the existing renderer. This is a close architectural comparator for an optional ExoJS spatial view, but a beta API and its claims are not evidence of equivalent performance in ExoJS. [P1] [P2] [P3] [P4]
2. **Phaser's current release removed its earlier limited 3D path.** Phaser 4.2.1 retains specialized 2D mesh batching; the Phaser 4 changelog records removal of the old `Mesh`, `Plane`, and OBJ loader. A proposal based only on Phaser 3's projected meshes would miss this change. [H1] [H2]
3. **Mature 3D renderers separate incompatible ordering requirements.** Three.js, Babylon.js, and PlayCanvas each distinguish opaque and transparent work. PlayCanvas also exposes manual ordering for UI/2D layers. These are practical examples of preserving painter order where it is meaningful without imposing it on opaque spatial rendering. [T1] [B1] [C1]

**Engineering inference:** a progressively richer spatial renderer can strengthen a 2D engine when it is an optional presentation capability with explicit composition boundaries. A universal 3D scene replacement is not a prerequisite. Whether this is worthwhile for ExoJS depends on its source audit, prototype results, and intended applications; the competitors do not answer that product question.

## 2. Version and source identity

Release identities were read from official GitHub release/ref endpoints. Annotated tags were resolved to commits. These are the inspected references, not promises that mutable documentation describes every detail of that exact commit.

| Project or standard | Inspected identity                                                                                                   | Evidence scope                                                                                              |
| ------------------- | -------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| PixiJS 3D           | Package `0.1.0`, source `78f973b2e5be3442b5ef792d1ed50faec85bb846`, commit date 2026-12-06                           | `View3D`, `Container3D`, GL/GPU pipes, spatial submission; peer dependency `pixi.js ^8.23.0`                |
| Phaser              | `v4.2.1`, `41be1e462bc600064e498cba370bfa8c5c055a22`                                                                 | Mesh2D, mesh-to-quad submission, v4 migration/changelog; v3 Mesh documented separately as historical        |
| Excalibur           | `v1.0.1`, `704426c7af38ec6831b1417af7c1e6396e9b6f06`                                                                 | Isometric entity system and transform component                                                             |
| Three.js            | `r187`, `7e89746a687bb88271253698fa108b1dd59825d0`                                                                   | WebGL render lists, backend-selecting WebGPU renderer; current InstancedMesh docs                           |
| Babylon.js          | `9.39.0`, `e4d1dd3c80b106c748da216abcb5790c171ff515`                                                                 | RenderingGroup source; current thin-instance and transparency docs                                          |
| PlayCanvas          | `v2.24.3`, `2e89103f489f54078202535e498b5eefc7e261cc`                                                                | Official current layer, batching, and instancing guides; release identity recorded, not a full source audit |
| Godot               | `4.7.2-stable`, `ed1daf0bf001b61586d9930840f2f1394092c079`                                                           | Versioned 4.7 Node2D/Node3D docs and current RenderingServer documentation                                  |
| Unity               | Unity 6 `6000.0` documentation family                                                                                | URP camera composition and SRP Batcher; documentation is mutable within the version family                  |
| WebGPU              | W3C Candidate Recommendation Draft 2026-11-16                                                                        | Pinned dated specification                                                                                  |
| WGSL                | W3C Candidate Recommendation Draft 2026-11-28                                                                        | Pinned dated specification                                                                                  |
| WebGL 2             | Editor's Draft 2026-06-30 as served on research date                                                                 | Mutable latest URL; explicitly a draft                                                                      |
| glTF core           | Published rendered specification `2.0.1`, header source `8e798b02d254cea97659a333cfcb20875b62bdd4`, dated 2021-10-11 | Core format and semantic requirements                                                                       |
| glTF extensions     | Repository `main` observed at `b98f8a2b67985a791dc777bfee97ec0febe72a3c`                                             | Basis Universal texture and GPU instancing extension references                                             |

The release/ref URLs are listed in the reference register. The current PixiJS beta is the official `pixijs/3d` project, not the older independent `pixi3d` project.

## 3. Engine comparisons

### 3.1 PixiJS: optional spatial scene with a 2D composition boundary

The official beta describes `View3D` as a 2D display object; its root owns spatial content. The package requires PixiJS 8.23.0 or later. Its installation guide also requires the extension import before application initialization, because registration controls which backend code is loaded. That lifecycle constraint should be treated as an API trade-off, not something ExoJS must reproduce. [P1] [P5]

The pinned `Container3D` is a separate `EventEmitter`-derived type with local/world `Matrix4` values and spatial children. `View3D` extends Pixi's `ViewContainer` and marks itself unbatched. Consequently, sharing a familiar hierarchy API does not require adding full spatial transforms to every existing 2D container. [P2] [P3]

Both backend pipes explicitly terminate the current 2D batch before adding the view's instruction. They reuse renderer encoders, state, geometry, textures, and render-target operations, then execute a spatial render graph. The GL pipe performs depth clearing through the renderer's state system, so its cache stays coherent. The GPU pipe ends passes before copying attachments. These details show that correct ownership and state transitions are part of integration, even when the high-level API looks small. [P4] [P6]

The WebGPU submission path has cached bundles, optional CPU/GPU visibility production, and separate distance-sorted work. The GL path uses texture-backed stores and its own batch submission. At this revision, the GPU pipe requires `indirect-first-instance`; an unavailable feature throws during context setup. This requirement should not be inherited blindly by a smaller ExoJS spatial feature. The simpler portable baseline remains indexed draws and instanced vertex data. [P6] [P7] [P8]

Pixi's 2D render groups separately demonstrate the value of retaining instruction structures for stable subtrees; render layers decouple draw order from logical parenting. Neither mechanism alone supplies physical depth semantics. [P9] [P10]

**Transfer:** optional spatial node types, an explicit view boundary, common renderer ownership, stable draw data, and backend-specific fast paths. **Do not infer:** universal sprite batching, free composition, zero import cost, or complete portability of its GPU-driven path.

### 3.2 Phaser: useful projection has limits; batching compatibility has a price

Phaser 3's documented Mesh transformed vertices before submitting them through the ordinary sprite batch, without a depth buffer. Its documentation explicitly cautions about overlapping geometry. This is a useful historical example of projection-based 2.5D, not a model for robust sprite/mesh intersection. [H3]

Phaser 4 removed that limited Mesh/Plane/OBJ functionality. At the pinned 4.2.1 revision, `Mesh2D` vertices are XYUV data. They can join quad batches using precomputed triangle pairings; unmatched triangles become degenerate quads. An alternative triangle submission path avoids that representation but cannot join the ordinary quad batch. The implementation therefore makes the cost of maximizing batch compatibility explicit. [H1] [H2] [H4]

**Transfer:** keep cheap sprite-compatible geometry where it is correct; measure the wasted vertices, CPU conversion, and batch breaks when broadening it. **Reject as a general solution:** projecting arbitrary geometry on the CPU and treating the resulting screen triangles as if they retain spatial depth and perspective semantics.

### 3.3 Excalibur: isometric presentation without general spatial simulation

Excalibur's isometric system works with a normal transform plus an isometric component. The pinned implementation derives the entity's draw-order value from elevation and screen-space vertical position; the transform component documents `z` as draw ordering. This supports an intentionally restricted isometric model and remains distinct from fragment depth. The public guide also supports custom colliders on isometric tiles. [E1] [E2] [E3]

**Transfer:** an orthogonal gameplay model can feed a projected presentation layer. Elevation need not imply 3D rigid-body physics. **Boundary:** scalar sorting can encode a chosen ordering convention, but cannot resolve a pair of surfaces that mutually cross in screen space. Bridges and tall occluders need content constraints, split geometry, or real depth.

### 3.4 Three.js: reusable resources, distinct lists and instance contracts

In Three.js r187, WebGL render lists retain reusable render-item records and classify content into opaque, transmissive, and transparent lists. Opaque ordering includes material and material variant before depth; transparent ordering uses reverse depth after explicit order keys. This directly separates state locality from transparency order. [T1]

`InstancedMesh` documents a shared geometry/material with per-instance transforms. Updated instance matrices require the appropriate dirty notification, and bounds may need recomputation. Instancing removes repeated draw submission under a compatible state contract; it does not automatically provide individual culling or resolve transparency. [T2]

The current `WebGPURenderer` extends a common renderer and selects either a WebGPU or WebGL2 backend. The older `WebGLRenderer` also remains present. This demonstrates that backend-neutral submission is feasible, but not that a mature renderer can eliminate every legacy and backend-specific path. [T3]

**Transfer:** pooled submission records, stable GPU storage, explicit instance updates and bounds, and a material-aware spatial queue. **Cost to budget:** material diversity, shader variants, shadow passes, and per-instance animation data remain work after draw-call reduction.

### 3.5 Babylon.js: phases and packed populations are different optimizations

The inspected `RenderingGroup` holds depth-only, opaque, alpha-test, and transparent queues, with separate sorting policies. Sprites and particles also have explicit places in group rendering. Order-independent transparency is an optional branch rather than an implicit consequence of enabling depth. [B1]

The thin-instance guide explains the trade-off between an object per instance and a packed population. Ordinary thin-instance visibility is aggregate: if the source mesh is visible, all instances are drawn. Updates, population changes, and bounds are application concerns. This is particularly relevant to testing one giant spatial-sprite batch against spatially chunked batches. [B2]

Babylon's depth-peeling documentation describes a finite number of transparency layers and compatibility limitations. Its existing implementation is evidence of substantial additional machinery, not a reason to require OIT for the first ExoJS hybrid milestone. [B3]

**Transfer:** explicit rendering phases and packed instance data. **Do not copy the claim that eliminating per-instance objects eliminates all JavaScript cost:** filling buffers, updating simulation, bounding, compaction, and sorting still have costs in an ExoJS workload.

### 3.6 PlayCanvas: layers expose the ordering contract directly

PlayCanvas layers contain separate opaque and transparent sublayers. Its documented defaults group opaque content by material/mesh, sort transparency back to front, and use manual order for UI/2D. Drawing a layer later does not override depth testing. This is a particularly clear public model for why screen-space UI should have its own phase or explicit depth policy. [C1]

The batching guide requires common material, shader parameters, and layer membership, and describes bounds-size limits. Larger combined batches reduce draws but can weaken culling; re-batching after changes can be expensive. Runtime lightmaps can also break compatibility when each object needs its own lightmap texture. [C2]

The instancing guide shows a 64-byte matrix per instance and a narrower position-plus-uniform-scale representation of 16 bytes. It explicitly notes aggregate instance submission rather than automatic per-instance frustum culling. This is useful evidence that compact spatial formats should be chosen by workload, not forced into one always-full-matrix representation. [C3]

**Transfer:** phase-specific sorting, chunked spatial populations, and compact instance representations where transform restrictions are explicit. **Do not infer:** material batching and instancing solve the same problem or should always be enabled together.

### 3.7 Godot: one engine can retain distinct 2D and 3D semantics

Godot 4.7 documents `Node2D` with `Transform2D` and `Node3D` with `Transform3D`; they remain distinct classes under the common node model. A shared application hierarchy therefore does not require a shared spatial representation for every object. [G1] [G2]

`RenderingServer` serves both: canvas items belong to a 2D canvas, while spatial resources and instances belong to a 3D scenario, and both reach viewports. The server may be used without scene nodes when node management is the bottleneck. This illustrates both shared ownership and a lower-level population path. It does not imply a GPU-bound scene becomes faster merely by bypassing a scene graph. [G3]

**Transfer:** share lifecycle and composition while keeping 2D and spatial transforms, bounds, and visibility specialized. **Avoid:** reproducing the entire Godot server architecture inside a compact TypeScript runtime solely to achieve that separation.

### 3.8 Unity URP: persistent material state and composition boundaries

Unity's SRP Batcher keeps material constant-buffer data in GPU memory and reduces repeated render-state work across compatible shader variants. It is not simply a mechanism that collapses all compatible objects into one draw. Its documented relationship with ordinary GPU instancing also reinforces that state reuse and instance grouping have different optimization targets. [U1]

Unity 6000.0's URP camera-stack documentation describes base/overlay composition and states that stacks cannot mix 2D and 3D renderer types. It recommends applying post-processing to the final camera to avoid repeating the operation. Exact support is version-specific; this report does not generalize that limitation to every Unity version. [U2]

**Transfer:** separate camera, material, and object update rates; explicitly place tone mapping and post-processing relative to UI. **Do not infer:** a camera stack is free, or that compositing a 3D texture into a 2D scene permits fragment-level interpenetration with surrounding 2D draw items.

## 4. Cross-project decision matrix

This matrix is an engineering synthesis of the sources above. It is not a scorecard or a performance ranking.

| Design question                             | Evidence                                                                           | Consequence for ExoJS experiments                                                                  |
| ------------------------------------------- | ---------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| One shared node type?                       | PixiJS and Godot preserve distinct spatial types                                   | Compare optional spatial types against widening 2D nodes; require a measured reason for the latter |
| One batcher for everything?                 | PixiJS breaks the 2D batch; Phaser trades vertex efficiency for quad compatibility | Keep resource/binding reuse separate from actual draw batching                                     |
| One ordering rule?                          | Three.js, Babylon.js, and PlayCanvas separate render classes                       | Preserve painter order; add opaque/cutout and sorted-transparent spatial work explicitly           |
| One instance object per item?               | Babylon thin instances and PlayCanvas instance buffers support packed populations  | Test class-based authoring with data-oriented submission and optional packed populations           |
| Shared GPU caches?                          | PixiJS spatial pipes reuse renderer encoders/state; Unity persists material data   | Prefer renderer-owned caches and resource lifetime; invalidate them correctly at phase boundaries  |
| GPU-driven submission required?             | PixiJS uses backend-specific paths and a capability requirement                    | Make GPU culling/indirect work an optional optimization, not the portable baseline                 |
| Projected gameplay requires 3D physics?     | Excalibur's isometric model retains 2D collision conventions                       | Keep simulation and presentation contracts independent                                             |
| 2D + 3D in one image means one depth space? | View and camera composition operate at explicit boundaries                         | Test true shared-depth hybrid rendering separately from render-to-texture composition              |
| Depth fixes transparency?                   | Dedicated transparency queues and OIT subsystems remain necessary                  | Use cutout for appropriate sprites; document object-sort failure cases for blended surfaces        |
| Fewer draws guarantee speed?                | Batching constrains materials, geometry, bounds, and update frequency              | Measure CPU submission, upload bytes, overdraw, culling, and GPU time separately                   |

## 5. Standards and GPU implications

### 5.1 Clip coordinates and perspective interpolation

WebGPU normalized depth spans `[0,1]`; conventional WebGL/OpenGL clip depth spans `[-1,1]` before viewport mapping. Projection matrices or a backend conversion must reflect the selected convention. Preserve homogeneous `w` through primitive clipping and rasterization. WGSL's floating-point varyings default to perspective-correct interpolation; integer varyings require flat interpolation. [W1] [W2] [W3] [W4]

**Engineering deduction:** converting projected vertices to ordinary XY coordinates on the CPU and then emitting `w=1` loses the information the rasterizer needs for correct varying interpolation. The resulting quad may appear plausible in a frontal view but distort under perspective. A projection-only prototype must either retain a projective path, explicitly reconstruct rational interpolation, or document the approximation. Near-plane straddling triangles are an essential test; rejecting an entire object because one corner is behind the camera is insufficient.

### 5.2 Depth precision and capability boundaries

NVIDIA's depth-precision analysis explains the benefit of floating-point reversed depth with a zero-to-one clip range. Its older statement about unavailable GL ES clip control must not be repeated as a blanket current WebGL limitation: WebGL has an optional `EXT_clip_control` extension. Detect it; do not make it an unstated baseline requirement. [W5] [W6]

For an initial bounded hybrid lab, a conventional near/far depth configuration is easier to validate across backends. Record it in evidence. Investigate reversed depth only when the target range or measured precision warrants it. The cost of the new depth attachment must remain absent when spatial rendering is unused.

### 5.3 Shared portable baseline, selective backend acceleration

WebGL2 includes indexed instanced draws, vertex divisors, uniform buffers, depth textures, and multiple render targets. WebGPU adds compute, explicit render passes, storage buffers, and indirect drawing, but optional device features and format/usage limits still need negotiation. The first experiment can be meaningful using shared indexed geometry and per-instance vertex buffers, without depending on a GPU-driven visibility system. [W1] [W3]

Pipeline reuse is compatible with spatial rendering when the cache key describes all effective state. Additional dimensions include depth compare/write, culling/winding, attachment formats, sample count, vertex layouts, and material shader variants. Resource binding reuse likewise survives only while the resource layout and lifetimes are compatible. These are implementation requirements inferred from the explicit APIs and the inspected pipes, not measured speedups.

### 5.4 Transparency is a separately bounded problem

Weighted blended order-independent transparency is a bounded-memory approximation that changes the compositing operation. It is attractive for some particles and soft overlapping effects, but it does not produce exact ordinary alpha compositing for arbitrary surfaces. Depth peeling instead pays for repeated layers/passes. [W7] [B3]

An initial hybrid contract should distinguish:

- Opaque and cutout content, with depth writes.
- Blended content, depth tested against opaque content, normally without depth writes and with an explicit sorting rule.
- Additive content, with the intended destination-alpha and depth policy stated.
- Existing painter-ordered 2D content and screen-space UI, whose order remains author-controlled.

Two intersecting blended quads are a valuable negative test: a single object-depth key cannot generally order both halves correctly. A successful opaque bridge example must not be reported as proof that all transparent intersections are solved.

## 6. Spatial assets: what glTF adds to an existing loader

glTF core distinguishes buffers, buffer views, typed/normalized/sparse accessors, primitives/materials, nodes, skins, morph targets, cameras, and animation channels. It uses a right-handed coordinate system. Base-color/emissive RGB are sRGB; base-color alpha is linear and stored texels are not premultiplied. Morph deltas precede skinning/node transforms. Animation includes STEP, LINEAR, and CUBICSPLINE, with quaternion rotations. Required extensions are explicitly identified. [A1]

`KHR_texture_basisu` provides a clear seam for a native KTX2/transcoding path. `EXT_mesh_gpu_instancing` supplies instance TRS attributes for a mesh-bearing node, but does not choose the engine's culling/submission policy. [A2] [A3]

**Requirements inferred for an eventual ExoJS importer:**

| Existing infrastructure to attempt to reuse       | Additional spatial responsibility                                                                                           |
| ------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| Fetching, cancellation, caching, typed references | Validate offsets, lengths, alignment, sparse substitutions, topology, and supported accessor formats before GPU preparation |
| Texture decode/transcode/upload                   | Preserve semantic color space and alpha policy; distinguish an image from its texture/sampler usage                         |
| Resource ownership and preparation                | Own geometry/index buffers and material bindings; deduplicate shared buffers without coupling unrelated instance disposal   |
| Scene/prefab serialization                        | Preserve spatial hierarchy, coordinate conversion, per-instance transforms, references, and supported extension identity    |
| Animation clocks and clips                        | Add spatial tracks, interpolation semantics, joint palettes, morph weights, bounds, and CPU/GPU skinning policy             |
| Streaming                                         | Define dependencies and minimum renderable residency; preserve a valid scene when a child resource is cancelled or fails    |

A future importer should advertise a bounded feature profile. An unsupported required extension must produce a specific failure; quietly displaying a partial interpretation is not successful import. Start with fixtures covering separate-buffer and GLB delivery, shared images with different samplers, negative scales, nonuniform transforms, cutout versus blend, and malformed ranges. Full material-extension coverage, compression codecs, and arbitrary rigs should be separate milestones.

## 7. Qualification consequences

The following comparisons can discriminate between architectural hypotheses without copying an external engine or conducting a large release campaign:

| Matched workload                                                              | Question it answers                                    | Necessary control                                                                                  |
| ----------------------------------------------------------------------------- | ------------------------------------------------------ | -------------------------------------------------------------------------------------------------- |
| Existing 2D application with spatial code absent versus importable but unused | Does optionality preserve the fast path?               | Same bundle entry policy, scene layout, shaders, render targets, and object count                  |
| Fixed camera versus moving camera over a static spatial population            | Does camera movement avoid per-object regeneration?    | Same visible set or report visibility changes separately                                           |
| One shared sprite texture versus many distinct textures                       | What actually bounds batching?                         | Same geometry/coverage, asset resolution, sampler state, and transparency                          |
| One shared geometry/material versus several geometries/materials              | How much benefit comes from instancing or state reuse? | Equal triangle count and pixel coverage where possible                                             |
| One giant instance batch versus spatial chunks                                | Is reduced CPU work offset by wasted visibility work?  | Match object distribution and camera path                                                          |
| Static transforms versus moving transforms versus skinned instances           | Which updates dominate?                                | Separate upload volume from draw and animation costs                                               |
| Blended objects in fixed order versus order changing with camera              | What does transparency sorting cost?                   | Preserve the compositing contract and count sorting/batch fragmentation                            |
| Direct shared-depth rendering versus rendering a spatial view to texture      | What is the composition cost and semantic difference?  | Same spatial scene; report offscreen color/depth/resolve allocation and fullscreen pass separately |

Use asynchronous GPU query results when available. WebGL timer results require availability and disjoint checks. CPU submission duration or `requestAnimationFrame` intervals are not GPU execution time. Store absent, invalid, and unsupported measurements explicitly rather than substituting zero. [Q1]

WebGPU timestamp support is optional and its privacy mitigation can reduce resolution; tiny pass timings should be aggregated before interpretation. Record adapter, features, browser/version, resolution, device-pixel ratio, sample count, depth format, warmup, sample count, and workload identity. A software adapter run is useful for correctness and harness validation but cannot qualify RTX 5070 Ti performance. [W1]

For genuinely comparable performance claims, also report object/primitive counts after culling, uploaded bytes, draw calls, pipeline transitions, color/depth attachment estimates, and CPU allocation behavior. An experiment that emits fewer draws while processing every offscreen instance may lose in the target application. A result should therefore state which cost was reduced and which costs moved elsewhere.

## 8. Conclusions from the comparison

The external research suggests four architectural constraints worth carrying into the ExoJS decision:

1. **Preserve specialized 2D storage and execution.** Familiar class-based APIs can coexist with separate affine and spatial transforms. A spatial feature does not justify allocating Matrix4 values, depth targets, spatial bounds, or material machinery for all 2D consumers.
2. **Share low-level ownership, specialize submission where necessary.** Buffers, textures, pipeline caches, backend devices, and pass lifetime are valuable common infrastructure. Painter batches, opaque instance groups, and sorted transparency have different contracts.
3. **Make composition semantic, not just visual.** A spatial view in a 2D scene is useful, but independent render targets and shared-depth interpenetration solve different problems. An API should expose that distinction.
4. **Gate scope with evidence.** Projective sprites and a bounded depth-aware mesh path can answer practical 2.5D needs. General-purpose 3D additionally demands a material ecosystem, assets, animation, lighting/shadows, spatial tooling, and a much larger test surface. Technical feasibility alone does not justify that maintenance commitment.

These are recommendations for the experiments and architecture evaluation. Production readiness, competitive speed, backend parity, and zero-cost optionality require ExoJS-specific evidence.

## 9. Primary reference register

All mutable documentation URLs below were accessed on 2026-12-08. Source links containing a full SHA identify the inspected code. No quoted marketing benchmark is used as evidence.

| ID  | Primary source                                                                                                                                                                                        |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| P1  | [PixiJS official 3D announcement](https://pixijs.com/blog/pixi-3d-open-beta) and [version index](https://pixijs.com/versions)                                                                         |
| P2  | [Container3D source](https://github.com/pixijs/3d/blob/78f973b2e5be3442b5ef792d1ed50faec85bb846/src/scene/Container3D.ts)                                                                             |
| P3  | [View3D source](https://github.com/pixijs/3d/blob/78f973b2e5be3442b5ef792d1ed50faec85bb846/src/scene/View3D.ts)                                                                                       |
| P4  | [View3DPipeGl source](https://github.com/pixijs/3d/blob/78f973b2e5be3442b5ef792d1ed50faec85bb846/src/core/gl/View3DPipeGl.ts)                                                                         |
| P5  | [PixiJS 3D setup guide](https://pixijs.io/create-pixi/docs/guide/pixijs-3d/) and [package metadata](https://github.com/pixijs/3d/blob/78f973b2e5be3442b5ef792d1ed50faec85bb846/package.json)          |
| P6  | [View3DPipeGpu source](https://github.com/pixijs/3d/blob/78f973b2e5be3442b5ef792d1ed50faec85bb846/src/core/gpu/View3DPipeGpu.ts)                                                                      |
| P7  | [WebGPU forward submission](https://github.com/pixijs/3d/blob/78f973b2e5be3442b5ef792d1ed50faec85bb846/src/core/gpu/renderForwardBatchesGpu.ts)                                                       |
| P8  | [WebGL forward submission](https://github.com/pixijs/3d/blob/78f973b2e5be3442b5ef792d1ed50faec85bb846/src/core/gl/renderForwardBatchesGl.ts)                                                          |
| P9  | [PixiJS 8 render groups](https://pixijs.com/8.x/guides/concepts/render-groups)                                                                                                                        |
| P10 | [PixiJS 8 render layers](https://pixijs.com/8.x/guides/concepts/render-layers)                                                                                                                        |
| H1  | [Phaser 4 changelog at v4.2.1](https://github.com/phaserjs/phaser/blob/41be1e462bc600064e498cba370bfa8c5c055a22/changelog/v4/4.0/CHANGELOG-v4.0.0.md)                                                 |
| H2  | [Phaser Mesh2D source](https://github.com/phaserjs/phaser/blob/41be1e462bc600064e498cba370bfa8c5c055a22/src/gameobjects/mesh2d/Mesh2D.js)                                                             |
| H3  | [Historical Phaser 3 Mesh guide](https://docs.phaser.io/phaser/concepts/gameobjects/mesh)                                                                                                             |
| H4  | [Phaser mesh-to-quad submitter](https://github.com/phaserjs/phaser/blob/41be1e462bc600064e498cba370bfa8c5c055a22/src/renderer/webgl/renderNodes/submitter/SubmitterMeshToQuad.js)                     |
| E1  | [Excalibur IsometricEntitySystem](https://github.com/excaliburjs/Excalibur/blob/704426c7af38ec6831b1417af7c1e6396e9b6f06/src/engine/tile-map/isometric-entity-system.ts)                              |
| E2  | [Excalibur TransformComponent](https://github.com/excaliburjs/Excalibur/blob/704426c7af38ec6831b1417af7c1e6396e9b6f06/src/engine/entity-component-system/components/transform-component.ts)           |
| E3  | [Excalibur isometric guide](https://excaliburjs.com/docs/isometric/)                                                                                                                                  |
| T1  | [Three.js WebGL render lists](https://github.com/mrdoob/three.js/blob/7e89746a687bb88271253698fa108b1dd59825d0/src/renderers/webgl/WebGLRenderLists.js)                                               |
| T2  | [Three.js InstancedMesh](https://threejs.org/docs/pages/InstancedMesh.html)                                                                                                                           |
| T3  | [Three.js WebGPURenderer](https://github.com/mrdoob/three.js/blob/7e89746a687bb88271253698fa108b1dd59825d0/src/renderers/webgpu/WebGPURenderer.js)                                                    |
| B1  | [Babylon.js RenderingGroup](https://github.com/BabylonJS/Babylon.js/blob/e4d1dd3c80b106c748da216abcb5790c171ff515/packages/dev/core/src/Rendering/renderingGroup.ts)                                  |
| B2  | [Babylon.js thin instances](https://doc.babylonjs.com/features/featuresDeepDive/mesh/copies/thinInstances/)                                                                                           |
| B3  | [Babylon.js transparency documentation source](https://github.com/BabylonJS/Documentation/blob/master/content/features/featuresDeepDive/materials/advanced/transparent_rendering.md)                  |
| C1  | [PlayCanvas layers](https://developer.playcanvas.com/user-manual/graphics/layers/)                                                                                                                    |
| C2  | [PlayCanvas batching](https://developer.playcanvas.com/user-manual/graphics/advanced-rendering/batching/)                                                                                             |
| C3  | [PlayCanvas hardware instancing](https://developer.playcanvas.com/user-manual/graphics/advanced-rendering/hardware-instancing/)                                                                       |
| G1  | [Godot 4.7 Node2D](https://docs.godotengine.org/en/4.7/classes/class_node2d.html)                                                                                                                     |
| G2  | [Godot 4.7 Node3D](https://docs.godotengine.org/en/4.7/classes/class_node3d.html)                                                                                                                     |
| G3  | [Godot RenderingServer](https://docs.godotengine.org/en/stable/classes/class_renderingserver.html)                                                                                                    |
| U1  | [Unity 6000.0 SRP Batcher](https://docs.unity.cn/6000.0/Documentation/Manual/SRPBatcher.html)                                                                                                         |
| U2  | [Unity 6000.0 URP camera stacking](https://docs.unity.com/en-us/engine/6000.0/manual/cameras/urp/multiple/camera-stacking-concepts)                                                                   |
| W1  | [WebGPU CRD 2026-11-16](https://www.w3.org/TR/2026/CRD-webgpu-20261116/)                                                                                                                              |
| W2  | [WGSL CRD 2026-11-28](https://www.w3.org/TR/2026/CRD-WGSL-20261128/)                                                                                                                                  |
| W3  | [WebGL 2 editor's draft](https://registry.khronos.org/webgl/specs/latest/2.0/)                                                                                                                        |
| W4  | [Khronos vertex post-processing](https://wikis.khronos.org/opengl/Vertex_Post-Processing)                                                                                                             |
| W5  | [NVIDIA, Visualizing Depth Precision](https://developer.nvidia.com/blog/visualizing-depth-precision/)                                                                                                 |
| W6  | [WebGL EXT_clip_control, revision 2](https://registry.khronos.org/webgl/extensions/EXT_clip_control/)                                                                                                 |
| W7  | [McGuire and Bavoil, Weighted Blended Order-Independent Transparency, JCGT 2(2), 2013](https://jcgt.org/published/0002/02/09/)                                                                        |
| A1  | [glTF 2.0.1 core specification](https://registry.khronos.org/glTF/specs/2.0/glTF-2.0.html)                                                                                                            |
| A2  | [KHR_texture_basisu at inspected extension revision](https://github.com/KhronosGroup/glTF/blob/b98f8a2b67985a791dc777bfee97ec0febe72a3c/extensions/2.0/Khronos/KHR_texture_basisu/README.md)          |
| A3  | [EXT_mesh_gpu_instancing at inspected extension revision](https://github.com/KhronosGroup/glTF/blob/b98f8a2b67985a791dc777bfee97ec0febe72a3c/extensions/2.0/Vendor/EXT_mesh_gpu_instancing/README.md) |
| Q1  | [WebGL EXT_disjoint_timer_query_webgl2, revision 4](https://registry.khronos.org/webgl/extensions/EXT_disjoint_timer_query_webgl2/)                                                                   |

### Release identity checks

- [PixiJS 3D inspected commit](https://api.github.com/repos/pixijs/3d/commits/78f973b2e5be3442b5ef792d1ed50faec85bb846)
- [Phaser v4.2.1 ref](https://api.github.com/repos/phaserjs/phaser/git/ref/tags/v4.2.1)
- [Excalibur v1.0.1 ref](https://api.github.com/repos/excaliburjs/Excalibur/git/ref/tags/v1.0.1)
- [Three.js r187 annotated tag](https://api.github.com/repos/mrdoob/three.js/git/tags/456a78fd22f4ce11d929fd62c8579b83be06008a)
- [Babylon.js 9.39.0 annotated tag](https://api.github.com/repos/BabylonJS/Babylon.js/git/tags/a4c3ebf80a1b3b817cb3f73a7d09f67ded5ac2ad)
- [PlayCanvas v2.24.3 annotated tag](https://api.github.com/repos/playcanvas/engine/git/tags/07bd71bb8cf3e00226c480891756b2dc6c8de009)
- [Godot 4.7.2-stable ref](https://api.github.com/repos/godotengine/godot/git/ref/tags/4.7.2-stable)

[P1]: https://pixijs.com/blog/pixi-3d-open-beta
[P2]: https://github.com/pixijs/3d/blob/78f973b2e5be3442b5ef792d1ed50faec85bb846/src/scene/Container3D.ts
[P3]: https://github.com/pixijs/3d/blob/78f973b2e5be3442b5ef792d1ed50faec85bb846/src/scene/View3D.ts
[P4]: https://github.com/pixijs/3d/blob/78f973b2e5be3442b5ef792d1ed50faec85bb846/src/core/gl/View3DPipeGl.ts
[P5]: https://pixijs.io/create-pixi/docs/guide/pixijs-3d/
[P6]: https://github.com/pixijs/3d/blob/78f973b2e5be3442b5ef792d1ed50faec85bb846/src/core/gpu/View3DPipeGpu.ts
[P7]: https://github.com/pixijs/3d/blob/78f973b2e5be3442b5ef792d1ed50faec85bb846/src/core/gpu/renderForwardBatchesGpu.ts
[P8]: https://github.com/pixijs/3d/blob/78f973b2e5be3442b5ef792d1ed50faec85bb846/src/core/gl/renderForwardBatchesGl.ts
[P9]: https://pixijs.com/8.x/guides/concepts/render-groups
[P10]: https://pixijs.com/8.x/guides/concepts/render-layers
[H1]: https://github.com/phaserjs/phaser/blob/41be1e462bc600064e498cba370bfa8c5c055a22/changelog/v4/4.0/CHANGELOG-v4.0.0.md
[H2]: https://github.com/phaserjs/phaser/blob/41be1e462bc600064e498cba370bfa8c5c055a22/src/gameobjects/mesh2d/Mesh2D.js
[H3]: https://docs.phaser.io/phaser/concepts/gameobjects/mesh
[H4]: https://github.com/phaserjs/phaser/blob/41be1e462bc600064e498cba370bfa8c5c055a22/src/renderer/webgl/renderNodes/submitter/SubmitterMeshToQuad.js
[E1]: https://github.com/excaliburjs/Excalibur/blob/704426c7af38ec6831b1417af7c1e6396e9b6f06/src/engine/tile-map/isometric-entity-system.ts
[E2]: https://github.com/excaliburjs/Excalibur/blob/704426c7af38ec6831b1417af7c1e6396e9b6f06/src/engine/entity-component-system/components/transform-component.ts
[E3]: https://excaliburjs.com/docs/isometric/
[T1]: https://github.com/mrdoob/three.js/blob/7e89746a687bb88271253698fa108b1dd59825d0/src/renderers/webgl/WebGLRenderLists.js
[T2]: https://threejs.org/docs/pages/InstancedMesh.html
[T3]: https://github.com/mrdoob/three.js/blob/7e89746a687bb88271253698fa108b1dd59825d0/src/renderers/webgpu/WebGPURenderer.js
[B1]: https://github.com/BabylonJS/Babylon.js/blob/e4d1dd3c80b106c748da216abcb5790c171ff515/packages/dev/core/src/Rendering/renderingGroup.ts
[B2]: https://doc.babylonjs.com/features/featuresDeepDive/mesh/copies/thinInstances/
[B3]: https://github.com/BabylonJS/Documentation/blob/master/content/features/featuresDeepDive/materials/advanced/transparent_rendering.md
[C1]: https://developer.playcanvas.com/user-manual/graphics/layers/
[C2]: https://developer.playcanvas.com/user-manual/graphics/advanced-rendering/batching/
[C3]: https://developer.playcanvas.com/user-manual/graphics/advanced-rendering/hardware-instancing/
[G1]: https://docs.godotengine.org/en/4.7/classes/class_node2d.html
[G2]: https://docs.godotengine.org/en/4.7/classes/class_node3d.html
[G3]: https://docs.godotengine.org/en/stable/classes/class_renderingserver.html
[U1]: https://docs.unity.cn/6000.0/Documentation/Manual/SRPBatcher.html
[U2]: https://docs.unity.com/en-us/engine/6000.0/manual/cameras/urp/multiple/camera-stacking-concepts
[W1]: https://www.w3.org/TR/2026/CRD-webgpu-20261116/
[W2]: https://www.w3.org/TR/2026/CRD-WGSL-20261128/
[W3]: https://registry.khronos.org/webgl/specs/latest/2.0/
[W4]: https://wikis.khronos.org/opengl/Vertex_Post-Processing
[W5]: https://developer.nvidia.com/blog/visualizing-depth-precision/
[W6]: https://registry.khronos.org/webgl/extensions/EXT_clip_control/
[W7]: https://jcgt.org/published/0002/02/09/
[A1]: https://registry.khronos.org/glTF/specs/2.0/glTF-2.0.html
[A2]: https://github.com/KhronosGroup/glTF/blob/b98f8a2b67985a791dc777bfee97ec0febe72a3c/extensions/2.0/Khronos/KHR_texture_basisu/README.md
[A3]: https://github.com/KhronosGroup/glTF/blob/b98f8a2b67985a791dc777bfee97ec0febe72a3c/extensions/2.0/Vendor/EXT_mesh_gpu_instancing/README.md
[Q1]: https://registry.khronos.org/webgl/extensions/EXT_disjoint_timer_query_webgl2/
