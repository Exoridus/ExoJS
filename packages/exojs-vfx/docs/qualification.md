# Native VFX qualification

Measurements below describe their recorded builds. Historical comparisons include the retired particle entry. Use [the current VFX entry](../README.md) for new code and [the asset format](asset-format.md) for supported layer data.

The maintained runner is [`scripts/qualification/vfx-performance.ts`](../../../scripts/qualification/vfx-performance.ts). It serves the built public Core and VFX modules, imports the actual Playground examples, and changes their native controls through `window.__EXO_VFX_EXAMPLE__`. It measures the complete scene: background, distortion composition, fluid simulation, field presentation, glow, foreground, and the native control panel. It does not substitute a stand-alone fluid shader or change the application's frame scheduling.

## Prepare a reproducible candidate

Use the candidate branch and a clean, committed checkout for hardware qualification. Install the repository's existing dependencies and Chromium, then build the runtime and generate the examples:

```sh
pnpm install --frozen-lockfile
pnpm exec playwright install chromium
pnpm build
pnpm examples:generate
git rev-parse HEAD
```

Pass the complete 40-character result from `git rev-parse HEAD` as `--sha` below. The runner verifies HEAD, the Core/runtime-module source stamp, generated-example synchronization, and every served runtime file's SHA-256. It rejects stale dist and checks that sources and served bytes remain unchanged through the run. It records the browser observer, report policy, host environment, exact settings, browser version, launch arguments, and actual device identity. A failed run preserves its report and fails the command.

The output directory must be new and below `.workspace`. Its default name includes a timestamp. Reports contain `report.json` with raw frame observations and `summary.md`. Preserve the entire JSON when publishing comparisons. Screenshots and videos are separate visual evidence and must not run concurrently with timing.

## RTX 5070 Ti hardware profiles

```sh
node --import tsx scripts/qualification/vfx-performance.ts \
  --sha <full-candidate-head> \
  --expect-adapter "RTX 5070 Ti" \
  --backends webgl2,webgpu \
  --scenarios black-hole,inferno,living-fog \
  --qualities low,balanced,high \
  --repeats 3 --warmup-frames 180 --frames 300 \
  --output .workspace/vfx-qualification/rtx5070ti-primary
```

Hardware runs use headed Chromium by default. Keep the application visible, use the same display refresh rate, and run no other GPU benchmarks or video captures concurrently. `--executable-path` can select an installed Chromium executable; its browser version and path are retained. `--headless` is explicit and must remain consistent across compared runs.

Adapter verification uses the **active ExoJS device**: `WEBGL_debug_renderer_info` on its WebGL2 context or `GPUDevice.adapterInfo` on its WebGPU device. It does not request another adapter and assume that ExoJS selected it. The device description must explicitly contain the expected model. Missing, privacy-masked, mismatched, software, and fallback identities fail hardware qualification. A WebGPU fallback to WebGL2 also fails a requested WebGPU profile. Browser privacy settings that hide the device label must be changed locally before hardware qualification; a guessed identity is insufficient.

`--expect-adapter` defaults to `RTX 5070 Ti`. It can name another physical GPU for a separate, accurately labeled hardware run. Do not combine data from different adapters, browser builds, headedness, display refresh rates, power states, or driver configurations as matched measurements. Record the driver version and local power/thermal conditions alongside the report; portable browser APIs do not expose a complete driver inventory.

Each profile uses a fresh browser context. Browser and driver shader caches are not purged, so startup observations describe a new application/context inside the same browser session, not a guaranteed cold driver. Quality order rotates across repetitions to expose simple ordering effects. The effects remain dynamic during the post-warmup sample window; the runner does not claim that a gaseous simulation reached a physical steady state.

## Package size budgets

`pnpm size` is the gate. It bundles each entry with size-limit's Rolldown backend, minifies it and reports gzip bytes. Core (`../index.js`) and the renderer SDK are ignored, so each value is the incremental cost of that import over Core. The installed-package test (`test/release/unified-vfx-package.test.ts`) uses Rolldown against an installed consumer and asserts module membership and byte identity, not sizes. Measurements from other bundlers or with different externals are not comparable to these limits.

Budgets are per capability, and each has an explicit import set:

| Entry                                       | Import set                                                                | Ceiling (gzip) |
| ------------------------------------------- | ------------------------------------------------------------------------- | -------------: |
| `@codexo/exojs/vfx`                         | everything                                                                |         125 KB |
| field feature set                           | `GpuField`, distortion, refraction, fluid, `FeedbackField`, `OpticalGlow` |        21.5 KB |
| field resource                              | `GpuField`                                                                |         2.2 KB |
| minimal particles (`/vfx` and `/particles`) | `ParticleSystem`, `BurstSpawn`, `ApplyForce`                              |          26 KB |
| distortion                                  | `DistortionField`, `DistortionPass`, `DistortionSource`                   |           9 KB |
| refraction                                  | `RefractionFilter`                                                        |           3 KB |
| fluid                                       | `FluidField`, `FluidRenderer`, `FluidSource`, `FluidObstacle`             |        12.5 KB |
| procedural transitions                      | Burn Away, Pixel Dissolve, Star Iris, Portal                              |           3 KB |
| energy beam                                 | `EnergyBeam`                                                              |         2.4 KB |
| composition                                 | `VisualEffect`, `EffectTimeline`, `VisualEffectSystem`                    |          40 KB |
| combined                                    | particles, fluid, distortion, `VisualEffect`                              |          50 KB |
| `@codexo/exojs/lighting/2d`                 | everything                                                                |          52 KB |
| Lightmap without cascades                   | `LightmapLighting`, `PointLight`, `SpotLight`, `PolygonOccluder`          |        22.6 KB |

The field feature set keeps the original 21.5 KB limit, which was set when the entry contained only that feature set. Capabilities added since then must stay opt-in for it to hold. For example, MacCormack transport is a separately imported `MacCormackAdvection` that rewrites the solver source in its own filter. Likewise, `MultigridPressure` brings its own shader and levels; only its 55-byte dispatch hook is in the field feature set.

Before this model, the unified candidate failed three budgets:

| Entry                               | Measured |  Limit |
| ----------------------------------- | -------: | -----: |
| full Lighting                       |   46,808 | 44,200 |
| Lightmap                            |   22,511 | 22,090 |
| `/vfx` aggregate (field-only limit) |   94,174 | 21,500 |

The final aggregate ceilings allow 125 KB for the unified VFX entry and 52 KB for Lighting. The unified entry includes signed-distance collision and surface sampling, conservative particle-fluid exchange, fused pressure solving, adaptive populations, checkpoint seeking and version 2 composition. Lighting includes participating media in the Radiance Cascades backend. Existing per-capability ceilings still guard selective imports, and the optional light layer remains in `/vfx/lighting`.

| Entry                                  | Gzip bytes | Ceiling in bytes | Headroom |
| -------------------------------------- | ---------: | ---------------: | -------: |
| Full VFX                               |    122,521 |          125,000 |    2,479 |
| Full Lighting                          |     50,330 |           52,000 |    1,670 |
| Optional VFX lighting layer            |        782 |            1,000 |      218 |
| Minimal particles through either entry |     25,557 |           26,000 |      443 |

The focused ownership and validation fixes add 303 gzip bytes to the full VFX entry. Lighting is unchanged from the pre-review build. The matching minimal-particle sizes complement the installed-package assertion that `/vfx` and `/particles` resolve identical bindings and produce identical consumer bundle bytes.

Rebuilding consecutive production milestones measured an increase of 4,645 bytes for the SDF and surface sampling group, including the beam thickness rename, 1,044 for checkpoints and attachments, 5,540 for exchange and pressure, 1,359 for the version 2 asset changes before adaptation, and 3,127 for adaptive execution. Radiance participating media increased full Lighting by 658 bytes. These are differences between complete minified gzip bundles in integration order. Gzip savings and shared code depend on the surrounding bundle.

The ceilings are upper bounds, not targets. The minimal particle consumer, for instance, measures about 25.1 KB, against 27.3 KB before the event dispatcher and the device-population driver became opt-in.

## Fluid pressure pass cost

This is a diagnostic measurement, not a qualification run. It used headless Chromium through the `browser-webgpu` Vitest project on an NVIDIA Blackwell adapter. The browser masked the device description, so the adapter was not verified. Each value is the wall time per fixed step of the default fluid configuration with one persistent source. Each sample spans 30 steps between `queue.onSubmittedWorkDone()` synchronizations, and the table reports the median of seven samples from one process. Pass counts are `stats.lastPasses`.

| Pressure solver     | Passes (128 / 256 / 512) | 128-square | 256-square | 512-square |
| ------------------- | -----------------------: | ---------: | ---------: | ---------: |
| Jacobi, 8 sweeps    |             19 / 19 / 19 |    2.09 ms |    2.06 ms |    2.02 ms |
| Jacobi, 32 sweeps   |             43 / 43 / 43 |    4.58 ms |    4.44 ms |    4.33 ms |
| Jacobi, 72 sweeps   |             83 / 83 / 83 |    8.51 ms |    8.54 ms |    8.15 ms |
| Jacobi, 128 sweeps  |          139 / 139 / 139 |   14.27 ms |   14.60 ms |   13.60 ms |
| Multigrid, 1 cycle  |             51 / 57 / 63 |    5.66 ms |    6.88 ms |    6.61 ms |
| Multigrid, 2 cycles |           94 / 106 / 118 |   10.07 ms |   11.83 ms |   12.43 ms |

Step time grows by about 0.10 ms per pass and barely changes from 128-square to 512-square. On this adapter, the solver is therefore bound by per-pass overhead, not by texel work. CPU submission (`stats.cpuSubmissionMs`) accounts for about 0.057 ms of each pass: 0.50 ms at 19 passes and 7.4 ms at 139 passes for 128-square. Coarse multigrid passes cost about the same as fullscreen ones. At 128-square, one cycle costs 1.24 times the default 32-sweep step and leaves about a quarter of its residual (see [the solver contract](solver.md#multigrid-pressure)).

Pass fusion was evaluated against this per-pass cost:

- **Divergence and the first Jacobi sweep.** A filter pass writes one target, and divergence and pressure are separate fields. The part that can be fused is therefore the zero-pressure reset: the first sweep from zero needs only the cell's own divergence. That saves one pass per projection. The predicted saving is about 0.1 ms, or 2% of the default 43-pass step, which is smaller than the 2 to 15% spread between the fastest and slowest samples of one configuration. It would also add solver shader text to the field feature set. It is not implemented.
- **Density and dye advection.** These are also two targets without multiple render targets in `ShaderFilter`, so fusing them saves at most one pass, with the same conclusion.
- **Several Jacobi sweeps per compute dispatch.** WebGPU workgroup memory with halo cells divides the pressure pass count several-fold, the only candidate with leverage when per-pass overhead dominates. It is implemented as the opt-in `ComputePressure` solver (see [Compute-fused pressure](#compute-fused-pressure)); the shared fragment path remains the default.

The measurement is reproducible with a temporary browser test that times `FluidField.simulate` as described. It is not kept in the suite because wall-time assertions are not stable in CI.

## Compute-fused pressure

Engineering diagnostic, not reportable qualification. `scripts/perf/fluid-pressure-benchmark.ts` drives the built `dist` in headless Chromium 153 through a production `Application` on the WebGPU backend. Each cell is a fresh field with one box obstacle and one radial source, stepped once; the divergence L2 norm after that step's projection comes from `diagnosticsField`. Timing is `FluidField.project` repeated 30 times per sample (3 on the software adapter) between `queue.onSubmittedWorkDone()` waits, median of 9 samples (3), per projection. CPU submission is the median `stats.cpuSubmissionMs`. No GPU timestamp queries were used: the solver's passes are interleaved with the engine's own pass coordinator, so wall time includes the six other projection passes, driver per-pass overhead and queue latency. Hardware is the machine's NVIDIA Blackwell adapter (vendor and architecture only; the device name is masked), software is Chromium's SwiftShader adapter (`isFallbackAdapter`) forced with `--use-webgpu-adapter=swiftshader`.

| 128-square, equal 32 sweeps | Passes | CPU submit | Hardware wall | SwiftShader wall | Residual |
| --------------------------- | -----: | ---------: | ------------: | ---------------: | -------: |
| Fragment Jacobi             |     38 |     1.4 ms |       6.92 ms |           565 ms |     19.4 |
| Fused, 1 sweep per dispatch |     39 |     0.3 ms |       1.70 ms |           639 ms |     19.4 |
| Fused, 2 sweeps             |     23 |     0.3 ms |       1.69 ms |           349 ms |     19.4 |
| Fused, 4 sweeps             |     15 |     0.2 ms |       1.66 ms |           243 ms |     19.4 |
| Fragment Jacobi, 64 sweeps  |     70 |     2.5 ms |      12.61 ms |          1045 ms |     15.5 |
| Fused, 64 sweeps            |     23 |     0.3 ms |       1.70 ms |           371 ms |     15.5 |
| Multigrid, 2 cycles         |     89 |     3.6 ms |      16.87 ms |           280 ms |     0.90 |

Across 64 to 512 cells per side on hardware the fused 32-sweep projection took 1.4 to 1.7 ms against 6.9 to 7.3 ms for the fragment loop (4.2 to 5.0 times faster), and CPU submission fell from 1.3 to 1.7 ms to 0.2 to 0.3 ms, with the same residual to three digits at every size. Hardware wall time is nearly flat in sweep count and fusion depth; it is dominated by the unfused projection passes and queue latency, so the diagnostic cannot rank sweep depths 1, 2 and 4 on this GPU, only show that none is worse. On SwiftShader at 128-square, 4 fused sweeps ran 2.3 times faster than the fragment loop and 64 and 128 cells per side both favored depth 4; depth 1 saved nothing. Multigrid remains far ahead in residual per sweep budget on both adapter classes. Memory: two float32 buffers (8 bytes per cell, 131072 bytes at 128-square) against none for the fragment loop; multigrid adds about 5.3 bytes per cell in RGBA16F levels plus twelve textures.

Residual against a CPU reference. A 32-square field with the box obstacle and the manufactured slow-plus-detail velocity of the multigrid test has an initial divergence norm of 1.612; the dense finite-volume reference solve leaves 6e-14. Residual divergence and maximum face-velocity error against that reference after one projection:

| Sweeps | Fragment residual (error, passes) | Fused residual (error, passes) |
| -----: | --------------------------------: | -----------------------------: |
|      8 |                 0.972 (0.180, 24) |              0.971 (0.180, 19) |
|     16 |                 0.640 (0.144, 32) |              0.638 (0.144, 21) |
|     32 |                 0.356 (0.108, 48) |              0.353 (0.108, 25) |
|     64 |                 0.249 (0.098, 80) |              0.247 (0.098, 33) |
|    128 |                0.198 (0.086, 144) |              0.196 (0.086, 49) |

The browser suite (`webgpu-fluid-pressure.test.ts`) asserts that fused residuals stay within 15% of the fragment loop at every budget with fewer passes, that 128 fused sweeps match the dense reference to 0.006 per face velocity around an anisotropic obstacle and to 0.01 on a 33 by 17 grid that is not a tile multiple at every fusion depth, and that all depths agree with each other. Boundary, wall and obstacle handling are the fragment stencil by construction and by these comparisons. Precision: sweeps are float32 and stay finite and clamped to the same 2048 bound. Stability: damped Jacobi with the fragment solver's factor, so the same convergence rate.

Selected default. `ComputePressure({ strategy: 'auto' })` uses fused on WebGPU for both hardware and software adapters, from the table above, and the fragment loop on WebGL2. `FluidField` without a solver keeps the fragment loop. Limits: one hardware adapter and one browser build; no timestamp queries; wall times at 512-square and below are overhead-bound; larger fields and other vendors are unmeasured; the fused path needs 12 KB of workgroup memory.

## Particle and fluid exchange validation

The conservation contract is in [particle-field-coupling](particle-field-coupling.md#conservative-two-way-fluid-exchange). Independent references: `fluidCouplingReference.ts` is a float64 implementation of the contract written without the shader. Its node test checks total momentum and carried amounts to 9 digits over 10 steps with 300 particles, zero change on solid faces, and the closed form `v(T) = v0 + (1 - exp(-k T)) (U - v0) / (1 + mu)` for a stationary particle in uniform flow at 16, 32 and 64 cells per side and 1, 4 and 24 steps, to 10 digits. The WebGPU test compares the GPU with it after one step (particle velocity within 0.01, face velocity within 5e-3, scalars within 2e-3), compares the integer accumulator sum with the momentum particles gained (4 digits), and checks that the published total of particle plus fluid momentum stays within 0.2% of the face magnitude over six steps. Carried totals stay within the half-float rounding bound of one ulp per cell and step: the adapter used here converts toward zero, which costs about 0.2% of the deposited amount. A 16, 32 and 64 cell by 0.12/4x0.03/12x0.01 s sweep agrees with the reference and conserves momentum at every setting.

## Device particle population profiles

The population benchmarks measure the WebGPU device-owned particle strategy in isolation; they complement the complete-scene runner above. [`gpu-particle-population-benchmark.ts`](../../../scripts/perf/gpu-particle-population-benchmark.ts) runs dense (one capacity-sized burst), sparse (128 survivors) and expiry-heavy cells with compute-pass timestamps. [`gpu-particle-instances-benchmark.ts`](../../../scripts/perf/gpu-particle-instances-benchmark.ts) runs many small systems that share one program. Both need two freshly built `dist` directories. Chromium only reports the GPU model and driver with WebGPU developer features enabled; without them, adapter verification sees an empty description.

```sh
# Matched device-population A/B (both arms run the device program)
node --import tsx scripts/perf/gpu-particle-population-benchmark.ts \
  --baseline <baseline-checkout>/dist --candidate dist --baseline-device \
  --counts 4096,32768,131072,1048576 --repetitions 9 \
  --require-hardware --expected-adapter "RTX 5070 Ti" \
  --browser-args '["--enable-webgpu-developer-features"]' \
  --output .workspace/vfx-qualification/population-device-ab-1.json

# Host-authored baseline against the device program
node --import tsx scripts/perf/gpu-particle-population-benchmark.ts \
  --baseline <baseline-checkout>/dist --candidate dist \
  --counts 4096,32768,131072,1048576 --repetitions 9 \
  --require-hardware --expected-adapter "RTX 5070 Ti" \
  --browser-args '["--enable-webgpu-developer-features"]' \
  --output .workspace/vfx-qualification/population-host-vs-device-1.json

# Many small systems sharing one program
node --import tsx scripts/perf/gpu-particle-instances-benchmark.ts \
  --baseline <baseline-checkout>/dist --candidate dist \
  --instances 64,256,1024 --capacity 256 --repetitions 9 \
  --browser-args '["--enable-webgpu-developer-features"]' \
  --output .workspace/vfx-qualification/population-instances-1.json
```

Run each command in three independent processes (suffixes `-1`, `-2`, `-3`) on an otherwise idle machine and report the median of the per-run medians with the full range. Add `--browser-args '["--use-webgpu-adapter=swiftshader"]'` for the software diagnostic arm; it selects the software strategy and must be reported separately. GPU durations are compute-pass timestamps: they exclude `queue.writeBuffer` uploads, which the host-authored arm uses for its emission, so host and device GPU columns are not equivalent work. The CPU spawn and update columns carry that difference.

## Matched distortion source counts

The native Shockwave & Impact Lab has a bounded qualification control that keeps a chosen number of moving analytic contributions visible. It uses the same shared distortion field, background acquisition, scene rendering, and native presentation as the interactive example. It disables its automatic impact schedule for these profiles so the source count stays fixed.

```sh
node --import tsx scripts/qualification/vfx-performance.ts \
  --sha <full-candidate-head> --expect-adapter "RTX 5070 Ti" \
  --backends webgl2,webgpu --scenarios shockwave-impact-lab \
  --qualities low,balanced,high --source-counts 0,8,32 \
  --repeats 3 --warmup-frames 120 --frames 300 \
  --output .workspace/vfx-qualification/rtx5070ti-distortion-counts
```

`--source-counts` is valid only for the sole `shockwave-impact-lab` scenario, with distinct integer counts from 0 to 32. The report verifies the active count from the scene's public qualification metrics. The zero-source case retains the native composition boundary and captures its baseline cost. This compares contribution cost within the shared composition path; it is not a measured comparison against per-effect background copies or a performance claim about another implementation.

## Software diagnostic profiles

Software rendering is useful for execution, correctness, and reproducibility checks. It does not establish physical GPU throughput. The explicit `--software` switch uses the repository's diagnostic Chromium recipes and labels every report as diagnostic, even if a driver happens to provide a physical adapter under that recipe. `--allow-dirty` is allowed only with this switch; the report retains the diff hash and complete runtime/example source hashes.

On headless Linux Chromium, offscreen WebGPU tests can pass while native canvas presentation fails in the browser's shared-image infrastructure. In this environment, Chromium 158.0.8127.0 reported that it could not create a `WebgpuSwapChainTexture` backing, followed by device loss with reason `unknown` and message `A valid external Instance reference no longer exists.` Adding only `--use-angle=swiftshader` did not repair the canvas path. The failures and Chromium process logs are retained separately from successful measurements. The same symptom and an explicit Vulkan software recipe are described in [Chromium issue 575926500](https://issues.chromium.org/issues/575926500).

`--software-vulkan` explicitly selects the verified Vulkan/SwiftShader canvas recipe for WebGPU. It requires `--software`, leaves WebGL2 and the shared CI browser profiles unchanged, and adds exactly these WebGPU launch arguments:

```text
--use-angle=swiftshader
--enable-unsafe-swiftshader
--use-vulkan=swiftshader
--enable-features=Vulkan
```

The report records `settings.softwareVulkan`, each backend's named recipe and the actual argument array passed to Chromium's launcher. The option does not change rendering, frame scheduling, simulation settings, GPU timers or failure assertions. It remains a software diagnostic, and a successful explicit-recipe profile does not mean the standard recipe passed. Failed WebGPU runs preserve the actual active device's loss reason/message and the last observed native frame when available.

```sh
node --import tsx scripts/qualification/vfx-performance.ts \
  --sha <full-current-head> --software --software-vulkan \
  --backends webgl2,webgpu --scenarios inferno,living-fog \
  --qualities low,balanced,high --repeats 1 \
  --warmup-frames 24 --frames 8 --timeout-ms 120000 \
  --output .workspace/vfx-qualification/software-primary
```

For a restricted environment, add `--executable-path <chromium-path>` and run one scenario/backend/quality at a time. A clean candidate checkout is preferred; use the explicit `--allow-dirty` switch only for development diagnostics. Software frames can take seconds. Twenty-four warmup and eight measured frames are intentionally bounded diagnostics; their percentiles do not characterize a sustained workload. An earlier four-frame warmup can end before asynchronous GPU timer results resolve or queued work exposes frame-pacing backpressure. Preserve failed or incomplete profiles instead of presenting a selected successful cell as a complete matrix. The runner applies a per-profile deadline and records the failure.

The corresponding shared distortion source-count run uses the same explicit recipe and preserves the native composition boundary even with zero sources:

```sh
node --import tsx scripts/qualification/vfx-performance.ts \
  --sha <full-current-head> --software --software-vulkan \
  --backends webgl2,webgpu --scenarios shockwave-impact-lab \
  --qualities low,balanced,high --source-counts 0,8,32 --repeats 1 \
  --warmup-frames 24 --frames 8 --timeout-ms 120000 \
  --output .workspace/vfx-qualification/software-distortion-counts
```

Keep raw measurements and visual captures in CI artifacts or attach them to the qualification PR with their source revision and backend. Keep local evidence untracked.

## Metrics and their limits

| Metric                                                                                  | What is measured                                                                                                                                                                                                                                      |
| --------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `bridgeReadyMs`, `firstFrameObservedMs`, `firstFrames`                                  | Native initialization and first five completed engine-frame observations. Native quality/reset controls are applied before the first draw. These timestamps start at page navigation; `navigationWallMs` separately records host-observed navigation. |
| `cpuFrameMs`                                                                            | The engine's complete CPU frame duration, after its render submission and backend flush. The observer reads completed frames rather than the earlier `Application.onFrame` signal.                                                                    |
| `fluidSubmissionMs`                                                                     | CPU time measured by `FluidField.execute`, including that call's preparation and GPU command submission. It is not GPU completion time.                                                                                                               |
| `rafDeltaMs`, `rawFrameDeltaMs`                                                         | Real RAF observation spacing and the engine's unclamped incoming wall delta. Frame pacing includes scheduling, backpressure, presentation, and host load.                                                                                             |
| `latestAvailableGpuFrameMs`                                                             | A real backend timer result when supported and resolved. It is null otherwise. Results arrive asynchronously, can repeat in successive observations, and are not aligned to that row's CPU or pass counters.                                          |
| `renderPasses`, `drawCalls`, `renderTargetChanges`, `batches`                           | Backend counters for the complete native scene. `fluidPasses` and `fluidSteps` separately identify solver work.                                                                                                                                       |
| `gpuMemoryBytes`                                                                        | Engine-accounted live texture/buffer bytes, including resources used outside VFX. It is not queried driver VRAM.                                                                                                                                      |
| Scene ownership metrics and `fluid.renderTextures`                                      | Logical owned field/capture/presentation bytes and the exact number of fluid render-texture resources. Borrowed filters and backend pools are excluded from scene ownership metrics.                                                                  |
| `textureUploadBytes`, `bufferUploadBytes`, `downloadBytes`, `downloadCount`             | The engine's counted transfers. The timing runner performs no scene texture readback or screenshot capture.                                                                                                                                           |
| `wallSeconds`, `sceneAdvanceSeconds`, `simulationAdvanceSeconds`, `fluidDroppedSeconds` | Separate wall time, native scene time, solver time, and solver-reported dropped catchup time. These must be considered together.                                                                                                                      |

WebGL2 GPU timers bracket the complete GL command stream, including uploads. WebGPU timers sum the frame's render passes and exclude queue-side uploads. Their coverage differs; do not directly subtract the two as equivalent end-to-end GPU costs. A software adapter's timer, if available, still describes that software execution environment. CPU frame time is never substituted for an unavailable GPU timer.

`RenderStats` currently provides no texture/buffer creation counter. The report explicitly leaves actual GPU allocation count unavailable rather than equating logical `RenderTexture` instances with driver allocations. Ownership and resident-byte timelines are useful evidence for resource reuse, but a flat byte count alone does not prove that no same-sized resources were replaced. Add an appropriate independent allocation capture outside the timed run if that distinction is material.

The native examples clamp incoming simulation time to bound catchup work, and the solver also has bounded fixed-step catchup. Under severe slowdown, simulation time advances less than wall time. A small or zero `fluidDroppedSeconds` value alone does not establish real-time simulation because the scene may already have clamped the delta. The report preserves both advances and raw frame deltas for this reason.

Real RAF scheduling can produce different substep counts in different profiles. Compare `fluidSteps` and `fluidPasses` before attributing an observed cost ratio solely to resolution. These profiles measure the ordinary complete-effect workload with its actual catchup policy; they do not hold simulation work artificially constant. A separate controlled numerical fixture is appropriate when isolating one solver pass or one time step.

The observer stores one small sample object per measured frame and uses the native RAF queue without replacing it. This adds measurement overhead to scheduling, while the engine's CPU duration excludes the observer. No screenshots, synchronous GPU drains, or artificially repeated simulation steps are used inside the measured window. Numerical readbacks belong in the separate WebGL2/WebGPU regression suites.

## Native quality settings

The runner invokes the native `Low`, `Balanced`, and `High` choices instead of constructing a separate benchmark configuration. Current fluid controls select 96 x 48, 160 x 69, and 256 x 111 simulation grids over the same 1200 x 520 scene domain, with 32 pressure iterations. The native canvas is 1200 x 720 at DPR 1 in the qualification context. Presentation and distortion sizes are recorded from the live scene because they can differ from simulation resolution. Each report records actual dimensions, solver controls, input values, ownership metrics, and the active backend; use those values when comparing a future implementation.

Run `node --import tsx scripts/qualification/vfx-performance.ts --help` for the complete current CLI. `--scenarios all` includes the seven native examples. Hardware claims require complete successful profiles with verified device identities; software or incomplete profiles remain explicitly limited evidence.
