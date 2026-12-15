# Native spatial qualification

The spatial qualification tools exercise the production public API through the actual `Application` frame loop, including offscreen spatial targets, ordinary native 2D composition and the final output transform. They do not embed another renderer into ExoJS. An optional, separately installed Three.js package is used only as an independent benchmark reference.

For the competitive comparisons across Three.js, Babylon.js and PlayCanvas, use [the canonical native 3D benchmark](../../packages/exojs-bench/docs/spatial-comparison.md). The qualification instructions below retain the original workloads, reference variants and release evidence contract.

## Required inputs and evidence

Use two independent checkouts: the production candidate and the exact production baseline selected for review. Build each checkout with its own dependencies and generated output. Record the base commit before implementation; do not silently substitute a later baseline. Fetch and reconcile any concurrently completed prerequisite work before the final candidate build.

For a continuation, add `--previous-candidate /path/to/earlier-candidate` to include a third independent native checkout. The `previous` arm has its own source identity and compiled payloads, rotates alongside the original baseline and new candidate, and retains exact RGB comparison and matching native draw-callback boundaries. This option does not change the default two-arm campaign or substitute the earlier candidate for the original baseline. Five repetitions rotate every arm through every position when both Three.js references are present; shorter campaigns retain their recorded partial rotation.

When Core hardening merges during implementation, retain the original baseline and its measurements. Also build an independent checkout of the hardened `next` used by the final candidate, and use that matching Core baseline for the final pure 2D comparison. This distinguishes the spatial implementation's effects from independently delivered Core improvements.

The harness records exact Git heads and trees, tracked diff hashes, dirty status, source stamps, package and lock hashes, the runner hash, compiled and served bundle hashes, browser version, launch flags, active adapter identity and raw frame observations. Every attempt requires a new output directory. Failed attempts, screenshots, logs and previously recorded measurements remain recoverable. A failing correctness, adapter, image or completion check produces a nonzero process exit status.

Physical mode requires clean checkouts and fresh distributions. `--source --allow-dirty` is an explicitly labeled software diagnostic. Its shader strings and bundle sizes are not measurements of the shipped distribution. A later source or configuration change invalidates final build evidence even if earlier source diagnostics passed.

```sh
# In each independently provisioned checkout:
pnpm install --frozen-lockfile
pnpm build:all
node --import tsx scripts/check-dist-fresh.ts
pnpm size
```

The existing size limits remain authoritative. The qualification tools never modify them.

## Canonical physical RTX 5070 Ti run

Use the actual RTX 5070 Ti, a supported Chromium build and a normal display session. Record driver and operating system versions, power settings, monitor refresh rate, browser binary/hash, temperature and other significant host activity alongside the report. Close GPU-heavy applications and other benchmark/browser suites. Keep power, browser, viewport, display configuration and tracing settings identical across arms. Do not select a software Vulkan implementation or force SwiftShader for this procedure.

The adapter check reads the device actually used by each cell. A masked identity, fallback adapter, software renderer or unexpected device fails physical qualification. A label in an older research report is not evidence for the current candidate.

Install the reference into a benchmark-only directory, outside the engine's dependency graph. The current production reference is pinned to Three.js 0.187.0 (r187), verified on 2026-12-13 against the [npm registry](https://registry.npmjs.org/three/latest) and the [official release](https://github.com/mrdoob/three.js/releases/tag/r187). Updating this pin requires a new recorded comparison and pixel-parity check.

The original research and early source diagnostics used Three.js 0.174.0 (r174). Preserve that package, its raw receipts and its version labels as historical evidence. Keep r174 and r187 reports in separate output directories and do not pool their performance numbers or inherit visual-parity conclusions across versions.

```sh
npm install --prefix /path/to/three-reference --no-save --ignore-scripts --package-lock=false three@0.187.0

# Full workload/counter campaign with optional GPU timers enabled.
# Run from the candidate checkout. Both checkouts must already be built.
node --import tsx scripts/qualification/spatial/run.ts \
  --baseline /path/to/baseline-checkout \
  --scenarios all --counts 1000,10000 \
  --width 960 --height 600 --warmup 60 --frames 180 --repeats 3 \
  --backends webgl2,webgpu --expect-adapter 'RTX 5070 Ti' \
  --three-module /path/to/three-reference/node_modules/three/build/three.module.js \
  --executable-path /path/to/chromium \
  --output /path/to/evidence/rtx5070ti-production
```

The canonical full run includes 23 spatial workloads and four pure 2D workloads. Baseline and candidate are independently compiled for both spatial and 2D scenarios. Workload order and the combined arm order rotate across repetitions. Supported matched Three.js workloads add both idiomatic and range-update references to the same campaign. Raw cells and the range of paired repeat ratios remain available, including slower candidate results. Do not combine source and distribution runs, hardware and software runs, allocation-profile runs and ordinary timing runs, or different workloads into one performance claim.

Run the paired CPU comparison separately with GPU timers disabled in every arm. This matches the engine's ordinary GPU-timing default while retaining native frame accounting and the disclosed Three.js upload counters. Keep its output separate from the timer-enabled campaign:

```sh
node --import tsx scripts/qualification/spatial/run.ts \
  --baseline /path/to/baseline-checkout \
  --scenarios 2d-static,2d-camera,2d-sparse,2d-graphics-camera,static,camera,sparse,full-dynamic \
  --counts 1000,10000 --width 960 --height 600 \
  --warmup 60 --frames 180 --repeats 3 --disable-gpu-timing \
  --backends webgl2,webgpu --expect-adapter 'RTX 5070 Ti' \
  --three-module /path/to/three-reference/node_modules/three/build/three.module.js \
  --executable-path /path/to/chromium \
  --output /path/to/evidence/rtx5070ti-cpu
```

For capacity edge diagnostics use `--counts 1,3,7,63,64,65,257` with `--scenarios static,camera,sparse,churn`. The browser regression suites cover empty/small populations, selected incremental growth cases, disposal and device loss; their finite cases include selected capacities from zero through 129 and sparse updates in a 10,000-instance population. These cases do not establish an adapter's maximum capacity.

Record larger capacity diagnostics separately, including the tested count, actual adapter, allocation outcome and resource counters. For example, `--counts 100000 --scenarios static,camera --warmup 2 --frames 3 --repeats 1` preallocates 100,000 slots through `initialCapacity`; it does not exercise incremental growth to that count. A successful software-adapter run would establish only that tested preallocated case, not reliable throughput or a universal maximum. Preserve failures and state the tested boundary instead of extrapolating beyond it.

## Workloads

| Scenario             | Production representation and measured change                                                                                                                                                                                                                                                                                                                                   |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `static`             | One native `InstancedMesh3D`, persistent unchanged matrices, fixed camera.                                                                                                                                                                                                                                                                                                      |
| `camera`             | Identical instances, moving perspective camera only. Unchanged instance uploads must remain zero.                                                                                                                                                                                                                                                                               |
| `sparse`             | One percent of instance matrices change each frame, scattered with deterministic strides.                                                                                                                                                                                                                                                                                       |
| `full-dynamic`       | Every instance matrix changes each frame.                                                                                                                                                                                                                                                                                                                                       |
| `graph-static`       | Ordinary directly parented `Mesh3D` nodes, unchanged world.                                                                                                                                                                                                                                                                                                                     |
| `graph-sparse`       | One percent of ordinary spatial nodes move each frame.                                                                                                                                                                                                                                                                                                                          |
| `hierarchy`          | Groups of 128 meshes move through parent transforms.                                                                                                                                                                                                                                                                                                                            |
| `multi-view`         | Two independent moving cameras prepare one unchanged root once, render two half-width targets and compose both.                                                                                                                                                                                                                                                                 |
| `culling`            | The population spans a wider region while the camera moves; native per-instance frustum rejection is enabled.                                                                                                                                                                                                                                                                   |
| `materials`          | Ordinary mesh nodes share 16 materials with 16 deterministic textures.                                                                                                                                                                                                                                                                                                          |
| `texture-array`      | A native instanced population selects among 16 layers of a 32 by 32 texture array.                                                                                                                                                                                                                                                                                              |
| `sorted`             | Depth-tested transparent quads, opacity 0.48, sorted submission.                                                                                                                                                                                                                                                                                                                |
| `wboit`              | The same transparent geometry and opacity, approximate weighted blended OIT with the reported native execution path/fallback.                                                                                                                                                                                                                                                   |
| `shadows`            | Lit boxes and ground, one directional shadow map at 1024 by 1024.                                                                                                                                                                                                                                                                                                               |
| `churn`              | One percent of stable instance slots are removed and reinserted each frame.                                                                                                                                                                                                                                                                                                     |
| `graph-churn`        | One percent of ordinary spatial mesh nodes are destroyed and recreated each frame, retaining borrowed geometry/materials.                                                                                                                                                                                                                                                       |
| `hybrid`             | Static instance population plus native UI, 12 dynamic planar physics bodies, four walls, 12 analytic fluid obstacles, a 64 by 64 live fluid field with eight pressure iterations, 256-capacity native particles, offscreen effects and zero-copy field sampling. Simulations advance by a fixed 1/60 second per measured frame. This is explicit XZ presentation of 2D physics. |
| `2d-static`          | Ordinary native textured sprites with fixed transforms and view.                                                                                                                                                                                                                                                                                                                |
| `2d-camera`          | The same ordinary sprite population with a moving native 2D view.                                                                                                                                                                                                                                                                                                               |
| `2d-sparse`          | One percent of ordinary sprite transforms change each frame.                                                                                                                                                                                                                                                                                                                    |
| `2d-graphics-camera` | Retained native rectangular graphics and a moving 2D view.                                                                                                                                                                                                                                                                                                                      |

Additional retained workloads isolate changes that the broad hierarchy case cannot attribute:

| Scenario                | Change and retained structure                                                                |
| ----------------------- | -------------------------------------------------------------------------------------------- |
| `graph-full-dynamic`    | Every ordinary Mesh3D leaf transform changes.                                                |
| `hierarchy-static`      | Unchanged groups of 128 ordinary meshes.                                                     |
| `hierarchy-sparse`      | One percent of 128-leaf parent groups move; a partial last group keeps its exact population. |
| `hierarchy-deep`        | Moving groups beneath 64 shared ancestors.                                                   |
| `hierarchy-deep-static` | The same deep structure without world mutations.                                             |
| `multi-view-shadows`    | Two moving cameras, unchanged casters and one shared directional light.                      |

Spatial box workloads use indexed, centered 0.75-unit cubes, 12 triangles each, 1.25-unit spacing, no baked AO, a 48-degree vertical perspective, near plane 0.1 and far plane `max(200, extent * 10)`. The orbit has yaw 0.35, pitch 0.72 radians and distance `extent * 1.4`. All frames use DPR 1 and no MSAA. The report retains effective counts, dimensions, view count and material settings.

The transparent workloads use 1.2-unit quads at 0.8-unit spacing with seven slightly separated depth layers. WBOIT is an approximation; neither its image nor its GPU cost is asserted to be equivalent to exact general transparency or to sorted blending. The renderer regression suites separately test intersections, depth rejection and capability-dependent behavior.

## Fair Three.js reference

`--three-module` adds WebGL2 comparisons for `static`, `camera`, `sparse` and `full-dynamic`. It does not claim Three.js WebGPU, transparency, lighting or shadow parity. Both compared engines disable culling for these four cells, and the camera encloses the population. Standalone ExoJS cells use native per-instance culling; the separate `culling` workload measures that mechanism.

Both engines render the same centered indexed box geometry, scale, transforms, object color, clear color, camera and viewport. Materials are opaque and unlit. Each renders into an sRGB eight-bit offscreen target with depth, composites it with the same small 2D UI rectangle into a second sRGB working target, and applies one final sRGB output pass to the canvas. No tone mapping is enabled. The native reference uses `InstancedMesh` and `MeshBasicMaterial`, not a deliberately inefficient draw-per-object setup.

Two Three.js update modes are recorded:

- `three-idiomatic`: `setMatrixAt` plus `instanceMatrix.needsUpdate`, with `DynamicDrawUsage`.
- `three-ranges`: the same API with public `addUpdateRange` for the sparse case. Three merges the dirty component ranges itself. Fully dynamic updates still upload the full matrix buffer.

Actual WebGL buffer upload byte ranges are counted for the reference. This small instrumentation cost is part of its reported submission CPU time; it is disclosed rather than hidden. Native ExoJS counters already carry their own accounting cost. Uniform API calls and texture uploads are different categories, so instance bytes and native totals are reported separately. Three.js GPU byte allocation is left unknown instead of estimating it from a count of resources.

Cross-engine CPU comparisons use `cpuFrameMs`, which includes deterministic updates and the complete rendering/output interval. `sceneDrawSubmissionMs` has different engine boundaries: native `Scene.draw` can finish before automatic UI and final output, while the Three.js interval includes its complete render submission. Accordingly, Three/native `submissionRatio` values are `null`; same-engine 2D baseline/candidate ratios retain their matching native interval. Ratios divide the candidate median by the reference median within the same repetition, so values above one indicate higher candidate CPU cost. Deltas are candidate minus reference. Summaries retain the range of repeat ratios; they are not pooled frame samples or confidence intervals.

The final deterministic screenshots are compared after rendering has stopped and the GPU has completed. Pure 2D baseline/candidate output must match every RGB pixel exactly. The independent engine comparison allows at most RGB RMSE 1 and at most 0.1 percent of pixels with a channel difference above two, accommodating only narrow raster-edge rounding. The reports retain exact errors. The historical r174 source reference achieved exact equality; the current r187 reference must independently pass the same checks. Failed image qualification invalidates the comparison regardless of attractive timing numbers.

## Measurement boundaries

| Recorded quantity                         | Meaning and limitation                                                                                                                                                                                                                                                                                                  |
| ----------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `cpuFrameMs`                              | Actual CPU frame duration from the native Application; Three records its corresponding update plus full submission loop. Includes the native output transform, not just spatial draw submission.                                                                                                                        |
| `sceneUpdateMs`                           | The scenario's deterministic mutation/simulation work.                                                                                                                                                                                                                                                                  |
| `sceneDrawSubmissionMs`                   | Native spatial views/composition/VFX inside `Scene.draw`; automatic UI/output can occur outside it. Three records its full render submission. Raw values retain their own scopes; cross-engine submission ratios are null.                                                                                              |
| `rawFrameDeltaMs`                         | Actual RAF pacing interval, not GPU execution or total input-to-display latency.                                                                                                                                                                                                                                        |
| `latestAvailableNativeGpuMs`              | Last asynchronously resolved native GPU sample. It can trail and repeat across frames. GL covers its command stream, including uploads; WebGPU sums coordinated render passes and excludes visibility compute and queue uploads. Missing GPU timers remain null. These backend boundaries must not be directly equated. |
| `queueDrainWallMs`                        | One completion snapshot captured after measured frames and before Scene stop/teardown. Wall time still includes queued work, scheduling, polling and overlapping stop work. Never GPU execution time.                                                                                                                   |
| `bufferUploadBytes`, `textureUploadBytes` | Native frame counters. No GPU readback occurs inside measured benchmark frames. Optional asynchronous GPU timing is separate.                                                                                                                                                                                           |
| `spatial.*UploadedBytes`                  | Attribution to geometry, persistent instance data, ordering indices, uniforms and texture arrays. They are subsets of native totals, not additional traffic.                                                                                                                                                            |
| `drawCalls` / spatial counters            | Native totals already include spatial draws, clear triangles and OIT composition. Do not add them together.                                                                                                                                                                                                             |
| `nativeGpuMemoryBytes`                    | Supported native allocation accounting, not physical VRAM measurement. Spatial private-memory counters are a subset. Three reports null byte estimates.                                                                                                                                                                 |
| `jsHeapUsedBytes`                         | Browser heap occupancy, including engine, harness and retained samples. It is not allocation rate or proof of zero allocations.                                                                                                                                                                                         |
| `startupMs`, `sceneCreationMs`            | Application startup and scenario construction wall time. Neither is GPU execution time. Initial frame samples preserve shader/resource warmup effects.                                                                                                                                                                  |

The same immutable world must not acquire nonzero unchanged-instance uploads during `static`, `camera`, `graph-static` or `multi-view`. Its shared preparation counter must remain constant after warmup. These are failing correctness assertions, not expected benchmark outcomes silently written into a summary.

The native harness inserts and flushes its WebGL fence, or captures WebGPU's submitted-work promise, synchronously before `Application.stop()` can unload the scene and release resources. It then stops the loop and awaits that already captured boundary. Synchronous stop errors, rejected completion probes and lifecycle/device errors reported while waiting remain failures; successful completion never replaces a failed observation. The unchanged GL deadline is 30 seconds. A native `completionBoundary` metadata field identifies this corrected ordering.

Earlier native campaigns without `completionBoundary` metadata captured completion after Scene stop. Their measured CPU frames, upload counters and RGB comparisons precede teardown and remain valid for their recorded configuration. Their completion-fence failures and queue-drain wall times also include that lifecycle boundary and must retain this caveat; they do not isolate shader execution or a physical GPU bottleneck. All historical raw results remain preserved.

An uncaptured GPU validation-error collection must be empty when present. Nonempty or malformed collections fail the cell without clearing its raw evidence. The Markdown summary reports the overall status, including a failed pixel comparison after otherwise completed cells.

Native GPU timing is off by default. This harness explicitly requests it unless `--disable-gpu-timing` is supplied, and records actual availability per cell. Three.js GPU timing is also harness-only instrumentation. Both WebGL2 paths use elapsed queries, but their observer work is not identical: native timing opens a query each frame and drains all ready results at frame end; the reference polls one previous result at frame start and limits pending queries to eight. Native WebGPU timing instead uses per-pass timestamp pairs and pooled resolve/readback buffers. Enabled instrumentation contributes CPU and allocation cost and must not be attributed to ordinary default engine behavior. `--disable-gpu-timing` disables the timers in both compared arms; upload counters and normal frame accounting remain active. Keep timer-enabled GPU observations separate from timer-disabled CPU comparisons.

Startup timing begins before constructing the native `Application` or the reference `WebGLRenderer` and ends after scenario setup. Module loading/evaluation is outside both measurements. `sceneCreationMs` records the authored native `Scene.init` construction block or the reference scene-construction block; shared application services and context creation belong to the wider startup interval. Initial frame samples separately retain shader/resource warmup. Earlier diagnostic reports that excluded native Application construction are labeled with a startup-boundary note and are not used for a native/Three startup comparison.

For allocation investigation, run a separate `--allocation-profile --disable-gpu-timing` capture. It saves the raw CDP sampled allocation profile, including startup and harness/reporting allocations, and explicitly marks timing as perturbed. Disabling GPU timing removes its harness-only query objects from this ordinary-default investigation. Examine allocation stacks and retained heap independently; do not subtract unknown harness overhead or claim an allocation-free engine from a flat heap-size sample. GPU hardware tracing and display/input latency measurement require separate tools and captures; this runner makes no presentation-latency claim.

For CPU attribution, use a separate `--cpu-profile --disable-gpu-timing` capture. CPU and allocation sampling cannot be enabled together. The runner preserves the full CDP `.cpuprofile` at a requested 100-microsecond sampling interval, including startup, warmup, measured frames, reporting and teardown. It also records measured-frame page-clock intervals and Chromium's monotonic clock origin, then writes `.cpu-summary.json` with complete-capture, measured-frame, scene-mutation and scene-draw summaries. The raw profiles and source maps remain available for independent inspection. Host load averages and free memory are recorded before and after each cell; these observations do not prove exclusive access to the host.

The native profile envelope starts at `Application.update` entry and ends at the benchmark scene's `postFrame` observation, so it includes earlier application post-frame work. Its separate final endpoint includes reporting and final teardown. It is not a replacement for the existing, narrower native `cpuFrameMs` statistic. The independent reference records its own corresponding frame and update/draw intervals. Self time is sampled leaf attribution; inclusive time also includes callees, and inclusive rows must not be added together. Intervals are clipped to measured windows without extrapolating unsampled time. Sampling, interval collection and profiler metadata writes perturb these runs. Use ordinary timer-disabled runs for final CPU comparisons. Profiling instrumentation is compiled out when the option is absent.

Chromium profiles can contain tiny negative sample-clock deltas. The summary retains the original cumulative timestamps and attributes only the interval beyond the previous maximum timestamp, so overlapping spans receive no duplicate or negative duration. Raw profiles remain unchanged. Every summary reports the backward-delta count, total backward microseconds, maximum retreat, skipped zero/overlapping samples, effective observed interval and unobserved tail. A retreat above 10 microseconds or total backward time above 0.1 percent of the observed interval flags the analysis as unreliable and fails that profiling cell after saving its evidence. These conservative diagnostic limits are not claims about profiler accuracy. Nonfinite values, invalid sample arrays and timestamps outside the capture remain errors.

## Hierarchy mutation and preparation CPU campaign

The independent hierarchy runner compiles each checkout's Core and Spatial source into its own payload and launches a fresh child process for each arm, count and shape. This is a source CPU campaign: it measures mutation, preparation, initial construction/preparation and teardown separately, without a renderer, GPU execution, queue completion or presentation measurement. Preserve its source, payload, workload, lockfile and working-diff hashes. Do not equate its results with the complete browser frames above.

```bash
node --import tsx scripts/qualification/spatial/hierarchy-cpu.ts \
  --baseline /path/to/original-spatial \
  --previous-candidate /path/to/previous-candidate \
  --candidate /path/to/optimized-candidate \
  --counts 1000,10000,100000 --shapes flat,deep \
  --repeats 3 --warmup 3 --frames 9 \
  --output /path/to/evidence/hierarchy-cpu
```

The workloads distinguish reusing living nodes through detach/reattach from actual destroy/create churn. They also cover per-mesh sparse/dense appearance changes, shared material edits, regrouping, reparenting, borrowed geometry replacement and actual material replacement. The browser `materials` scenario measures static multiple-material groups; it is not an appearance-mutation workload. Keep mutation and preparation together when comparing total update cost, and report initial scene preparation separately from warm incremental updates.

Use a separate `--profile cold` or `--profile <scenario>` capture for CPU stacks. Profiled results are explicitly perturbed and must not replace the ordinary source CPU samples. `--allow-dirty` is available for diagnostics and retains the actual working-diff identity. Final qualification uses clean independent checkouts. Run this campaign sequentially with browser timing rather than competing for the host CPU.

## CPU/GPU visibility crossover and large populations

Run the same frozen candidate with `--visibility cpu` and `--visibility gpu`, keeping counts, cameras, pixel output, warmup and timing settings identical. The harness imports the optional GPU provider only when available; the original baseline records its missing provider and continues through its own CPU path. Compare candidate payload hashes before interpreting the pair. For example, on the RTX 5070 Ti:

```sh
node --import tsx scripts/qualification/spatial/run.ts \
  --scenarios static,camera,culling --counts 1000,4096,16384,65536,100000 \
  --visibility cpu --backends webgpu --disable-gpu-timing \
  --width 960 --height 600 --warmup 60 --frames 180 --repeats 3 \
  --expect-adapter 'RTX 5070 Ti' --executable-path /path/to/chromium \
  --output /path/to/evidence/visibility-cpu

# Repeat unchanged, selecting --visibility gpu and a new output directory.
```

The GPU mode has no frame prerequisite readback. Its indirect instance counts remain device-resident; report CPU visible/culled values as unknown for GPU populations. `gpuVisibilityDispatches`, submitted candidates, indirect draws and helper-upload bytes describe the executed strategy. Static warm views should reuse the same selection; camera motion requires a new view selection. Sorted transparency and unsupported weighted/custom configurations must keep the documented CPU path even under a GPU request.

Choose automatic thresholds from target-device measurements of CPU work, compute/render time and workload visibility. A software-adapter crossover cannot set a universal hardware threshold. Preserve cases where CPU execution wins. GPU timings retain their declared backend boundary, and indirect counts are not GPU duration.

Qualify 100k ordinary meshes separately with `graph-static,graph-sparse,graph-full-dynamic,hierarchy-sparse,hierarchy-deep,graph-churn`, and 100k explicit populations with `static,camera,sparse,full-dynamic,culling,churn`. Capture construction/destruction and parent-motion costs independently from render submission. Record resource-limit failures rather than reducing counts in place or suppressing completion errors.

## Pure 2D preservation and package boundaries

The baseline and candidate run the same independently compiled 2D entry. Neither entry imports the spatial runtime. Their provenance requires the original eight-float transform row plus four-byte tint (36 bytes combined). The emitted bundle audit checks actual retained module bytes, not just source import spelling. The frame report also captures ordinary Scene/root/renderable own-field shapes, GPU memory, uploads, draw calls, exact output and per-repeat timing variation.

```sh
node --import tsx scripts/qualification/spatial/bundles.ts \
  --baseline /path/to/baseline-checkout --output /path/to/evidence/bundles

node --import tsx scripts/qualification/spatial/installed.ts \
  --output /path/to/evidence/installed-spatial

EXOJS_REQUIRE_PRODUCTION_BUILD=1 pnpm exec vitest run \
  --project release-dist test/release/spatial-installed-package.test.ts
```

`bundles.ts` preserves minified bytes, gzip level 9, Brotli quality 11, hashes and emitted-module metafiles for both baselines' complete consumers: plain Core, Core plus spatial math, Core plus spatial rendering and Core plus all spatial exports. A candidate with the optional GPU provider also measures that complete consumer. An ordinary 2D consumer must emit no spatial implementation or shader. A math-only consumer must emit no spatial renderer/shader. An ordinary spatial consumer must omit the optional visibility executor and compute shader. The approximately 20-25 kB compressed research target is a comparison target, not a budget override or a guaranteed production result.

The installed-package test packs the real built Core tarball and installs it offline outside the workspace. It checks strict Bundler and NodeNext declarations with no source paths and no `skipLibCheck`, spatial/2D component type admission and query inference, runtime geometry/hierarchy ownership, and actual tree-shaking of Sprite-only, Application and all-Core consumers. Math-only consumption must keep physics, VFX and spatial rendering absent.

Investigate meaningful 2D adverse results rather than averaging them away. Examine paired repetitions, variability, output equivalence, object shape, memory and upload counters. A shared software host is useful for correctness and counter invariants; it cannot establish absence of a material hardware performance regression.

## Software-adapter diagnostics

Software runs must use `--software`. They cannot set physical qualification, even when the adapter name is masked or resembles a real device. In environments where Chromium WebGPU offscreen contexts work but live canvas presentation loses the device, the established SwiftShader Vulkan recipe is available as `--software-vulkan`.

```sh
node --import tsx scripts/qualification/spatial/run.ts \
  --software --software-vulkan --source --allow-dirty \
  --executable-path /path/to/working/chromium \
  --scenarios all --counts 256 --width 640 --height 400 \
  --warmup 4 --frames 8 --repeats 1 \
  --output /path/to/evidence/software-source-diagnostic
```

This mode explicitly enables ANGLE SwiftShader and unsafe software support; the Vulkan option also selects SwiftShader Vulkan for live canvas presentation. It is never inherited by the physical procedure. The local HTTP server and browser live in the same runner process tree so container network namespaces cannot disconnect an independently launched preview server from its browser.

## Numerical and fragmented-upload follow-up

The independent competitive Spatial campaign in [PR #1307](https://github.com/Exoridus/ExoJS/pull/1307) supplies additional physical controls. Its frozen adapters use `setPositionFast`, orthographic cameras and complete native Application/SpatialView composition; the matrix-composition fixture above remains a separate workload. Preserve their source, executable, adapter and workload hashes rather than pooling the two execution boundaries. The sustained `sparse-changing` and `sparse-contiguous` controls reverse target positions on revisit; their analytic visual checkpoint is after the first revisit. A repeated same-value sparse setter is a different workload.

For numerical or upload changes, compare mutation plus preparation and complete frame costs. Record isolated arithmetic or transfer results only as attribution. Include changed-linear matrices as a control for position-only specialization, transformed parents, mirrored/sheared records, geometry replacement and failed-sync retries. Test fragmented updates above 256 runs as well as contiguous and dense changes; report actual bytes and API calls. Increasing fragmentation must not require an unbounded temporary array or silently lose edits between renderer owners. Software transfer crossover diagnostics do not establish a hardware strategy recommendation.

Geometry radius changes additionally require independent vertex containment at normal, subnormal and largest finite Float32 magnitudes. An exact binary-rational oracle can verify the squared inequality without reusing the implementation's square root as its reference. Public Float64 matrix/vector operations need their own domain proof before any corresponding shortcut is considered.

## Review disposition

Keep reports tied to the exact candidate and compiled payloads. Complete canonical repository gates, fresh builds, browser regressions, installed-package checks and applicable size gates independently of these benchmarks. Benchmark success does not replace architecture, resource ownership, visual, API or integration review. Draft PRs remain subject to maintainer acceptance.

If no physical RTX 5070 Ti is available, mark these outstanding explicitly: physical per-workload CPU/GPU distributions, driver-specific capability fallback and timer behavior, steady-state allocation profiling, large-population limits, memory-pressure behavior, output capture on the physical adapter, paired pure 2D regression qualification and presentation/input latency if claimed. Preserve software correctness/counter evidence without inheriting physical conclusions from old experiments.
