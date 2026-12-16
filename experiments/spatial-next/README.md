# ExoJS Next-Generation Spatial Rendering Research & Experimental Evaluation

Independent architectural audit, native dual-backend WebGL2/WebGPU experimental implementation, RTX 5070 Ti hardware qualification, matched Three.js comparison, and production roadmap evaluated on ExoJS `next` baseline `e96da18a200a8b32fca191f794d6266eddf714ae` (post-PR #1286 Scene Foundation and post-PR #1285 Unified Native VFX).

All experimental code, shaders, tests, and benchmarks live strictly inside `experiments/spatial-next/`. Production `src/`, `packages/`, public exports, package manifests, lockfiles, and CI workflows are untouched.

## Executive Verdict

ExoJS should pursue a **layered, strictly opt-in `@codexo/exojs/spatial` package** delivering **Direction B (Depth-Aware Hybrid 2D/3D / HD-2D)** built cleanly on a **compact Direction C foundation** (`Node3D`/`Transform3D`, `Camera3D`/`SpatialView`, `Geometry3D`, `InstancedLayer3D`, `Sprite3D`, `Texture2DArray`, depth/WBOIT passes, and 3D raycast picking) while **explicitly preserving pure 2D semantics, memory footprint, and zero-overhead optionality**. It should **not** widen `SceneNode`/`Node2D` into 3D or commit to general-purpose 3D parity (Direction D) before Direction B/C-core proves demand.

Read the complete technical report in [`docs/REPORT.md`](./docs/REPORT.md).

## Key Verified Outcomes (NVIDIA GeForce RTX 5070 Ti, WebGL2 + WebGPU)

- **Bit-for-bit dual-backend correctness:** `11/11` browser pixel/depth/shadow/WBOIT/culling/picking/UI/disposal checks pass on both WebGL2 and WebGPU with identical readback values, plus `8/8` Node math/hierarchy/dirty-range unit tests and Naga 26.0.0 WGSL validation.
- **PR #1284 transparent fragmentation resolved:** 16-texture 8,192-object sorted transparency drops from **7,985 draws** (`8.3 ms` WebGL2 / `1.1 ms` WebGPU CPU; Three.js r174 standard sorted meshes: `16,384` draws, `203.9 ms` CPU / `196.97 ms` GPU) to **1 draw** (`0.6 ms` WebGL2 / `0.7 ms` WebGPU CPU, `0.021 ms` WebGPU GPU) with native `Texture2DArray`, and **2 draws / 0 CPU sort** (`0.2 ms` WebGL2 / `0.3 ms` WebGPU CPU, `528-544 B` upload) with WBOIT MRT.
- **PR #1284 culling/repack regression resolved:** Persistent camera-independent storage + compact `u32` visibility/order index buffer + 64-slot block-coalesced dirty-range uploads reduce 8,192-object orbit uploads from **786,960 B/frame** to **528-544 B/frame** (`1,447x` reduction), and 1% sparse motion from **786,960 B/frame** to **12,816-12,832 B/frame** (`61.3x` reduction), matching Three.js r174 `InstancedMesh.addUpdateRange` CPU time (`0.2 ms`).
- **PR #1284 baseline defects re-verified on `e96da18a2`:** Both previously confirmed WebGPU defects (unbound depth-target disposal leak and retained transform upload accounting) are **fixed** in PR #1286 (`0 B` delta across 4 unbound depth-target cycles). Our independent audit identified and reproduced a **new** production parity bug on `e96da18a2`: WebGPU clear-only `{ depth: true }` passes with zero depth-writing draws leave `DepthTexture` uncleared at `0.0` (while WebGL2 clears to `1.0`), plus a WebGL2 `depthStencilTexture` unbind gap in `_releaseSampledAttachments`.
- **Zero pure-2D regression:** Pristine 2D (1,024 sprites, 128 moving) versus unused spatial import produces identical draw calls (`2`), uploads (`0 B` WebGL2 / `4,160 B` WebGPU), GPU memory (`2,856,660 B` WebGL2 / `2,420,196 B` WebGPU), and CPU/GPU timing (`0.4 ms / 0.019 ms` WebGL2, `0.5 ms / 0.015-0.016 ms` WebGPU). Opting into the full spatial prototype adds `19,544 B` gzipped (`73,954 B` minified).

## Directory Structure

- `core/` — `math3d.ts`, `Transform3D.ts`, `Camera3D.ts`, `Geometry3D.ts`, `DirtyRangeTracker.ts`, `InstancedLayer3D.ts`, `SpatialMaterials.ts`, `SpatialRenderer.ts`, `ProceduralAssets.ts`, and dual-backend GLSL ES 3.00 / WGSL shaders under `core/shaders/`.
- `scenes/` — Three representative native ExoJS scenes:
  - `Hd2dSanctuaryScene.ts` (Experiment 1: HD-2D Lantern Crossing with animated 2D heroes walking over & under a curved stone arch bridge, PCF shadows, fog, point lights, native `Scene.ui`).
  - `SpatialObservatoryScene.ts` (Experiment 2: Native Spatial Observatory with indexed domes/columns/crystals/rings, WBOIT & sorted multi-texture stained glass, perspective/ortho switching, 3D raycast picking, and an embedded orthographic 3D minimap inside a native UI `Panel`).
  - `HybridForgeScene.ts` (Experiment 3: Hybrid Simulation coupling live `@codexo/exojs/physics` rigid bodies and live `@codexo/exojs/vfx` 128x128 GPU `FluidField` via an explicit `PlaneXZAdapter`, plus `AnimationController` and `Scene.ui`).
- `bench/` — `math3d.test.ts`, `correctness.ts`, `workloads.ts`, `pure2d.ts`, `threeMatched.ts`, interactive `lab.html`, and the automated hardware qualification runner `run-suite.ts`.
- `docs/REPORT.md` — Complete 10-deliverable architectural, experimental, performance, API, and roadmap report.

## Reproduction Commands

Run from the repository (or worktree) root after `pnpm install` and `pnpm build:tooling`:

```sh
# 1. Strict TypeScript check on experimental spatial code
pnpm exec tsc --noEmit -p experiments/spatial-next/tsconfig.json

# 2. Validate WGSL shaders with Naga 26.0.0
naga experiments/spatial-next/core/shaders/spatial.wgsl
naga experiments/spatial-next/core/shaders/wboitComposite.wgsl

# 3. Node math, frustum, raycast, Transform3D, and DirtyRangeTracker unit tests
node --import tsx experiments/spatial-next/bench/math3d.test.ts

# 4. Dual-backend (WebGL2 + WebGPU) pixel/resource correctness suite on hardware GPU
node --import tsx experiments/spatial-next/bench/run-suite.ts --mode correctness

# 5. Full 14-workload WebGL2 + WebGPU hardware benchmark suite (warmup=18, frames=60)
node --import tsx experiments/spatial-next/bench/run-suite.ts --mode bench --warmup 18 --frames 60

# 6. Pure-2D control verification & production bundle footprint check
node --import tsx experiments/spatial-next/bench/run-suite.ts --mode pure2d
node --import tsx experiments/spatial-next/bench/run-suite.ts --mode bundle

# 7. Capture screenshots & WebM/GIF motion clips (writes untracked visual-review artifacts; pass --out-dir to override)
node --import tsx experiments/spatial-next/bench/run-suite.ts --mode visuals

# 8. Optional matched Three.js r174 comparison (install pinned three@0.174.0 in an untracked directory)
node --import tsx experiments/spatial-next/bench/run-suite.ts --mode three --three <path/to/three.module.js>
```
