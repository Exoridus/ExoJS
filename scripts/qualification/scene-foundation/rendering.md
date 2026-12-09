# Native rendering foundation

This report covers material compatibility, pipeline state, native WebGPU ownership, upload accounting, and pass instrumentation. The scene graph, transforms, view architecture, final package qualification, and complete performance campaign have separate sections in the foundation report. The production baseline inspected for this work was `3f12358929f48409275fb8e584d92b2a05939bb9`. The spatial research implementation and its qualification evidence were read at `963315cca8b0810570afe4a7ac772647d763b655`; the independent unified VFX implementation was inspected at `1c31f4e1b5f3c74669ef9c23e829880b8da028df`. Those branches and their historical measurements remain unchanged.

## Source audit and retained strengths

`RenderingContext` owns high-level composition, while `RenderPipeline` orders `RenderPass` instances. A `BackendRenderPass` is an explicit backend command invoked by `RenderBackend.execute`; it does not identify a simulation step or a high-level rendering phase. `WebGpuPassCoordinator` owns active GPU encoder passes, target/view state, deferred clear requests, stencil scopes, submission boundaries, and resources retired after submission. On WebGL2 the equivalent coordinator restores ambient framebuffer, view, scissor, and stencil state. These responsibilities are already usefully separated and remain so.

Renderer selection is a construction/registration concern: `RendererRegistry` and materialized extension bindings associate drawable constructors with concrete native renderers. The render plan records renderer/material identities. Playback does not need to emulate TypeScript interfaces, search a string registry per node, or attach a new component to identify rendering capability. The shared `Material` implementation already owns shader identity, parameter storage, typed uniform blocks, named textures, sampler overrides, binding revisions, and disposal notifications. `MeshMaterial` adds the current mesh shader contract; `SpriteMaterial` adds the sprite contract. Future renderer families can reuse the former responsibilities without pretending to implement the existing mesh vertex layout.

`WebGpuTransformStorage` and `WebGpuRetainedGroupBundle` deliberately keep two stores: eight float32 transform components per row and four RGBA8 tint bytes. A row therefore occupies 36 bytes, with distinct dirty tracking for tint and transform. `DirtyRowTracker` coalesces adjacent blocks and switches to one conservative span above its existing run threshold. These layouts, thresholds, batching rules, retained instance records, and partial-upload behavior are preserved. Inherited visual modulation feeds the existing tint contract. No spatial matrix layout is inserted into the 2D row store.

The main coupling discovered in this area was resource ownership to current binding. `_subscribeRenderTarget` had correctly been removed on target switches to avoid retaining every visited target through an active-binding subscription. Depth storage, however, outlived that subscription. A second issue was diagnostic accounting separated from the low-level operation that actually performed a retained upload. A third was repeated material-key derivation despite most material state being immutable.

## Confirmed defects and production fixes

### Depth lifetime

A target-owned depth attachment now owns a destruction subscription for its entire lifetime. Creating or resizing an attachment installs this subscription; explicit release removes it, destroys the managed GPU texture once, frees its booked bytes, and invalidates the sampled depth view. Device-loss teardown removes subscriptions when dropping invalid handles. Target binding continues to have its own shorter-lived subscription.

The original independent regression constructs, binds, unbinds, and destroys four single-attachment targets and four multiple-attachment targets. Each 32 by 32 depth attachment occupied 4096 booked bytes. Before the fix, destruction of an inactive target left those bytes and its GPU texture alive. The corrected test independently observes `GPUTexture.destroy` and verifies return to the initial accounting value, including repeated destruction.

Further testing exposed an active-target ordering defect: the old callback destroyed the depth texture before submitting the encoder pass that referenced it. The production callback now flushes and submits while the original target and attachments are valid, then releases attachments and falls back to the root target. A failed flush discards the incomplete pass before releasing resources. The independent mock recorded the original order as destruction followed by submission; the repaired order is submission followed by destruction. Native browser tests also execute both active and inactive disposal cycles under a WebGPU validation error scope.

### Upload accounting

The initial reproducer directly intercepted queue writes for 1025 retained rows: 36,900 bytes were sent, while the bundle's own counter reported zero. Initial transform and tint writes now record their respective byte counts. Sparse updates record the actual clamped runs or coalesced span returned by `DirtyRowTracker.flush`, including the short final block. A clean second flush records zero. Initial instance capture is accounted at its queue write; the former aggregate capture accounting is removed to avoid double counting rows now owned by the bundle.

The source audit also found missing direct uploads outside shared rows. Native Sprite, scalable Sprite, Mesh, Text, Video, ShaderFilter, mask, stencil, backdrop, output, and custom uniform upload paths now contribute their actual buffer writes. The optional tilemap and particle renderers also contribute their backend-owned draw uploads; their simulation contracts are unchanged. Text's private retained node/style/transform storage is included, as are its initial quad indices and retained projection uniform. `applyUserUniformUpload` returns the bytes actually written so its callers can account only changed blocks. Existing persistent-slot and ordinary transform-storage accounting remains in place.

The independent native oracle wraps the real device's queue and encoders only during a correctness test. It sums the data actually passed to `writeBuffer`, assigning stable diagnostic IDs by actual GPUBuffer identity and retaining labels in assertion diagnostics. It compares all native buffer bytes, encoder render passes, and submissions through live rendering, retained capture, retained replay, custom uniform mutation, sparse sprite/text transform mutation, raw and typed ShaderFilters, target resizing, and readback. A second native fixture covers tilemap initial uploads and retained replay, CPU-simulated quad/mesh particle draws, and mutable particle geometry/index uploads. The Text unit fixture independently compares captured byte arrays on every frame of the same capture/replay/patch sequence. These probes are outside timed benchmark loops.

These fixes change the meaning of historical upload totals by correcting undercounts. An increase relative to an old native counter can be improved observation without increased GPU traffic. Historical spatial research counters must retain their original labels and caveats. Matched comparisons should either use the same accounting implementation on both runtime revisions or use an external queue observer on both.

### Pass accounting

| Counter or observation            | Meaning                                                                             | WebGL2                               | WebGPU                                                                                     |
| --------------------------------- | ----------------------------------------------------------------------------------- | ------------------------------------ | ------------------------------------------------------------------------------------------ |
| High-level `RenderPass` execution | Application pipeline phase                                                          | Separate application/context concern | Separate application/context concern                                                       |
| `backendPassInvocations`          | Accepted calls to `execute(BackendRenderPass)`                                      | Numeric                              | Numeric                                                                                    |
| `encoderRenderPasses`             | Native backend-owned `beginRenderPass` calls, including auxiliary texture work      | `null`                               | Numeric                                                                                    |
| `queueSubmissions`                | Native backend-owned `queue.submit` calls, including copy-only/readback submissions | `null`                               | Numeric                                                                                    |
| `renderTargetChanges`             | Native target-binding transitions                                                   | Numeric                              | Numeric                                                                                    |
| Legacy `renderPasses`             | Historical mixed total retained for compatibility                                   | Backend invocations                  | Backend invocations plus coordinated encoder passes and historical auxiliary contributions |
| Compute execution                 | Extension/caller-owned compute passes                                               | No inferred equivalent               | Requires explicit extension instrumentation                                                |

An empty backend command increments `backendPassInvocations` and opens no encoder pass. A clear inside a backend command opens an encoder pass and submits it. The regression verifies those independently and preserves null/absent semantics when resetting statistics. Auxiliary normalization, mip generation, MSAA initialization, pixel readback, and timer readback are included at their actual invocation sites. A submission count does not identify how much physical GPU work the submission contains.

Device-only compute primitives, `ParticleGpuState` simulation operations, and extension code issuing device operations directly cannot be assigned to an arbitrary backend by inference. They continue to require explicit contribution to the owning backend's accountant or a separate diagnostic counter. The new core counters describe native backend-owned operations, not a universal trace of everything using the GPU. Similarly, `gpuMemoryBytes` is managed accounting rather than a driver VRAM measurement; these changes qualify depth attachment ownership and do not claim a complete driver allocation census.

## Material and pipeline API

```ts
const material = new MeshMaterial({
  shader,
  pipeline: {
    depthTest: true,
    depthWrite: true,
    depthCompare: 'less-equal',
    cullMode: 'back',
    frontFace: 'ccw',
  },
});
const target = new RenderTexture(512, 512, { depth: true });
```

`PipelineState` is a small readonly value contract. A material copies and freezes the construction input, validates it once, and incorporates the effective immutable state into pipeline identity. Ordinary materials share one default frozen value: depth test and write disabled, comparison `less-equal` dormant, no culling, counterclockwise front faces. The current native mesh renderer is its concrete consumer. Shader parameters remain separately mutable through the existing typed or raw uniform APIs.

`writesDepth: true` retains its existing default behavior: write fragment depth with always-pass comparison. Explicit `pipeline.depthWrite` takes precedence when both forms are supplied. Depth testing/writing requires an opted-in target; existing behavior on a target without depth remains a color draw. The shader author still supplies valid backend clip depth: WebGL2 maps NDC z from [-1, 1] to stored [0, 1], while WebGPU uses [0, 1]. Culling uses projected triangle winding; reflected transforms can reverse it.

WebGL2 caches test enablement, write mask, comparison, cull mode, and front face. Scalar, automatic-batch, static-batch, and explicit-instanced custom draws restore painter state, the base texture sampler, and indexed attachment blending in `finally` blocks. A failed queued draw retains its render-data lease until a successful retry; it cannot leave material state installed for another renderer. WebGPU bakes state into material-owned pipeline variants and requests the existing depth attachment only for a depth-using draw. No additional target, pass, or attachment is introduced on the default painter path. Both scalar and explicitly instanced custom mesh paths are qualified.

Material renderer-family identity now permits an extension-owned unique symbol alongside the existing three builtin literals. Builtin Sprite and Mesh admission retain their existing strict family checks. Extension drawables validate the exact symbol at their own material admission boundary and bind through the existing renderer registration mechanism. Symbols avoid naming collisions without adding a second registry or per-frame capability probing. Serialization of an extension material remains the extension's explicit stable type/resource contract; a symbol is not automatically a serializable name.

Pipeline keys are cached on each material after derivation and refreshed when the mutable blend mode changes. Immutable shader and specialized state remain part of the interned identity. This removes repeated descriptor construction and global interning lookups when stable materials alternate. The regression proves 1000 interning lookups in the baseline workload versus zero warm lookups in the candidate. That structural result is not a timing speedup. The canonical `pnpm perf rendering` harness now includes identical stable and blend-change-per-read workloads for 1, 16, and 256 materials; matched timing remains a final qualification step, and the campaign must report all cells, including the deliberately unfavorable mutation case.

| Existing contract                       | Candidate decision                               | Cost and migration                                                                     |
| --------------------------------------- | ------------------------------------------------ | -------------------------------------------------------------------------------------- |
| `Material.target` builtin literal union | Builtin literals plus nominal extension symbol   | No runtime registry; extension narrowing must handle symbols safely                    |
| `MeshMaterial.writesDepth`              | Preserved; explicit immutable `pipeline` added   | Legacy output remains; state changes require a new material                            |
| Per-read pipeline-key derivation        | Per-material cache with blend invalidation       | Two scalar cache fields per material; fewer warm global lookups                        |
| Retained transform/tint upload layout   | Preserved at 32 plus 4 bytes                     | No serialized or shader packing migration                                              |
| Mixed `renderPasses`                    | Preserved with explicit replacement observations | Consumers should relabel dashboards and avoid cross-backend physical comparisons       |
| Current ordered pipeline                | Preserved                                        | No general render graph, implicit resource aliasing, or new mandatory scheduling layer |

## Primary architecture research and selected boundaries

[Bevy's mesh source](https://github.com/bevyengine/bevy/blob/main/crates/bevy_mesh/src/mesh.rs) describes a shared `Mesh` asset rendered by specialized 2D or 3D components. Its [0.14 to 0.15 migration guide](https://bevy.org/learn/migration-guides/0-14-to-0-15/) makes the dimensional wrappers explicit. The useful ExoJS inference is shared asset/geometry responsibility with specialized renderer admission. This does not require adopting ECS or using one transformation contract for every node.

[PlayCanvas Material](https://api.playcanvas.com/engine/classes/Material.html) separates common depth, culling, blending and parameter responsibilities from shader and standard-material implementations. It distinguishes ordinary parameter updates from shader variant invalidation. The selected ExoJS state value follows that separation, while construction-time immutability avoids a new update protocol for fixed-function state.

[Babylon.js material documentation](https://doc.babylonjs.com/features/featuresDeepDive/materials/using/materials_introduction) explains material alpha, culling, and orientation concerns; its [Material API](https://doc.babylonjs.com/typedoc/classes/_babylonjs_core.Material) exposes separate depth-function/write controls. Explicit `cullMode` and `frontFace` communicate two independent choices more clearly than a single back-face boolean. Neither source justifies bringing a lighting/PBR implementation into ordinary ExoJS 2D materials.

[Unreal's Render Dependency Graph guide](https://dev.epicgames.com/documentation/unreal-engine/render-dependency-graph-in-unreal-engine) ties graph dependencies to resource access, transient lifetimes, aliasing, and asynchronous scheduling. ExoJS currently benefits from explicit native ownership and ordered pass coordination without needing that full machinery. A future graph should be justified by an actual scheduling/resource problem and declared accesses, rather than a renamed list of passes.

## Attachment and VFX handoff

The current attachment contract already supports multiple color outputs, target compatibility, samples, depth sampling, stencil clipping, and offscreen reuse. Material state now distinguishes testing from writing. Independent arbitrary load/store choices for every attachment, discard optimization, arbitrary depth formats, spatial transparency sorting, alpha-mode shader generation, and reversed depth are still future contracts. Existing painter optimization cannot be reused as a general spatial visibility/order algorithm. The current mesh layout also remains the native 2D layout, even when a custom vertex shader supplies clip depth.

The inspected VFX `GpuField` owns two numeric RGBA16F render textures with nearest sampling, clamp wrapping, no premultiplication, and no mip generation. It binds to one backend, validates the numeric domain, tracks revision and generation, clears history on invalidation/recovery, and publishes completed simulation state by swapping texture roles. Publication is a scheduling boundary rather than a CPU wait for GPU completion. Its backend orientation is explicit, and the exposed read texture is borrowed and can change on swap.

Those are useful ownership and publication patterns. Existing `RenderTexture`, numeric formats, recovery events, native pass coordination, and the corrected depth lifetime can be reused directly. A generic field framework has no additional concrete consumer in this candidate, so the independent VFX implementation is neither moved nor rewritten. Shared temporal effects should declare read/write roles and never sample the texture currently attached for output. Structured particle populations still belong in storage/instance buffers, while uniform data belongs in uniform storage. A numeric texture is appropriate when filtered or spatially addressed field data is actually required.

Future native spatial work can reuse the material parameter implementation, shader/binding machinery, renderer registration, resource lifetime corrections, explicit depth/cull value contract, retained upload accounting, and view/target composition primitives. It needs specialized geometry/instance layouts, transforms, camera projection, bounds, visibility, depth-aware ordering, and renderer compatibility validation. Spatial VFX and lighting must declare depth/color access and recovery ownership; spatial physics remains a separate simulation contract.

## Qualification and limits

The named tests are `material/pipeline-state`, `webgpu-resource-lifetime-accounting`, `text-retained-webgpu`, `pass/web-gpu-pass-coordinator`, `webgl2-pipeline-state`, `webgpu-pipeline-state`, and `webgpu-native-accounting`, alongside affected existing depth, material, and retained playback suites. Pixel references use fixed fragment depths, primary colors, independently derived front-face winding, and explicit source-over expectations. They do not reuse the renderer's state derivation as their oracle.

Focused native browser testing used a separately recorded Chromium 158.0.8127.0 diagnostic executable with canonical launch flags. The observed WebGPU adapter reports Google SwiftShader and `isFallbackAdapter: true`; WebGL2 reports ANGLE Vulkan SwiftShader Subzero. These runs validate shader execution, queue ordering, API validation, and pixels in software. They provide no physical RTX performance qualification. The canonical browser download was unavailable in the environment, and the diagnostic executable is not substituted into canonical browser caches or configuration. Every skipped or failed attempt remains part of the final evidence inventory; final CI, physical hardware, package budgets, and visual acceptance are separate gates.

The pre-existing depth-texture sampling fixture reproducibly lost the software device under canonical WebGPU flags on both the clean baseline and candidate. Its existing device-loss handler reported that cell as skipped. With the explicit Vulkan/SwiftShader diagnostic profile used by the spatial research, both revisions ran both depth fixture tests successfully. The canonical-profile failures are retained; changing the profile does not turn them into canonical CI passes. The new pipeline-state and native queue/lifetime oracle tests ran successfully without skip guards. At the review checkpoint, the original focused native lane passed 159 tests across eight files, the expanded filter/optional-renderer lane passed 242 tests across 19 files, and the exceptional-restoration/depth/blend/lifecycle lane passed 62 tests across five files. These lanes overlap and must not be added as a unique test total. The strengthened queue/lifetime browser oracle passed all four cases without skip guards. The complete test-tree typecheck reported zero diagnostics across 1643 source files at this checkpoint. The final internal GL uniform-marshalling deduplication preserved typed-array identity and prior scalar/tuple allocations; its follow-up passed 59 affected unit tests and 21 existing native GL custom Sprite/Mesh material tests. The owned-file lint pass remained within the unchanged renderer line budget.

## Independent review and measured bundle checkpoint

An independent source reviewer examined depth ownership/submission ordering, pipeline identity, explicit state restoration, sparse upload accounting, and pass instrumentation. Two substantive findings were reproduced and repaired. First, a throwing scalar WebGL2 material draw left a sampler and indexed blend state installed even though depth/culling reset. The added failure fixture observes native GL calls and render-data lease release, then retries successfully. Second, five ShaderFilter queue-write paths were outside the initial backend-directory audit. The expanded actual-queue fixture observed 2228 bytes while the engine reported 2004 on its first frame, a 224-byte undercount. The corrected fixture passes across initial, stable, uniform-change, and resize frames. Repository-wide follow-up found and accounted the four tilemap and six particle draw-upload sites as well. Device-only simulation work remains explicitly outside backend attribution.

The reciprocal review of Camera2D, View, RenderingContext, and retained presentation slots found that throwing destruction listeners could prevent resource cleanup. The view owner added aggregate-safe listener processing and adversarial tests covering both borrowed and owned cameras. Demand snapshots are captured before drawing, removed before a fallible draw, and replaced on restoration; camera mutation, explicit render requests, and failure retries therefore remain observable. Camera advancement is deduplicated by camera identity per context step. The final compatibility bridge preserves protected View hooks for owned-camera subclasses; shared custom projections use Camera2D subclasses borrowed by ordinary Views. The translated-retained-owner barrier repair was also reviewed: an effect suspends the enclosing group matrix, so its retained content requires the ordinary transform group entry nested inside the effect plan. Its live group-transform instruction marker avoids baking one camera or parent transform into the retained contents.

An independently built baseline and the built candidate checkpoint both passed all seven unchanged package size gates. The canonical `size-limit --json` command reported the following minified gzip bytes; these are a build checkpoint, not final-head results. Later source changes require a final rebuilt measurement.

| Package surface          | Baseline bytes | Candidate bytes | Budget bytes |
| ------------------------ | -------------: | --------------: | -----------: |
| Full runtime bundle      |         491154 |          496728 |       700000 |
| Skeleton                 |          12554 |           12554 |        12600 |
| Skeleton Spine           |           6466 |            6466 |         6500 |
| Lighting                 |          44155 |           44155 |        44200 |
| Lighting lightmap subset |          22089 |           22083 |        22090 |
| Lighting forward subset  |           5594 |            5588 |         5600 |
| Debug bundle             |           4875 |            4892 |         5000 |

The full runtime increased by 5574 gzip bytes (about 1.135 percent). Optional-package subset movements of a few compressed bytes are not evidence of architectural shrinkage. Several baseline budgets already have very little spare space; no threshold or package ignore rule was changed. No spatial math, renderer, or material implementation was introduced into these entry points.
