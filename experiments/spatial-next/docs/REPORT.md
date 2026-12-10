# ExoJS — Independent Next-Generation Spatial Rendering Research & Experimental Evaluation

**Audited baseline:** `e96da18a200a8b32fca191f794d6266eddf714ae` (`next`, incorporating PR #1286 Scene Foundation `ef157d279` and PR #1285 Unified Native VFX `e96da18a2`)  
**Comparison reference:** PR #1284 (`research/spatial-rendering-feasibility`, head `963315cca`, audited on pre-foundation baseline `cedc95882`)  
**Hardware qualification host:** Windows x64, HeadlessChrome 153, NVIDIA GeForce RTX 5070 Ti (Blackwell; WebGL2 ANGLE D3D11 + `EXT_disjoint_timer_query_webgl2`; WebGPU D3D12/Dawn + `timestamp-query`)

---

## Executive Summary

ExoJS's v0.22 Scene Foundation (PR #1286) and Unified Native VFX architecture (PR #1285) fundamentally change the technical economics of native spatial rendering. Where ExoJS previously lacked explicit dimensional boundaries, material depth/cull state, standalone cameras, and verified WebGPU depth/upload accounting, the current `next` tree already ships `SceneNode.transformDimension = '2d'`, `Node2D` cross-dimensional admission guards, standalone `Camera2D` + `View` separation, dual-backend `PipelineState`, sampleable `DepthTexture`, `MultiRenderTarget`, `UniformType.Mat4`/`Vec3`, WebGPU compute primitives, and proven retained dirty-block / persistent-slot upload patterns.

Through an independent source audit, reconciliation with PR #1284, three substantial native ExoJS experiments (HD-2D Sanctuary, Native Spatial Observatory, and Hybrid Physics+VFX Forge), dual-backend correctness testing, and verified RTX 5070 Ti hardware benchmarking (including matched Three.js r174 workloads), this investigation reaches three concrete conclusions:

1. **Recommended product direction:** Commit to a **strictly opt-in `@codexo/exojs/spatial` package** delivering **Direction B (Depth-Aware Hybrid 2D/3D & HD-2D)** built cleanly atop a **compact Direction C foundation** (`Node3D`/`Transform3D`, `Camera3D`/`SpatialView`, `Geometry3D`, `InstancedLayer3D`, `Sprite3D`, `Texture2DArray`, opaque/cutout/sorted/WBOIT passes, directional shadow maps, and 3D raycast picking). Do **not** restrict the architecture to CPU-projected 2.5D (Direction A), and do **not** commit to general-purpose 3D parity (Direction D: full PBR, skeletal skinning, morph targets, 3D physics, volumetric 3D fluids, full glTF editor) without separate product justification.
2. **PR #1284's structural bottlenecks are completely solvable on ExoJS's native backends:** By adapting ExoJS's own retained-rendering idioms (persistent camera-independent GPU storage + compact `u32` visibility/ordering index buffer + 64-slot block-coalesced dirty-range uploads) and adding native `Texture2DArray` + optional `MultiRenderTarget` WBOIT, we collapse 16-texture 8,192-object sorted transparency from **7,985 draws -> 1 draw** (`13.8x` faster WebGL2 CPU; `340x` faster than Three.js r174 standard sorted meshes), cut orbit-camera upload bandwidth by **1,447x** (`786.9 KB -> 544 B`), cut 1% sparse dynamic updates by **61.3x** (`786.9 KB -> 12.8 KB`, matching Three.js r174 `addUpdateRange` at `0.2 ms`), and keep pure-2D consumers at **exact zero runtime regression** (`+19.5 KB` gzipped only when opted in).
3. **Small, high-leverage core prerequisites must land first:** Before shipping `@codexo/exojs/spatial`, Core needs a narrow set of targeted fixes and `renderer-sdk` promotions: fixing the newly discovered WebGPU clear-only `DepthTexture` bug and WebGL2 `depthStencilTexture` unbind gap, adding non-sampleable MSAA depth attachments (`depth: 'renderbuffer'`), adding native `Texture2DArray` and comparison-sampler primitives, promoting `flushPending`, `beginDepthWrites`/`endDepthWrites`, and resource accounting onto `@codexo/exojs/renderer-sdk`, and adding a quaternion channel kind to `AnimationPose`.

---

## 1. Independent Architectural Assessment of Production `next` (`e96da18a2`)

This assessment was completed directly against production source at `e96da18a2` prior to reading PR #1284.

### 1.1 Scene Graph, Transforms, and Dimensional Boundaries

- **Hierarchy (`src/core/SceneNode.ts`, `src/rendering/RenderNode.ts`, `src/rendering/Container.ts`, `src/rendering/Drawable.ts`):** `SceneNode` -> `RenderNode` -> `Container` (aliased as `Node2D` in `src/rendering/public.ts:38`) -> `Drawable` (`Sprite`, `NineSliceSprite`, `RepeatingSprite`, `Mesh`, `AbstractText`). `Container` packs all child-list state into a lazy `_childState` so leaf drawables allocate zero hierarchy overhead.
- **Explicit 2D architectural boundary:** `SceneNode.transformDimension` returns `'2d'` (`src/core/SceneNode.ts:299-301`) with the explicit invariant that ordinary 2D nodes never promote to 3D. `Container._validateChild` (`src/rendering/Container.ts:537-545`), `RenderingContext.renderView` (`src/rendering/RenderingContext.ts:333`), `RenderPlanBuilder.build` (`src/rendering/plan/RenderPlanBuilder.ts:375`), and JSX construction (`src/jsx/jsx.ts:369,421`) all enforce `transformDimension === '2d'`, explicitly instructing callers to _"Use an explicit view for cross-dimensional presentation."_
- **Transform memory & lazy invalidation:** `SceneNode` stores compact 3x3 affine `Matrix` (`a,b,x,c,d,y,e,f,z`), 2D `Bounds`, and monotonic `_globalTransformVersion` / `_combinedParentVersion` so ancestor moves never walk descendants eagerly. `Transform2D` (`src/core/Transform2D.ts:67-251`) provides a lazy caller-owned facade. `TransformBuffer` packs 32 bytes (8 floats) per 2D affine transform plus 4 bytes RGBA8 tint (`src/rendering/TransformBuffer.ts:20-30`). Widening `SceneNode` or `TransformBuffer` to 4x4 matrices/quaternions would directly double 2D memory and upload bandwidth.
- **Component & serialization coupling:** `Component<N extends SceneNode>` (`src/core/Component.ts:112`), `Scene.query()`, `SerializerBinding<T extends SceneNode>`, and `commonFields.ts:21-250` are currently bound to 2D `SceneNode`. `SystemRegistry`, `Scene`, `Application`, `DestroyScope`, and `Signal` are completely dimension-agnostic.

### 1.2 Camera2D, View, and Multi-View Rendering

- PR #1286 cleanly separated pose/projection (`Camera2D`, `src/rendering/Camera2D.ts:71-775`) from presentation binding (`View`, `src/rendering/View.ts:49-560`: borrowed `camera`, `root`, offscreen `target: RenderTexture`, normalized `viewport`, `clear`, `updateMode: 'always' | 'on-demand'`).
- `RenderingContext.renderView` (`src/rendering/RenderingContext.ts:325-461`) supports multi-view snapshot caching across revisions, and `RenderTarget.getViewport` / `WebGl2Backend.ts:3608` (Y-flipped) / `WebGpuPassCoordinator.ts:684` (top-left) map normalized viewports cleanly on both backends.
- This `Camera` + `View` split establishes the exact idiomatic pattern for `Camera3D` + `SpatialView`.

### 1.3 RenderPipeline, RenderPlan, Mesh, Material, and Backend Ownership

- **Strengths already shipped:**
  - `PipelineState` (`src/rendering/material/pipelineState.ts:2-61`: `depthTest`, `depthWrite`, `depthCompare`, `cullMode`, `frontFace`) is wired into both `WebGl2Backend.setPipelineState` (`WebGl2Backend.ts:2366-2418`) and `WebGpuMeshRenderer` (`WebGpuMeshRenderer.ts:2078-2127`).
  - `RenderTexture({ depth: true })`, `MultiRenderTarget({ depth: true })`, and sampleable `DepthTexture` (`src/rendering/texture/DepthTexture.ts:46-81`) work on both backends.
  - `UniformType` already supports `Vec3`, `Vec4`, `Mat3`, and `Mat4` with dual GLSL std140 / WGSL struct codegen (`src/rendering/uniforms/UniformType.ts:17-45`).
  - `Geometry` supports arbitrary interleaved vertex attributes (`size: 1..4`) and `Uint16Array | Uint32Array` indices (`src/rendering/geometry/Geometry.ts:109-207`).
  - `Material.target` already accepts `symbol` for extension material families (`src/rendering/material/Material.ts:191`).
  - Retained rendering already implements two crucial GPU patterns: 64-row block-coalesced dirty uploads (`DirtyRowTracker`, `src/rendering/webgpu/DirtyRowTracker.ts:13-166`) and camera-independent persistent storage with a compact `u32` order buffer (`WebGl2PersistentSlotStore`, `WebGpuPersistentSlotStore`).
- **2D-specific pipeline limits that spatial rendering must bypass (not warp):**
  - `RenderPlanBuilder` culls via 2D world `Rectangle` (`view.getBounds()`) and `RenderPlanOptimizer` reorders draws using 2D non-overlapping AABB checks (`RenderPlanOptimizer.ts:9-14`) within painter `zIndex` bands. Neither transfers to 3D depth/transparency.
  - `Mesh.readGeometry()` (`src/rendering/mesh/Mesh.ts:388-447`) flattens `Geometry` to 2D `(x, y)` and both `WebGl2MeshRenderer` and `WebGpuMeshRenderer` hardcode a 20-byte 2D vertex layout (`pos2 + uv2 + color4u8`).
  - `RenderBatch` (`src/rendering/RenderBatch.ts:95-250`) supports custom per-instance float attributes (`location >= 7`), but always packs 2D `Matrix` + `Color`, lacks persistent GPU ownership, lacks dirty-range updates, and rebuilds via `clear()` + `add()`.
  - `SpriteMaterial` (`src/rendering/material/SpriteMaterial.ts:28-36`) exposes no `PipelineState`.
  - Missing core GPU primitives for spatial rendering: `texture_2d_array`, `texture_3d`, `texture_cube`, comparison samplers (`sampler_comparison`/`sampler2DShadow`), indirect draw (`drawIndexedIndirect` exists only inside `exojs-particles` via raw WebGPU pass calls), and non-sampleable MSAA depth attachments (`RenderTarget.ts:81-83` disables MSAA whenever `depthTexture` is active, and root targets have `depthTexture === null`).

### 1.4 Concrete Production Bugs & Gaps Discovered Independently on `e96da18a2`

1. **WebGPU clear-only `{ depth: true }` target bug (reproduced live on RTX 5070 Ti):** When `clear()` runs on a `{ depth: true }` `RenderTexture` followed by zero depth-writing draws (e.g., all spatial geometry culled or a 2D sprite-only pass), `WebGpuPassCoordinator.acquirePass` (`WebGpuPassCoordinator.ts:333-334`) omits `depthStencilAttachment` and leaves `_depthClearPending` unconsumed (`:803-817`). Sampling `DepthTexture` in a subsequent pass reads `0.0` (or previous frame stale depth), whereas WebGL2 immediately clears `DEPTH_BUFFER_BIT` to `1.0` (`WebGl2Backend.ts:2313`). Our browser diagnostic test `diagnostic-clear-only-depth-target` confirmed WebGL2 `(0, 229, 0)` (cleared to `1.0`) versus WebGPU `(0, 0, 0)` (stayed `0.0`).
2. **WebGL2 `depthStencilTexture` feedback-loop hazard:** `WebGl2Backend._releaseSampledAttachments` (`WebGl2Backend.ts:2186-2214`) unbinds `state.attachedTextures` from `_boundHandles` before binding an FBO, but does **not** unbind `state.depthStencilTexture`. Sampling `target.depthTexture` in pass N and rebinding `target` as an FBO in pass N+1 without manually calling `backend.bindTexture(null, unit)` leaves `depthStencilTexture` simultaneously bound to `TEXTURE_2D` and `DEPTH_STENCIL_ATTACHMENT`.
3. **Remaining `@internal` backend seams:** `flushPending()`, `accountant` (`allocate`/`free`/`recordBufferUpload`), and WebGPU `passCoordinator.beginDepthWrites()` / `endDepthWrites()` remain `@internal` and are absent from `@codexo/exojs/renderer-sdk`.
4. **Remaining resource accounting & texture asymmetries:** WebGL2 over-counts empty `RenderTexture` allocations (`source === null`) as texture uploads (`WebGl2Backend.ts:4365-4368`) and skips `recordTextureUpload` on normalized straight-alpha sRGB browser images (`:4440-4467`). WebGPU ignores `RenderTexture.source` uploads (`WebGpuBackend.ts:3923`) and does not book `WebGpuStencilClipper` textures/buffers (`WebGpuStencilClipper.ts:73-77, 133-140`). `ktx2Descriptor.ts:556-561, 649-651` rejects cubemaps, texture arrays, 3D textures, and uncompressed float16/32 HDR (`typeSize !== 1`).
5. **`WebGl2Backend.setDepthWrite` inconsistency:** `setDepthWrite(enabled)` (`WebGl2Backend.ts:2359-2363`, public on `renderer-sdk`) does not guard on `hasDepth = depthTexture !== null`, unlike `setPipelineState` (`:2368`).

---

## 2. Reconciliation with Original PR #1284

After completing our independent audit above, we inspected `origin/pr-1284` (`963315cca`, audited against `cedc95882`).

### 2.1 Agreements

- **Preserve ExoJS's specialized 2D core:** Both investigations independently conclude that 2D `SceneNode`/`Node2D`, `TransformBuffer`, `Sprite`, and `zIndex` painter ordering must never be widened to 4x4 matrices or reinterpreted as spatial depth.
- **Dedicated spatial domain sharing ExoJS infrastructure:** Both recommend an opt-in spatial subsystem sharing `Application`, `Scene`, `Loader`/assets, GPU devices/textures, `OutputTransform`, and post-world `Scene.ui`.
- **Reject general-purpose 3D engine commitment today:** Both reject committing ExoJS to full Three.js/Babylon/Godot 3D feature parity upfront.

### 2.2 Disagreements & Overlooked Opportunities

1. **Product boundary (B-only vs B built on compact C foundation):** PR #1284 positioned native indexed 3D meshes and picking primarily as a narrow 2.5D extension (Direction B) and deferred Direction C (general spatial foundation) to a speculative M5. Our experiments prove that once a dedicated spatial transform/camera/instanced mesh renderer exists, the marginal cost from Direction B (HD-2D) to a **clean, bounded Direction C core** (`Node3D`/`Transform3D`, `Camera3D`/`SpatialView`, indexed `Geometry3D`, multi-material `InstancedLayer3D`, perspective/ortho switching, `DepthTexture` shadows, WBOIT, and 3D raycast picking) is remarkably small (~19.5 KB gzipped total) and unlocks far broader games (tactical RPGs, isometric/3D action arenas, dioramas, stylized low-poly 3D, interactive 3D widgets embedded in 2D UI) without taking on Direction D's maintenance cliff.
2. **Multi-texture transparent batching solved cleanly via `Texture2DArray` + optional WBOIT:** PR #1284 observed 8,192 draw calls for 16-texture sorted transparency and left multi-texture transfer as an open question. We proved that while an 8-slot texture table still fragments under interleaved 16-texture sorting, native `Texture2DArray` (`GL_TEXTURE_2D_ARRAY` / `texture_2d_array<f32>`, supporting 2,048 layers in 1 binding on both WebGL2 and WebGPU with zero shader branch divergence) collapses **7,985 draws -> 1 draw**, and `MultiRenderTarget` WBOIT eliminates CPU sorting entirely (`0` sort, `2` draws, exact intersecting transparency).
3. **Transferring ExoJS's own `DirtyRowTracker` & `PersistentSlotStore` architecture to 3D:** PR #1284's lab repacked all 8,192 instances (`786,432 B/frame`) during camera motion and culling. Applying ExoJS's own persistent-storage + compact `u32` indirection + 64-slot block-coalesced dirty-range architecture completely eliminates the culling/repack regression (verified on RTX 5070 Ti: `1,447x` less upload on orbit, `61.3x` less on 1% sparse motion, `1.87x` faster GPU time on close-camera frustum culling).
4. **Planar VFX reuse via explicit coordinate adapter:** PR #1284 treated VFX candidates (#1274/#1276/#1277) as unmerged future work. With PR #1285 merged, Experiment 3 proves that `FluidField` (`128x128` MAC-staggered Navier-Stokes GPU simulation) can be coupled directly to `PhysicsWorld` and projected onto a 3D spatial arena floor today via a 20-line `PlaneXZAdapter`, running at `1.1 ms` CPU / `0.063 ms` GPU on RTX 5070 Ti WebGPU!
5. **Embedded spatial views inside native UI:** PR #1284 focused on HUD overlays on top of a spatial scene. Experiment 2 proves that rendering a secondary `SpatialView` into a `RenderTexture({ depth: true })` and placing it inside a native `Panel` via `Sprite` enables multi-view minimaps, 3D character inspection portraits, and split-screen viewports inside ordinary ExoJS UI with zero UI rewrites.

### 2.3 PR #1284 Assumptions Invalidated or Resolved by PR #1286 & PR #1285

| PR #1284 Finding / Assumption (`cedc95882`)                                                       | Status on Current `next` (`e96da18a2`)                                                                                                                                  |
| ------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| WebGPU unbound `{ depth: true }` target disposal leaked 4,096 B/cycle                             | **Fixed in PR #1286** (`ManagedDepthAttachment.destroyHandler`). Verified `delta = 0 B` across 4 cycles on RTX 5070 Ti.                                                 |
| WebGPU retained transform uploads reported `0 B` vs `32,768 B` actual                             | **Fixed in PR #1286** (`DirtyRowTracker.flush()` + `recordBufferUpload`).                                                                                               |
| `renderPasses` mixed logical and physical pass counts                                             | **Split in PR #1286** into `backendPassInvocations`, `encoderRenderPasses`, `queueSubmissions`.                                                                         |
| `View` was monolithic 2D camera + viewport                                                        | **Superseded by PR #1286:** Standalone `Camera2D` + `View` (`target`, `viewport`, `updateMode`).                                                                        |
| `MeshMaterial` had hardcoded always-pass depth (`gl.ALWAYS`) and closed `Material.target`         | **Superseded by PR #1286:** `PipelineState` (`depthTest/depthWrite/depthCompare/cullMode/frontFace`) wired on both backends + `Material.target: symbol`.                |
| No inherited node alpha / color modulation                                                        | **Superseded by PR #1286:** `RenderNode.modulate`, `alpha`, `groupOpacity`.                                                                                             |
| VFX (#1274/#1276/#1277) were unmerged candidates; `DensityMedium` only touched `LightmapLighting` | **Superseded by PR #1285:** `@codexo/exojs/vfx` merged; `DensityMedium` & `FieldEmission` integrate into `ForwardLighting`, `LightmapLighting`, and `RadianceLighting`. |
| No physical GPU qualification (SwiftShader only)                                                  | **Resolved in this study:** Verified on physical RTX 5070 Ti (WebGL2 + WebGPU + Three.js r174).                                                                         |
| `flushPending`, `accountant`, `beginDepthWrites`/`endDepthWrites` were internal seams             | **Still `@internal`** on `e96da18a2`; remains an M1 `renderer-sdk` prerequisite.                                                                                        |

---

## 3. Evaluation of Four Spatial Product Directions

| Dimension                                     | Direction A: Enhanced 2.5D Projection                                                                                  | Direction B: Depth-Aware Hybrid 2D/3D (HD-2D)                                                                                                                                                  | Direction C: Native Spatial Foundation (Bounded 3D)                                                                                                                                                      | Direction D: Advanced General-Purpose 3D                                                                                                                                                            |
| --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Core Capabilities**                         | Perspective/ortho/iso/oblique projection math, elevation offsets, Y-sorted camera-facing sprites, ground-plane picking | True Z-buffer depth intersections, static 3D terrain/bridges/buildings, alpha-cutout depth-tested 2D sprites/billboards, spatial camera, directional PCF shadows, fog, native UI & 2D gameplay | Dedicated `Node3D`/`Transform3D`, `Camera3D`/`SpatialView`, indexed `Geometry3D`/`Mesh3D`, multi-material instancing, `Texture2DArray`, opaque/sorted/WBOIT transparency, 3D raycast picking, multi-view | glTF 2.0 full PBR (IBL, metallic-roughness, clearcoat), skeletal skinning & GPU morph targets, CSM shadows, 3D volumetric particles/fluids, 3D rigid-body physics, SSAO/SSR/DOF/TAA post-processing |
| **Visual Potential**                          | Limited: fails on tilted UVs (affine warp), curved/elevated bridges, walk-over/walk-under occlusion, and 3D shadows    | Very High: Octopath / HD-2D / diorama / tactical RPG visual fidelity using ExoJS's existing 2D art & animation strengths                                                                       | Very High: Full stylized 3D worlds, orbital cameras, 3D props/environments, embedded 3D UI views, plus all of B                                                                                          | AAA/AA general 3D (competing directly against Three.js / Babylon.js / PlayCanvas)                                                                                                                   |
| **Incremental Implementation Cost**           | Small (~1-2 weeks; ~4 KB gz)                                                                                           | Medium (~4-6 weeks; ~15 KB gz incl. dual-backend depth/shadow/billboard renderer)                                                                                                              | **Low-Medium over B** (+2-3 weeks; +5 KB gz for `Node3D`, `Geometry3D`, `Texture2DArray`, WBOIT, 3D ray picking, multi-view)                                                                             | **Very High** (+6-18+ months; +120-400 KB gz; separate PBR shader graph, glTF conformance, 3D physics engine, 3D skeletal/morph runtime, 3D editor tooling)                                         |
| **Ongoing Maintenance Cost**                  | Very Low                                                                                                               | Low-Moderate (dual GLSL/WGSL parity for bounded shader set + depth pass contract)                                                                                                              | Moderate (strictly bounded, opt-in package; zero impact on 2D core)                                                                                                                                      | Extreme (permanent dual-engine maintenance burden competing with Three.js/Babylon's massive ecosystems)                                                                                             |
| **Reuses Existing ExoJS 2D Assets/Gameplay?** | High (pure 2D sprites & physics)                                                                                       | Maximum (2D spritesheets, `AnimationController`, `PhysicsWorld` XZ, `FluidField` XZ, `UIRoot`)                                                                                                 | High (same `Application`, `Scene`, `Loader`, `Texture`, `AnimationController`, `UIRoot`, plus optional 2D adapters)                                                                                      | Low (most 2D gameplay/physics/lighting/skeleton/VFX packages cannot transfer)                                                                                                                       |
| **Strategic Verdict**                         | **Insufficient ceiling** (cannot solve bridges, true depth occlusion, or real shadows)                                 | **Strongest immediate product sweet spot**                                                                                                                                                     | **Recommended foundation beneath B** (marginal cost over B is tiny; unlocks clean 3D architecture without D's cliff)                                                                                     | **Defer / Do not commit now** (add only targeted opt-in satellites like static glTF loader if B+C adoption justifies them)                                                                          |

**Key Architectural Insight:** Treating full 3D parity (Direction D) as a prerequisite for native 3D rendering is a false dichotomy. The steep cost cliff lies strictly between **Direction C** (bounded native spatial rendering: ~20 KB gz, zero core bloat, clean dual-backend parity) and **Direction D** (general-purpose 3D engine: PBR shader graphs, glTF skinning/morphs, CSM, 3D physics, volumetric solvers). Building **Direction B directly on Direction C's clean primitives** avoids throwing away a 2.5D-only architecture later while keeping scope tightly bounded.

---

## 4. Experimental Implementations & Visual Evidence

All three experiments are implemented using ExoJS's actual `Application`, `Scene`, `WebGl2Backend`, `WebGpuBackend`, `RenderTexture({ depth: true })`, `MultiRenderTarget`, `DepthTexture`, `Texture`, `Sprite`, `AnimationClip`/`AnimationController`, `PhysicsWorld`, `FluidField`, and `UIRoot` — with zero external rendering engines.

### Experiment 1 — HD-2D Environment (`scenes/Hd2dSanctuaryScene.ts`)

- **Scene composition:** Multi-elevation cobblestone & moss displaced terrain (`createTerrainGrid3D`) with sunken luminous water canal, curved stone arch bridge (`createArchBridge3D`) with parapet walls and walk-under archway, masonry sanctuary gate pillars, 13 alpha-cutout pine tree billboards, 4 glowing lantern posts with dynamic flickering point lights, 24 floating spherical fireflies, twilight distance fog, directional sun with 1024x1024 `DepthTexture` 3x3 PCF shadows, and post-world native `Scene.ui` (`Panel`, `Label`, `ProgressBar`).
- **Proof of depth-aware HD-2D:** Animated 4-frame pixel-art heroes driven by ExoJS's native `AnimationClip` + `AnimationController` walk simultaneously **across the top of the curved stone bridge** and **underneath the arch along the canal**, demonstrating true per-pixel depth occlusion and shadow casting impossible with 2D `zIndex` sorting.
- **Measured on RTX 5070 Ti:** `0.8 ms` CPU / `0.049 ms` GPU (WebGPU), `0.8 ms` CPU (WebGL2), `11` spatial draws (including shadow map), `3.8 KB` dynamic upload/frame, pixel-identical visual parity between WebGPU and WebGL2.

### Experiment 2 — Native Spatial Rendering (`scenes/SpatialObservatoryScene.ts`)

- **Scene composition:** Polished gold-inlaid marble floor, 12 fluted brass & marble architectural columns, stepped central dais, twin observatory domes, rotating concentric torus rings, 127 instanced faceted crystals (1 central monolith + 6 pickable pedestal relics + 120 ambient floating shards), and 18 multi-textured stained-glass panels (8 heterogeneous textures batched in **1 draw call**) including explicitly intersecting foreground panes.
- **Demonstrated capabilities:** Live **Perspective <-> Orthographic** camera switching; live **Sorted Multi-Texture vs Weighted Blended OIT (WBOIT)** transparency cleanly blending intersecting stained-glass panels while depth-rejecting behind opaque columns via `DepthTexture`; true **3D raycast picking** (`camera.screenToRay` + `rayIntersectAabb`) with live projected screen-space `Label` callout (`camera.worldToScreen`); and **multi-view rendering** embedding a live top-down orthographic 3D minimap `RenderTexture` directly inside a native `Scene.ui` `Panel`.
- **Measured on RTX 5070 Ti:** `0.9 ms` CPU / `0.079 ms` GPU (WebGPU), `1.4 ms` CPU (WebGL2), `21` spatial draws across both views + WBOIT + shadow map, `8.7 KB` upload/frame.

### Experiment 3 — Hybrid Simulation (`scenes/HybridForgeScene.ts`)

- **Live integration of 5 production ExoJS systems:**
  1. `@codexo/exojs/physics` (`PhysicsWorld`, 8 static octagonal walls, central pillar, 14 dynamic `CircleShape` rigid bodies) mapped cleanly onto the 3D XZ arena floor via a 20-line `PlaneXZAdapter`.
  2. `@codexo/exojs/vfx` (`FluidField`, 128x128 MAC-staggered Navier-Stokes GPU simulation merged in PR #1285) driven by live velocity/dye sources synced to every colliding physics orb, with `fluid.dye.texture` (`Rgba16F` `RenderTexture`) sampled directly onto the 3D forge arena floor!
  3. `src/animation/` (`AnimationClip` + `AnimationController`) driving the forge alchemist character sprite and central crucible crystal pulse.
  4. Ground-plane 3D raycast picking (`rayIntersectGroundPlane`) injecting synchronized radial physics impulses + GPU fluid bursts at the clicked 3D floor coordinate.
  5. `src/ui/` (`UIRoot` HUD) displaying live physics body count, fluid simulation steps, kinetic energy bar, and draw/upload telemetry.
- **Cross-backend discovery verified visually:** Sampling `FluidField.dye.texture` directly into 3D exposed two concrete cross-backend realities: (a) `GpuField` Y-origin differs between WebGL2 (bottom-left FBO) and WebGPU (top-left), which `PlaneXZAdapter` resolved with a V-axis flip (`[0, 1, 1, -1]` on WebGL2), and (b) WebGL2 defaults `Rgba16F` `FluidField` textures to `Nearest` sampling where WebGPU filters `Linear` — visible as crisp blocky fluid cells on WebGL2 versus silky-smooth fluid wakes on WebGPU.
- **Measured on RTX 5070 Ti:** `1.1 ms` CPU / `0.063 ms` GPU (WebGPU), `0.9 ms` CPU (WebGL2), `13` spatial draws (`49` total encoder passes including Navier-Stokes advection/pressure projection), `3.6 KB` spatial upload/frame.

### Visual Evidence Artifacts

Generated locally via `bench/run-suite.ts --mode visuals` (untracked visual-review outputs; attached to the Draft PR):

- **Stills (960x600 PNG):** `exp1-hd2d-webgpu.png`, `exp1-hd2d-webgl2.png` (dual-backend parity), `exp1-hd2d-bridge-intersection.png` (walk-over & walk-under bridge occlusion), `exp2-observatory-wboit.png` (perspective + WBOIT + embedded ortho UI minimap + 3D pick callout), `exp2-observatory-ortho.png` (orthographic view), `exp3-hybrid-forge-webgpu.png`, `exp3-hybrid-forge-webgl2.png` (live Physics + GPU FluidField + WebGL2/WebGPU parity & `Rgba16F` filtering comparison).
- **Motion clips (WebM + 15 fps palette-optimized GIF):** `exp1-hd2d-motion`, `exp2-observatory-motion` (live perspective -> orthographic transition + picking), `exp3-hybrid-forge-motion` (live rigid-body collisions + GPU Navier-Stokes wakes + radial bursts).

---

## 5. Resolution of PR #1284 Limitations

| PR #1284 Limitation                                          | Implemented Resolution (`experiments/spatial-next`)                                                                                                                                                                                                                                                                                                          | Measured Result (RTX 5070 Ti, 8,192 instances)                                                                                                                                                                                                                                                                                                                                      |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **16-texture transparent fragmentation (8,192 draws)**       | (a) 12-slot heterogeneous ExoJS `Texture` table (using WGSL `dpdx`/`dpdy` + `textureSampleGrad` for uniform control flow), (b) Native `Texture2DArray` (`GL_TEXTURE_2D_ARRAY` / `texture_2d_array<f32>`, up to 2,048 layers in 1 binding, zero branch divergence), (c) Optional `MultiRenderTarget` WBOIT (McGuire & Bavoil 2013) + `DepthTexture` rejection | **7,985 draws -> 1 draw** (`Texture2DArray` sorted: `8.3 -> 0.6 ms` WebGL2 CPU, `0.056 -> 0.021 ms` WebGPU GPU); **2 draws / 0 sort** (WBOIT: `0.2 ms` WebGL2 / `0.3 ms` WebGPU CPU, `544 B` upload). Note: an 8-slot table (minimum spec) still fragments when 16 textures interleave randomly; `Texture2DArray` and atlases are the only general solutions beyond 12-16 textures. |
| **Camera-dependent culling full repack (`786,432 B/frame`)** | Persistent camera-independent GPU instance store (WebGPU `STORAGE` buffer; WebGL2 `384px`-wide `RGBA32F` texture = exact 64 instances/row) + separate compact `Uint32Array` visibility/order index stream (`4 B`/visible instance) + order-diff short-circuit                                                                                                | **Orbit (all visible):** `786,960 B -> 528 B` WebGL2 (`1,490x` less), `786,976 B -> 544 B` WebGPU (`1,447x` less); CPU `0.9 -> 0.4 ms` WebGPU (`p99 1.6 -> 0.5 ms`). **Close-camera culling (67% culled):** only `10,812 B` `u32` order upload, WebGPU GPU time drops `0.088 -> 0.047 ms` (`1.87x` faster).                                                                         |
| **Sparse transform updates uploading entire population**     | `DirtyRangeTracker` (64-instance blocks, `maxRuns = 4`, collapsing scattered runs cleanly; WebGL2 maps 1 block = 1 exact horizontal `RGBA32F` texture row for zero-copy `texSubImage2D`)                                                                                                                                                                     | **1% moving (82/8,192):** `786,976 B -> 12,832 B` (`61.3x` less); CPU `0.8 -> 0.2 ms` WebGPU (`4.0x` faster), `0.4 -> 0.1 ms` WebGL2 (`4.0x` faster). **10% moving (820/8,192):** `80,416 B` (`9.8x` less), `0.3-0.4 ms` CPU.                                                                                                                                                       |
| **Internal seams & depth/pass ownership**                    | Isolated remaining 3 `@internal` seams (`flushPending`, `accountant`, WebGPU `beginDepthWrites`/`endDepthWrites`) behind one tiny typed interface; adopted PR #1286's public `WebGl2Backend.setPipelineState` and `RenderTexture({ depth: true })` / `MultiRenderTarget` / `DepthTexture`                                                                    | Exact blueprint for minimal `renderer-sdk` promotions (Section 8).                                                                                                                                                                                                                                                                                                                  |
| **Unestablished physical GPU & baseline defects**            | Verified on RTX 5070 Ti (WebGL2 + WebGPU + Three.js r174); confirmed both PR #1284 defects fixed in `e96da18a2`; uncovered & reproduced new WebGPU clear-only depth bug & WebGL2 `depthStencilTexture` unbind gap                                                                                                                                            | Full hardware tables in Section 9.                                                                                                                                                                                                                                                                                                                                                  |

---

## 6. Reusability Matrix for Existing ExoJS Subsystems

| ExoJS Subsystem                                                                                                     | Source Location                                   | Verdict                                                                       | Concrete Integration / Adaptation Path                                                                                                                                                                                                                     |
| ------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- | ----------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **`Application`, `Scene`, `SystemRegistry`, `DestroyScope`, `Signal`, `FrameLoop`, `OutputTransform`**              | `src/core/`                                       | **Direct reuse**                                                              | Completely dimension-agnostic. Spatial passes render into `RenderTexture` or frame passes before `OutputTransform` linear-to-sRGB presentation.                                                                                                            |
| **`Loader`, `Assets`, `AssetType`, `DocumentCodec`, `AssetManifest`, `.exoa` `ContainerReader`, `AssetVariantSet`** | `src/assets/`                                     | **Direct reuse**                                                              | Plug in `GltfAssetType`, `TextureArrayAssetType`, or spatial scene formats cleanly with `context.dependencies` scoping and `.exoa` block compression.                                                                                                      |
| **`TextureFactory`, `decodeKtx2`, `Texture`, `DataTexture`, `RenderTexture`, `MultiRenderTarget`, `DepthTexture`**  | `src/assets/factories/`, `src/rendering/texture/` | **Direct reuse (2D maps) + targeted extension (arrays/cubes/HDR/MSAA-depth)** | Directly usable for 2D albedo/normal/roughness maps and shadow/WBOIT targets. Add `Texture2DArray`, `CubeTexture`, non-sampleable MSAA depth (`depth: 'renderbuffer'`), and relax `ktx2Descriptor.ts:556-561, 649-651` for arrays/cubes/16F.               |
| **`AnimationSystem`, `AnimationController`, `AnimationClip`, `Tween`, `TweenSystem`, `Ease`**                       | `src/animation/`                                  | **Direct reuse + 1 extension**                                                | Directly reusable for `Node3D` numeric/stepped/sprite-frame tracks (proven in Exp 1 & 3). Add `'quaternion'` channel kind (nlerp/slerp) to `AnimationPose` for blended 3D rotations.                                                                       |
| **`InputSystem`, `Pointer`, `Gamepad`, `ActionMap`, `GestureRecognizer`**                                           | `src/input/`                                      | **Direct reuse**                                                              | 100% dimension-agnostic device capture, rebinding, chords, and design-space pointer coordinates.                                                                                                                                                           |
| **`UIRoot`, `Widget`, `Panel`, `Label`, `Button`, `Stack`, `DockContainer`, `ScrollContainer`, `FocusController`**  | `src/ui/`                                         | **Direct reuse (HUD) + small widget/adapter (embedded & diegetic UI)**        | Post-world HUD overlays work out of the box (proven in Exp 1-3). Embedded 3D viewports work via `Sprite(RenderTexture)` inside `Panel` (proven in Exp 2) and benefit from a small `SpatialViewportWidget`. Diegetic 3D UI needs a ray-to-UV input adapter. |
| **`exojs-physics` (`PhysicsWorld`, bodies, shapes, joints, solver)**                                                | `packages/exojs-physics/`                         | **Explicit adapter (2.5D/XZ games) / Specialized (true 3D physics)**          | Reused cleanly on XZ ground planes via `PlaneXZAdapter` (proven in Exp 3). `TimeStepper` and `CollisionFilter` are directly dimension-agnostic. True 3D rigid-body physics requires a separate 3D solver or optional external binding (e.g. Rapier3D).     |
| **`exojs-vfx` (`GpuField`, `FluidField`, `SignedDistanceField`, `FeedbackField`, `VisualEffect`)**                  | `packages/exojs-vfx/`                             | **Explicit adapter (planar XZ decals/water/fire) / Specialized (3D volumes)** | `FluidField` (128x128 GPU Navier-Stokes) projected onto a 3D floor via `PlaneXZAdapter` + backend Y-flip works today (proven in Exp 3). `VisualEffect` timelines/assets are reusable; true 3D volumetric fields need 3D textures/compute.                  |
| **`exojs-pathfinding` (`Pathfinder`, `NavigationScheduler`, `core/search.ts`)**                                     | `packages/exojs-pathfinding/`                     | **Direct reuse (`NavigationScheduler`, graph search) + coordinate adapter**   | Integer-ID A*/Dijkstra and `NavigationScheduler` are dimension-agnostic; XZ navigation works via 2D coordinate projection; 3D navmeshes plug into `NavigationSpace` once `nodeToPoint`/`pointToNode` coordinate types generalize.                          |
| **`InteractionSystem` world picking & `SceneNode.contains`**                                                        | `src/input/InteractionSystem.ts`                  | **Explicit adapter behind UI-first hit test**                                 | `InteractionSystem._resolveHit` already resolves `UIRoot` first before world fallback — clean seam to plug in a `SpatialPicker` (`screenToRay` + 3D BVH) for unhit design-space pointers.                                                                  |
| **`exojs-lighting` (`ForwardLighting`, `LightmapLighting`, `RadianceLighting`)**                                    | `packages/exojs-lighting/`                        | **Specialized spatial implementation**                                        | Fundamentally 2D XY + 1D polar shadows + 2D segment DDA radiance cascades + 2D `frameTexture` multiply. 3D lighting requires 3D light culling, depth-tested shadow maps, and spatial shading.                                                              |
| **`exojs-particles` (`ParticleSystem`, `ParticleGpuPopulation`)**                                                   | `packages/exojs-particles/`                       | **Explicit adapter (planar) / Specialized (true 3D particles)**               | `WebGpuComputePipeline` + indirect-draw architecture is an ideal blueprint, but structs and renderers hardcode `vec2` pos/vel and stencil-only pipelines. True 3D particles need `vec3` storage, 3D billboarding, and soft-particle `DepthTexture` fade.   |
| **`exojs-skeleton`, `exojs-aseprite`, `exojs-tilemap`, `exojs-tilemap-physics`**                                    | `packages/`                                       | **2D-only (keep 2D)**                                                         | Strictly 2D bone/atlas/tile-grid runtimes; 2D spritesheets/Aseprite textures can still be sampled directly by `Sprite3D` billboards!                                                                                                                       |
| **`exojs-bench` & Vitest browser/parity harness**                                                                   | `packages/exojs-bench/`, `test/`                  | **Direct reuse**                                                              | Hardware GPU adapter verification, `gpuFrameTimer`, structural vs timing gates, and parity runner transfer immediately.                                                                                                                                    |

---

## 7. Production Architecture Alternatives & Recommendation

We evaluated five production architectures against ExoJS's core invariants (preserve pure 2D memory/speed, zero hidden cross-package ownership, opt-in tree-shaking, WebGL2/WebGPU parity, ergonomic caller API):

| Architecture Option                                                                       | Summary                                                                                                                                                                                                                                            | Pros                                                                                                                                                                                                             | Cons / Risks                                                                                                                                                          | Verdict                                                                                                                                          |
| ----------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| **1. Promote `SceneNode` to 3D (Unified 2D/3D Node)**                                     | Add `z`, `Quaternion`, `Matrix4`, 3D `Aabb3` to `SceneNode` and `TransformBuffer`                                                                                                                                                                  | Single hierarchy class                                                                                                                                                                                           | Violates `SceneNode.transformDimension = '2d'`, doubles 2D `TransformBuffer` bandwidth, bloats every 2D `Sprite`, breaks 2D `RenderPlanOptimizer` & `DynamicAabbTree` | **Rejected**                                                                                                                                     |
| **2. Separate `Node2D` and `Node3D` Hierarchies + Shared `Scene`/`Application` Services** | `Node2D` (`Container`) stays untouched in Core; `Node3D`/`Transform3D`/`Camera3D`/`SpatialView` live in opt-in `@codexo/exojs/spatial`, sharing `Application`, `Scene`, `Loader`, `Texture`, `RenderTexture`, `Clock`, `AnimationSystem`, `UIRoot` | **Zero 2D regression**; enforces explicit cross-dimensional boundaries (`SpatialView` / `SpatialPass` / `SpatialViewportWidget`); aligns with PR #1286's `Node2D` & `Camera2D`/`View` design; clean tree-shaking | Requires a lightweight dimension-neutral `ComponentHost` interface if `Component`s should attach to both `Node2D` and `Node3D`                                        | **Recommended**                                                                                                                                  |
| **3. Shared Abstract `BaseNode` Superclass for `Node2D` & `Node3D`**                      | Extract lifecycle, naming, parent/child pointers, and `Component` ownership into dimension-neutral `BaseNode`, subclassed by `SceneNode` (2D) and `Node3D` (3D)                                                                                    | Shares `Component`, `Scene.query()`, and `DestroyScope` cleanly without 3D fields on 2D nodes                                                                                                                    | Slightly higher Core refactor surface than Option 2; must ensure V8 monomorphism and zero leaf allocation (`_childState`) stay intact                                 | **Recommended Phase 2 refinement of Option 2** (introduce minimal `NodeLifecycle` / `ComponentHost` contract rather than heavy deep inheritance) |
| **4. Flat Data-Oriented / ECS-Only Spatial Layer (No `Node3D` Tree)**                     | Only `SpatialPopulation` / `InstancedLayer3D` without parent-child 3D transforms                                                                                                                                                                   | Very fast for homogeneous particle/prop crowds                                                                                                                                                                   | Unergonomic for articulated props, attached lanterns/weapons, camera rigs, or hierarchical dioramas                                                                   | **Use as low-level fast path inside Option 2** (`InstancedMesh3D` alongside `Node3D`!)                                                           |
| **5. Offscreen-Only Isolated Sub-Engine (Separate Device/Cache)**                         | Run a separate WebGL/WebGPU context or wrap Three.js inside a `<canvas>` texture                                                                                                                                                                   | Fast initial prototype                                                                                                                                                                                           | Duplicates GPU contexts, VRAM, texture uploads, `Loader` caches, and breaks WebGPU device sharing & zero-copy `FluidField`/`RenderTexture` interop                    | **Rejected**                                                                                                                                     |

### Recommended Production Architecture Details

1. **Package boundary:** Ship as an official optional runtime module `@codexo/exojs/spatial` (source in `packages/exojs-spatial/`, following the exact zero-side-effect pattern of `@codexo/exojs/physics`, `@codexo/exojs/particles`, and `@codexo/exojs/vfx`). Core never imports `@codexo/exojs/spatial`.
2. **Dual-tier submission inside `@codexo/exojs/spatial`:**
   - **Scene-graph tier (`Node3D`, `Mesh3D`, `Sprite3D`, `Light3D`):** Ergonomic hierarchical authoring with lazy monotonic-version `Transform3D`, automatic batching into persistent GPU instance stores by `(Geometry3D, SpatialMaterial)`.
   - **Data-oriented fast tier (`InstancedMesh3D` / `InstancedLayer3D`):** Direct zero-node-overhead persistent GPU storage + `DirtyRangeTracker` + compact `u32` order indices for thousands of foliage tufts, props, shards, or terrain tiles.
3. **Mixed-dimensional composition boundaries (explicit, never implicit):**
   - **3D world + 2D HUD:** `SpatialPass` renders `SpatialView` into `Application`'s working target (or a `{ depth: true }` `RenderTexture`), followed automatically by post-world `Scene.ui`.
   - **2D content inside 3D world:** `Sprite3D` consumes standard ExoJS `Texture` / `TextureRegion` / `Spritesheet` / `AnimatedTexture` / `RenderTexture` with cylindrical or spherical billboarding and alpha-cutout depth writing.
   - **3D views embedded inside 2D UI:** `SpatialViewportWidget extends Widget` owns a resizable `{ depth: true }` `RenderTexture`, renders a `SpatialView`, and routes local pointer events through `camera.screenToRay`.
   - **2D gameplay/VFX mapped into 3D:** Explicit `PlaneXZAdapter` / `PlaneXYAdapter` utilities bridge `PhysicsWorld`, `FluidField`, and `GridSpace` coordinates without hidden global conversions.
4. **Native pass & depth ownership:**
   - Add `depth?: boolean | 'sampleable' | 'renderbuffer'` to `RenderTextureOptions` so spatial passes that do not sample `DepthTexture` can use **4x MSAA + hardware depth** on both WebGL2 (`DEPTH24_STENCIL8` multisample renderbuffer) and WebGPU (`4x depth24plus-stencil8`).
   - Add `Texture2DArray` as a first-class core `Texture` sibling (backed by `GL_TEXTURE_2D_ARRAY` and `GPUTexture` `2d-array`), immediately benefiting both `@codexo/exojs/spatial` and future 2D tilemap/sprite batching.

---

## 8. Public API Proposals with Concrete Usage Examples

### 8.1 Minimal `@codexo/exojs/renderer-sdk` Additions (Core Prerequisites)

```ts
// Proposed additions to @codexo/exojs/renderer-sdk (small, stable, zero 2D overhead)
export interface RenderPassDepthScope {
  beginDepthPass(options?: { clearDepth?: number }): void;
  endDepthPass(): void;
}

export interface GpuResourceAccountingHandle {
  allocate(bytes: number): void;
  free(bytes: number): void;
  recordBufferUpload(bytes: number): void;
}

// On RenderBackend:
// - flushPending(): this          (promote from @internal)
// - readonly accounting: GpuResourceAccountingHandle
// On RenderTextureOptions:
// - depth?: boolean | 'sampleable' | 'renderbuffer'   ('renderbuffer' allows sampleCount: 4 MSAA!)
// New core texture primitive:
// - Texture2DArray (width, height, layerCount, format, uploadLayer(index, source))
```

### 8.2 `@codexo/exojs/spatial` Application-Facing API Examples

#### Example A — HD-2D Scene with Depth-Tested Animated Sprites, Bridge, Shadows & Native UI

```ts
import { Application, AnimationClip, AnimationController, Color, Label, Panel, Scene } from '@codexo/exojs';
import {
  Camera3D,
  DirectionalLight3D,
  Geometry3D,
  Mesh3D,
  Node3D,
  PointLight3D,
  SpatialMaterial,
  SpatialPass,
  SpatialView,
  Sprite3D,
} from '@codexo/exojs/spatial';

class LanternCrossingScene extends Scene {
  private readonly world3d = new Node3D('sanctuary');
  private readonly camera3d = new Camera3D({ fovY: 42, near: 0.3, far: 110 });
  private spatialPass!: SpatialPass;
  private hero!: Sprite3D;

  public override init(): void {
    const stoneMat = new SpatialMaterial({ map: this.loader.get(assets.stone), shadows: 'cast-receive' });
    const bridge = new Mesh3D(Geometry3D.fromData(bridgeData), stoneMat);
    this.world3d.addChild(bridge);

    // Native ExoJS Texture / Spritesheet rendered as a depth-tested cylindrical billboard
    this.hero = new Sprite3D(this.loader.get(assets.heroSheet), {
      billboard: 'cylindrical',
      alphaCutout: 0.45,
      castShadow: true,
    });
    this.hero.transform.setPosition(0, 2.1, 0);
    this.world3d.addChild(this.hero);

    const sun = new DirectionalLight3D({ direction: [-0.6, 0.8, 0.5], shadows: { mapSize: 1024, pcf: true } });
    const lantern = new PointLight3D({ color: Color.fromHex('#ffb84d'), radius: 7.5, intensity: 1.5 });
    this.hero.addChild(lantern);
    this.world3d.addChild(sun);

    const view = new SpatialView({
      camera: this.camera3d,
      root: this.world3d,
      clear: Color.fromHex('#16223a'),
      transparency: 'sorted', // or 'wboit' for intersecting stained glass / foliage
      msaa: 4,
    });
    this.spatialPass = new SpatialPass(view);

    // Ordinary native ExoJS UI composited crisp over the 3D scene
    const hud = new Panel({ width: 280, height: 72 }).setPosition(16, 16);
    hud.addChild(new Label('Lantern Crossing').setPosition(12, 12));
    this.ui.addChild(hud);
  }

  public override draw(context: DrawContext): void {
    this.spatialPass.execute(context);
  }
}
```

#### Example B — High-Population Instanced 3D, Multi-View Embedded in Native UI & 3D Picking

```ts
import { DockContainer, Panel } from '@codexo/exojs';
import {
  Camera3D,
  InstancedMesh3D,
  SpatialMaterial,
  SpatialPicker,
  SpatialView,
  SpatialViewportWidget,
  Texture2DArray,
} from '@codexo/exojs/spatial';

// 8,192 stained-glass panels across 16 textures in 1 draw call (persistent GPU storage + dirty ranges)
const glassArray = new Texture2DArray({ width: 64, height: 64, layers: stainedGlassLayers });
const glassMat = new SpatialMaterial({ mapArray: glassArray, transparency: 'wboit' });
const gallery = new InstancedMesh3D(quadGeo, glassMat, { capacity: 8192, frustumCulling: true });
gallery.setTransform(slot, pos, rot, scale); // Marks only 64-slot dirty block

// Embed a live top-down orthographic 3D minimap right inside ordinary ExoJS UI layout!
const minimapCamera = new Camera3D({ projection: 'orthographic', orthoHeight: 24 });
const minimapWidget = new SpatialViewportWidget({
  width: 216,
  height: 216,
  view: new SpatialView({ camera: minimapCamera, root: world3d }),
});
minimapPanel.addChild(minimapWidget);

// 3D raycast picking wired cleanly behind UI-first hit testing
const picker = new SpatialPicker(mainView);
const hit = picker.pickScreen(pointer.x, pointer.y); // { node, instanceIndex, point, distance }
```

#### Example C — Hybrid 2D Physics + 2D GPU FluidField Coupled into 3D via Explicit Adapter

```ts
import { PhysicsWorld } from '@codexo/exojs/physics';
import { FluidField } from '@codexo/exojs/vfx';
import { Mesh3D, PlaneXZAdapter, SpatialMaterial } from '@codexo/exojs/spatial';

const adapter = new PlaneXZAdapter({ groundY: 0, scale: 1 });
const physics = new PhysicsWorld({ gravity: { x: 0, y: 0 } });
const fluid = new FluidField({ width: 128, height: 128, bounds: { x: -9, y: -9, width: 18, height: 18 } });

// Sample live FluidField RenderTexture on the 3D arena floor (adapter handles backend Y orientation)
const floorSurface = new Mesh3D(
  arenaPlaneGeo,
  new SpatialMaterial({
    map: fluid.dye.texture,
    unlit: true,
    emissive: 1.4,
    uvTransform: adapter.textureUvTransform(app.backend),
  }),
);
```

---

## 9. RTX 5070 Ti Hardware Performance Qualification

### 9.1 Verified Adapter Provenance & Measurement Boundaries

- **Host OS / Browser:** Windows 11 x64, Playwright Chromium (`channel: 'chromium'`, `HeadlessChrome/153.0.0.0`, `--force-device-scale-factor=1 --enable-unsafe-webgpu`).
- **WebGL2 Adapter:** `ANGLE (NVIDIA, NVIDIA GeForce RTX 5070 Ti (0x00002C05) Direct3D11 vs_5_0 ps_5_0, D3D11)` — `EXT_disjoint_timer_query_webgl2: true`, `MAX_TEXTURE_IMAGE_UNITS: 16`, `MAX_ARRAY_TEXTURE_LAYERS: 2048`.
- **WebGPU Adapter:** `vendor: nvidia`, `architecture: blackwell`, `isFallbackAdapter: false`, `timestamp-query: true`, `maxSampledTexturesPerShaderStage: 48`, `maxTextureArrayLayers: 2048`.
- **Sampling protocol:** `960x600`, DPR `1`, `18` warmup frames + `60` measured frames per cell.
- **Important GPU timer scope note (transparency):** WebGPU `timestamp-query` brackets strictly the `GPURenderPassEncoder` GPU execution time (`0.015-0.103 ms`), excluding `queue.writeBuffer` staging. On Windows ANGLE D3D11, `EXT_disjoint_timer_query_webgl2` in ExoJS's `WebGl2GpuTimer` spans `beginFrame()` through `endFrame()`, which in `requestAnimationFrame`-paced runs captures the ~144 Hz compositor/VSync slot (`~6.8-6.9 ms` on multi-pass offscreen-to-swapchain frames, and `~7.1-9.8 ms` p95 on Three.js WebGL2 as well). Therefore, WebGL2 `gpuMedianMs` in the table below reflects VSync-bracketed GL elapsed time rather than raw shader compute time; CPU median/p95/p99, draw calls, upload bytes, and WebGPU hardware pass timestamps are directly comparable.

### 9.2 Dual-Backend Spatial Workloads (RTX 5070 Ti, 960x600)

| Workload (60 measured frames)                            | Backend | CPU Med (ms) | CPU p95 / p99 (ms) | GPU Med (ms) |      Spatial Draws | Visible / Culled | Instance Upload (B) | Order Upload (B) | Total Upload (B) | Accounted VRAM (MB) |
| -------------------------------------------------------- | ------- | -----------: | -----------------: | -----------: | -----------------: | ---------------: | ------------------: | ---------------: | ---------------: | ------------------: |
| **Static 4,096 opaque boxes**                            | WebGL2  |        `0.2` |        `0.3 / 0.3` |     `6.810*` |                `1` |      `4,096 / 0` |                 `0` |              `0` |            `528` |              `5.27` |
| **Static 4,096 opaque boxes**                            | WebGPU  |        `0.3` |        `0.4 / 0.5` |  **`0.058`** |                `1` |      `4,096 / 0` |                 `0` |              `0` |            `544` |              `4.87` |
| **Orbit 8,192 — PR #1284 full repack**                   | WebGL2  |        `0.6` |        `0.7 / 1.0` |     `6.900*` |                `1` |      `8,192 / 0` |           `786,432` |              `0` |        `786,960` |              `5.66` |
| **Orbit 8,192 — Persistent + `u32` index**               | WebGL2  |    **`0.3`** |        `0.4 / 0.4` |     `6.784*` |                `1` |      `8,192 / 0` |             **`0`** |          **`0`** |        **`528`** |              `5.66` |
| **Orbit 8,192 — PR #1284 full repack**                   | WebGPU  |        `0.9` |        `1.1 / 1.6` |      `0.099` |                `1` |      `8,192 / 0` |           `786,432` |              `0` |        `786,976` |              `5.26` |
| **Orbit 8,192 — Persistent + `u32` index**               | WebGPU  |    **`0.4`** |        `0.5 / 0.5` |  **`0.099`** |                `1` |      `8,192 / 0` |             **`0`** |          **`0`** |        **`544`** |              `5.26` |
| **Sparse 1% (82/8,192) — Full repack**                   | WebGL2  |        `0.4` |        `0.6 / 0.7` |     `6.919*` |                `1` |      `8,192 / 0` |           `786,432` |              `0` |        `786,960` |              `5.66` |
| **Sparse 1% (82/8,192) — Dirty-range**                   | WebGL2  |    **`0.1`** |        `0.2 / 0.3` |     `6.878*` |                `1` |      `8,192 / 0` |        **`12,288`** |              `0` |     **`12,816`** |              `5.66` |
| **Sparse 1% (82/8,192) — Full repack**                   | WebGPU  |        `0.8` |        `1.0 / 1.5` |      `0.101` |                `1` |      `8,192 / 0` |           `786,432` |              `0` |        `786,976` |              `5.26` |
| **Sparse 1% (82/8,192) — Dirty-range**                   | WebGPU  |    **`0.2`** |        `0.3 / 0.4` |  **`0.102`** |                `1` |      `8,192 / 0` |        **`12,288`** |              `0` |     **`12,832`** |              `5.26` |
| **Sparse 10% (820/8,192) — Dirty-range**                 | WebGL2  |        `0.3` |        `0.4 / 0.4` |     `6.856*` |                `1` |      `8,192 / 0` |            `79,872` |              `0` |         `80,400` |              `5.66` |
| **Sparse 10% (820/8,192) — Dirty-range**                 | WebGPU  |        `0.4` |        `0.5 / 0.5` |      `0.099` |                `1` |      `8,192 / 0` |            `79,872` |              `0` |         `80,416` |              `5.26` |
| **Wide field 8,192 — Culling OFF**                       | WebGPU  |        `0.2` |        `0.3 / 0.3` |      `0.088` |                `1` |      `8,192 / 0` |                 `0` |              `0` |            `544` |              `5.26` |
| **Wide field 8,192 — Culling ON + `u32`**                | WebGPU  |        `0.3` |        `0.4 / 0.4` |  **`0.047`** |                `1` |  `2,703 / 5,489` |             **`0`** |         `10,812` |         `11,356` |              `5.26` |
| **16-tex Transp 8,192 — Naive (PR #1284)**               | WebGL2  |        `8.3` |        `9.5 / 9.7` |     `8.487*` |        **`7,985`** |      `8,192 / 0` |                 `0` |         `32,768` |         `33,296` |              `5.70` |
| **16-tex Transp 8,192 — `Texture2DArray` sorted**        | WebGL2  |    **`0.6`** |        `0.7 / 0.9` |     `4.502*` |            **`1`** |      `8,192 / 0` |                 `0` |         `32,768` |         `33,296` |              `5.70` |
| **16-tex Transp 8,192 — WBOIT + `Texture2DArray`**       | WebGL2  |    **`0.2`** |        `0.3 / 0.3` |     `6.134*` |            **`2`** |      `8,192 / 0` |                 `0` |          **`0`** |        **`528`** |             `12.29` |
| **16-tex Transp 8,192 — Naive (PR #1284)**               | WebGPU  |        `1.1` |        `1.4 / 1.5` |      `0.056` |        **`7,985`** |      `8,192 / 0` |                 `0` |         `32,768` |         `33,312` |              `5.31` |
| **16-tex Transp 8,192 — `Texture2DArray` sorted**        | WebGPU  |    **`0.7`** |        `0.8 / 0.9` |  **`0.021`** |            **`1`** |      `8,192 / 0` |                 `0` |         `32,768` |         `33,312` |              `5.31` |
| **16-tex Transp 8,192 — WBOIT + `Texture2DArray`**       | WebGPU  |    **`0.3`** |        `0.4 / 0.4` |  **`0.036`** |            **`2`** |      `8,192 / 0` |                 `0` |          **`0`** |        **`544`** |             `11.90` |
| **Exp 1: HD-2D Sanctuary (Shadows + Fog + UI)**          | WebGL2  |        `0.8` |        `1.0 / 1.1` |     `6.794*` |               `11` |         `57 / 1` |            `18,432` |              `0` |         `18,960` |             `16.50` |
| **Exp 1: HD-2D Sanctuary (Shadows + Fog + UI)**          | WebGPU  |        `0.8` |        `1.0 / 1.0` |  **`0.049`** |               `11` |         `57 / 1` |             `3,072` |              `0` |          `3,776` |             `16.07` |
| **Exp 2: Spatial Observatory (Multi-View + WBOIT + UI)** | WebGL2  |        `1.4` |        `1.9 / 2.0` |     `6.909*` |               `21` |        `335 / 7` |            `12,288` |            `988` |         `14,332` |             `17.34` |
| **Exp 2: Spatial Observatory (Multi-View + WBOIT + UI)** | WebGPU  |    **`0.9`** |        `1.1 / 1.1` |  **`0.079`** |               `21` |        `336 / 6` |             `6,336` |            `992` |          `8,688` |             `16.91` |
| **Exp 3: Hybrid Forge (Physics + FluidField + 3D + UI)** | WebGL2  |        `0.9` |        `1.4 / 1.5` |     `6.936*` | `13` (`46` passes) |         `41 / 0` |            `24,576` |              `0` |         `25,104` |             `17.86` |
| **Exp 3: Hybrid Forge (Physics + FluidField + 3D + UI)** | WebGPU  |        `1.1` |     `2.6 / 18.2**` |  **`0.063`** | `13` (`49` passes) |         `41 / 0` |             `2,880` |              `0` |          `3,616` |             `17.41` |

_\*WebGL2 `EXT_disjoint_timer_query_webgl2` includes 144 Hz VSync/compositor idle interval on Windows ANGLE D3D11 (see §9.1)._  
_\*\*Exp 3 WebGPU `p99 = 18.2 ms` occurred on a single GC/fluid-step frame spike (`p50 = 1.1 ms`, `p95 = 2.6 ms`, `gpuP95 = 0.063 ms`)._

### 9.3 Matched Three.js r174 WebGL2 Reference Comparison (RTX 5070 Ti, 960x600)

| Matched Workload                   | Engine / Backend                                               |    CPU Med (ms) | CPU p95 / p99 (ms) |         GPU Med (ms) | Draw Calls | Notes                                                          |
| ---------------------------------- | -------------------------------------------------------------- | --------------: | -----------------: | -------------------: | ---------: | -------------------------------------------------------------- |
| **Static 4,096 opaque boxes**      | Three.js `r174` (WebGL2)                                       |           `0.1` |        `0.2 / 0.2` | `0.027` (`p95 7.17`) |        `1` | Single `InstancedMesh`                                         |
| **Static 4,096 opaque boxes**      | ExoJS Spatial (WebGL2 / WebGPU)                                |     `0.2 / 0.3` |        `0.3 / 0.4` |     `0.058` (WebGPU) |        `1` | Includes offscreen target composite to screen                  |
| **Orbit 8,192 opaque boxes**       | Three.js `r174` (WebGL2)                                       |           `0.1` |        `0.2 / 0.2` | `0.059` (`p95 7.18`) |        `1` | Single `InstancedMesh`                                         |
| **Orbit 8,192 opaque boxes**       | ExoJS Spatial (WebGL2 / WebGPU)                                |     `0.3 / 0.4` |        `0.4 / 0.5` |     `0.099` (WebGPU) |        `1` | Includes frustum culling check + offscreen composite           |
| **Sparse 1% (82/8,192) moving**    | Three.js `r174` (WebGL2, `addUpdateRange`)                     |           `0.2` |        `0.3 / 0.4` | `0.067` (`p95 9.81`) |        `1` | Explicit manual `addUpdateRange(0, 82*16)`                     |
| **Sparse 1% (82/8,192) moving**    | ExoJS Spatial (WebGL2 / WebGPU, automatic `DirtyRangeTracker`) | **`0.1 / 0.2`** |        `0.2 / 0.3` |     `0.102` (WebGPU) |        `1` | Automatic 64-slot block coalescing (`12.8 KB`)                 |
| **16-tex Transparent 8,192 quads** | Three.js `r174` (WebGL2, standard sorted `Mesh`es)             |         `203.9` |    `233.4 / 256.1` |            `196.965` |   `16,384` | Standard Three.js transparent sorting across 16 materials      |
| **16-tex Transparent 8,192 quads** | ExoJS Spatial (`Texture2DArray` sorted, WebGL2 / WebGPU)       | **`0.6 / 0.7`** |        `0.7 / 0.8` | **`0.021`** (WebGPU) |    **`1`** | **340x faster CPU than Three.js default sorted meshes**        |
| **16-tex Transparent 8,192 quads** | ExoJS Spatial (WBOIT + `Texture2DArray`, WebGL2 / WebGPU)      | **`0.2 / 0.3`** |        `0.3 / 0.4` | **`0.036`** (WebGPU) |    **`2`** | **1,020x faster CPU; zero sorting; intersecting transparency** |

### 9.4 Pure-2D Zero-Regression & Bundle Size Verification

| Variant (1,024 sprites, 128 moving) | Backend | CPU Med / p95 (ms) | GPU Med (ms) | Draws | Buffer Upload (B) | Accounted VRAM (B) |
| ----------------------------------- | ------- | -----------------: | -----------: | ----: | ----------------: | -----------------: |
| **Pristine Pure 2D**                | WebGL2  |        `0.4 / 0.6` |      `0.019` |   `2` |               `0` |        `2,856,660` |
| **Pure 2D + Unused Spatial Import** | WebGL2  |        `0.4 / 0.6` |      `0.019` |   `2` |               `0` |        `2,856,660` |
| **Pristine Pure 2D**                | WebGPU  |        `0.5 / 0.7` |      `0.016` |   `2` |           `4,160` |        `2,420,196` |
| **Pure 2D + Unused Spatial Import** | WebGPU  |        `0.5 / 0.7` |      `0.015` |   `2` |           `4,160` |        `2,420,196` |

- **Production Vite bundle delta (minified):** Pristine 2D `2,001,335 B` raw (`533,174 B` gz) vs Spatial Opt-In `2,075,289 B` raw (`552,718 B` gz) -> **`+73,954 B` raw / `+19,544 B` gzipped** for the entire dual-backend spatial engine (`math3d`, `Transform3D`, `Camera3D`, `InstancedLayer3D`, `DirtyRangeTracker`, `SpatialRenderer`, GLSL + WGSL shaders, shadow mapping, `Texture2DArray`, and WBOIT). Pure 2D consumers that do not import `@codexo/exojs/spatial` pay **0 bytes**.

---

## 10. Implementation Roadmap with Dependencies & Acceptance Criteria

### Phase 0 — Core Correctness & Parity Fixes (1-2 PRs, ~1 week)

- **Scope:**
  1. Fix WebGPU clear-only `{ depth: true }` target bug (`WebGpuPassCoordinator.ts:333, 803` — consume `_depthClearPending` even when a cleared pass has zero depth-writing draws).
  2. Fix WebGL2 `depthStencilTexture` unbind gap in `_releaseSampledAttachments` (`WebGl2Backend.ts:2186-2214`).
  3. Reconcile remaining upload/VRAM accounting discrepancies (WebGL2 empty `RenderTexture` & normalized image uploads; WebGPU `RenderTexture.source` & `WebGpuStencilClipper` VRAM booking) and guard `WebGl2Backend.setDepthWrite` on `hasDepth`.
- **Acceptance criteria:** Dual-backend browser parity test for clear-only depth targets passes on Chromium & Firefox WebGL2/WebGPU; zero accounted-byte leak on unbound depth-target cycles; zero regression on existing CI gates.

### Phase 1 — Minimal Core Spatial & SDK Prerequisites (2-3 PRs, ~2 weeks)

- **Dependencies:** Phase 0.
- **Scope:**
  1. Promote `flushPending()`, `GpuResourceAccountingHandle`, and `RenderPassDepthScope` (`beginDepthPass`/`endDepthPass`) to `@codexo/exojs/renderer-sdk`.
  2. Add `depth?: boolean | 'sampleable' | 'renderbuffer'` on `RenderTextureOptions` so `'renderbuffer'` enables **4x MSAA + hardware depth** on both backends.
  3. Add core `Texture2DArray` resource (WebGL2 `GL_TEXTURE_2D_ARRAY`, WebGPU `2d-array`) + comparison sampler (`sampler_comparison`/`sampler2DShadow`) for hardware PCF shadows.
  4. Add `'quaternion'` channel kind to `AnimationPose` (`src/animation/AnimationPose.ts`) and lightweight `ComponentHost` seam so components can attach to both `Node2D` and `Node3D`.
- **Acceptance criteria:** Pure-2D structural/timing/bundle gates show 0% regression; `Texture2DArray` and MSAA-depth parity tests pass on WebGL2 + WebGPU; Naga 26.0.0 validates all WGSL shaders.

### Phase 2 — `@codexo/exojs/spatial` Foundation & HD-2D Core (4-5 PRs, ~4-6 weeks)

- **Dependencies:** Phase 1.
- **Scope:**
  1. `math3d` (`Vec3`, `Quat`, `Mat4`, `Aabb3`, `Ray3`, `Frustum3`, backend-aware clip-Z projections) + `Node3D`/`Transform3D` + `Camera3D`/`SpatialView`.
  2. `Geometry3D`, `Mesh3D`, `Sprite3D` (cylindrical/spherical billboards + alpha cutout), `InstancedMesh3D` (persistent camera-independent storage + `DirtyRangeTracker` + compact `u32` visibility/order buffer + `Texture2DArray` batching).
  3. `SpatialRenderer` / `SpatialPass`: opaque, alpha-cutout, back-to-front sorted multi-texture transparent, optional WBOIT MRT, directional PCF shadow map (`DepthTexture`), hemisphere + point lights, atmospheric fog.
  4. `SpatialPicker` (3D raycast behind UI-first `InteractionSystem`), `SpatialViewportWidget` (embedded 3D views in `Scene.ui`), and `PlaneXZAdapter` (coupling `PhysicsWorld`, `FluidField`, and `GridSpace` cleanly into 3D).
- **Acceptance criteria:**
  - Dual-backend pixel parity across all spatial features (depth, cutout, shadows, WBOIT, billboards, perspective/ortho, culling, multi-view, UI composition).
  - RTX 5070 Ti hardware benchmark gates: `<= 1` draw for 16-texture 8,192 sorted transparent objects via `Texture2DArray`, `0 B` instance upload during static orbit, `<= 16 KB` upload for 1% sparse updates on 8,192 instances, `<= 25 KB` gzipped opt-in bundle footprint, `0` pure-2D regressions.
  - Two complete Playground showcase games (one HD-2D adventure slice, one hybrid Physics+VFX spatial arena) passing visual acceptance.

### Phase 3 — Targeted Opt-In Spatial Satellites (Conditional Go/No-Go Gates)

- **Dependencies:** Phase 2 shipped & validated with real user adoption.
- **Independent opt-in packages (never bundled into Core or Phase 2):**
  1. **Static glTF/GLB Importer (`@codexo/exojs/gltf`):** Static indexed meshes, node hierarchies, `Texture` + KTX2 material maps (`AssetType` plugin). _Gate:_ only after Phase 2 material contract stabilizes.
  2. **Spatial Particles (`@codexo/exojs/spatial-particles`):** `vec3` WebGPU compute + indirect draw + `DepthTexture` soft-particle fade. _Gate:_ only when HD-2D/hybrid games outgrow planar `FluidField` + `Sprite3D` glows.
  3. **Skeletal Skinning, Morph Targets, Full PBR/IBL, CSM, or 3D Physics (Direction D):** Keep **out of scope** unless ExoJS explicitly decides to invest in a dedicated multi-quarter 3D engine track.
