# Native fields and visual effects: engineering report

## Integration boundary

The implementation adds the optional `@codexo/exojs/vfx` runtime subpath. Its first integrated candidate was based on published `next` at `bcd9e1b8a395a8dec6c26502048dbffbc8eb749b`, which includes Native Asset Integration #1262 and the subsequently landed Reactive UI #1261. A subsequent [integration of published `next` at `61c1a2b2`](../../../scripts/qualification/results/vfx/integration-61c1a2b2/README.md) incorporates the already landed GPU Strokes #1264 and dependency updates #1275. The original qualification against `4b3e6e0c2dae4d4666e885605e4ff333b03bccfb`, the later `bcd9e1b8` measurements and the actual showcase capture references remain unchanged; they are not relabeled as evidence for a newer renderer or dependency baseline. This work changes no existing package version and does not merge an unpublished particle candidate.

The particle contracts reviewed were [#1274](https://github.com/Exoridus/ExoJS/pull/1274), qualified head `a887d3cf2613de55add10fc26048b20c7c5a0dee`: sampled morphing, bounded events, attribute inheritance, attached and distance-based emission, local/world simulation, swept trails and transfer batching. Those remain particle-owned capabilities. Dynamic borrowed GPU-field sampling is a separate future integration seam; this implementation neither duplicates those features nor pretends that the existing static texture-data particle binding already supports live render targets.

The new module uses the renderer's existing texture classes, shader filters, passes, camera transforms, target coordination, HDR output and scene ownership. Core acquires no import of the optional module. Build, public subpath declarations, installed-consumer identity, shader inventories and Playground preview import maps include the new module. The package is private source for the shipped Core subpath, not a separately published graphics engine.

## Delivered capabilities

| Area                 | Implemented behavior                                                                                                                                       | Boundary                                                                                           |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| Shared distortion    | Signed analytic lens, swirl, wave, noise and directional contributions; one live centered vector/scalar map; source caching; one field pass                | One full-domain field shader, at most 128 analytic records; no automatic sparse-region binning     |
| Refraction           | One selected background capture and one resolve per explicit painter boundary; rotated/zoomed cameras, DPR-independent units, fractional viewport rounding | No implicit canvas snapshot or arbitrary layer reordering                                          |
| Optical presentation | Procedural accretion, portal and shield surfaces; bounded simultaneous impacts; native HDR and Bloom composition                                           | Artistic screen-space optics, not geodesics, thick-glass rays or a 3D light solver                 |
| Fluid simulation     | Packed MAC velocity, density, temperature and dye; semi-Lagrangian advection; buoyancy, wind, vorticity confinement, damped Jacobi pressure                | Bounded approximate pressure, dissipative transport, same fragment implementation on both backends |
| Interaction          | Persistent sources, snapshotted impulses, radial/spin forces, moving circle/box obstacles, independently placed shared emitters                            | Visual interaction; no authoritative gameplay or per-sprite automatic fluid obstacle               |
| Fluid rendering      | Smoke/fog extinction, temperature-driven emissive fire, directional density lighting, detail noise, explicit diagnostics                                   | Layered 2D presentation, not volumetric 3D                                                         |
| Shared fields        | Live borrowed numeric textures, domain/units/layout, publication revision, invalidation generation, explicit GPU writes and projection                     | One backend and producer order; no atomic multi-writer arbitration                                 |
| Persistent history   | Exact constant-source decay integral, bounded fixed steps, signed numeric history, centered or MAC velocity advection                                      | Generic history has no obstacle mask or camera reprojection                                        |

The public classes and ordinary workflows are in the [module overview](../README.md). Their detailed contracts are [distortion](distortion.md), [solver](solver.md), [fields](fields.md) and [feedback](feedback.md).

## Why these choices fit a 2D engine

### A field is separate from the captured image

The existing isolated displacement filter already supplies the basic texture offset operation. What was missing was a common signed field, spatial units, publication/lifetime metadata and a useful boundary around scene acquisition. The new implementation adds those capabilities without replacing ordinary rendering.

Compatible analytic sources sum in one field before scene sampling. They can cancel or reinforce one another without acquiring the background individually. This removes per-source color captures by construction; it does not make the arithmetic cost independent of source count. A source-rich field still evaluates more kernels at each texel. Distortion timing must include field production, the selected scene capture, resolve and final composition.

Some layers require different backgrounds or sequential warps. Their passes stay distinct. Simultaneously adding offsets cannot reproduce sequential evaluation through previously refracted content, and combining all scene effects into a single global field would silently change painter order. Explicit boundaries preserve this distinction and permit two cameras to share simulation data while keeping independent captures.

Screen-space effects cannot sample scene content that was never captured. Transparent and clamp edge modes define that limitation instead of hiding it with off-screen guesses. The field is numeric; the captured image remains linear premultiplied color. Chromatic separation preserves central coverage, and HDR survives through float scene targets to the existing output transform.

### Compatible pressure operators precede extra detail

The solver uses a compact staggered representation: horizontal velocity on each cell's right face and vertical velocity on its bottom face. The backward divergence and forward pressure gradient compose to the exact five-point operator that pressure iteration approximates. A collocated centered-difference divergence/gradient combined with an unrelated nearest-neighbor Poisson solve would leave a different numerical problem, including missed checkerboard modes.

The same native fragment passes work in WebGL2 and WebGPU, which avoids maintaining a second algorithm before the shared representation is qualified. WebGPU compute may later fuse work or improve pressure iteration, but no compute speedup is claimed. Semi-Lagrangian transport gives a practical bounded gas baseline; higher-order error correction needs additional fields, passes, limiters and obstacle treatment. It remains deferred until measured visual benefit justifies that cost.

Finite Jacobi iteration is an explicit limitation. It damps high-frequency divergence faster than broad pressure modes. The qualification deliberately includes a smooth mode with substantial residual after a small iteration count. A finite residual is reported as such, rather than weakening a test until every velocity field appears incompressible. Half-float stores also round after every pass; a float64 CPU oracle is a reference, not an expectation of bit-identical state.

### Float support and bounded work are visible contracts

Signed velocity, pressure and displacement require floating-point numeric targets. An unsigned eight-bit fallback would change range, signs and error accumulation, so unsupported hardware receives a capability failure. Manual interpolation avoids making float32 filtering a requirement. The native ShaderFilter path still requires renderable/blendable half-float storage.

Texture dimensions, pressure iterations, source/impulse/obstacle capacities and catch-up steps are bounded. Excess simulation time is recorded as dropped time. Textures are persistent and reused; small control descriptors are uploaded but field contents are never read back during effects. World-domain history survives camera movement and resets on resize, changed domain or backend recovery. Recovery pauses ordinary rendering, while direct advanced field preparation remains strict.

## Independent correctness evidence

`packages/exojs-vfx/test/fluidReference.ts` constructs a cell/face incidence matrix, forms the dense pressure normal equation and solves it by pivoted Gaussian elimination. It does not reuse the production Jacobi update. Its manufactured cosine-gradient fixture has an independently known discrete Neumann eigenvalue. Other fixtures include anisotropic spacing, obstacles and disconnected fluid regions with separate pressure gauges.

The shared browser suite runs actual native shader passes on both backends. It checks signed half-float publication; additive overlapping sources and unchanged-field reuse; live temperature gradients; a billion-unit translation; HDR and premultiplied coverage; capture density; rotated cameras and rounded viewports; foreground exclusion; masked capture and resize; pressure error against the dense reference; a slow mode with honest residual; affine scalar transport along evaluated MAC characteristics; source placement; exponential density/heat/dye decay; single application of impulses; solid boundaries; bounded stepping; analytic feedback integration; and live MAC feedback advection. A separate WebGL test exercises actual context loss and restoration.

The manufactured high-frequency pressure case uses 128 iterations on a 16 by 16 anisotropic grid. It requires a divergence norm ratio below 0.025 and maximum face-velocity error below 0.015 against the independent solve. These absolute limits account for half-float pressure storage and subtraction; they do not establish the same residual for every field or resolution. Affine transport checks use an exact interpolation property away from boundaries, with 0.003-0.004 absolute allowance for half-float stores. The slow pressure case must retain a nonzero, bounded residual.

Resource tests use stubs to isolate contracts such as backend identity, camera sharing, capacity, invalid-input retry, live texture rebinding, destruction and restoration epochs. They are separate from GPU execution evidence. Throwing destroy listeners do not prevent remaining owned resources from being released. Borrowed cameras, inputs, backgrounds and simulations remain alive.

All six new shader pairs are included in the repository's authored/stripped GLSL program inventory and WGSL browser/Naga inventories. Validation never substitutes a shortened shader for production source. The build and browser suites load the same assembled native filter shader used by the runtime.

## Visual evidence and reproduction

Seven native examples cover Black Hole, Inferno, Living Fog, Arcane Portal, Shockwave & Impact Lab, Energy Shield and Fluid Playground. Their geometry and fields are procedural, and controls use native ExoJS UI. No external fluid implementation, DOM visualization or generated substitute image is involved. Numerical field displays are selectable separately from the polished presentation.

The primary captures show actual rendered scene refraction and evolving fluid state. Fixed-step videos must identify their simulated step count and playback rate; they do not represent measured real-time playback on a physical GPU. Still images establish a rendered state, while motion and interaction claims require the corresponding sequences and recorded actions. Images and videos are review artifacts rather than committed source assets.

The [qualification guide](qualification.md) provides the maintained native performance runner and local hardware procedure. Raw records distinguish browser/backend/adapter, software classification, startup, CPU submission, actual GPU timer availability, frame pacing, pass counts, logical owned surfaces and measured backend memory. A logical allocation count is not presented as an instrumented driver-allocation count. Simulation-only prewarming is excluded from a complete-effect timing claim.

The execution environment provides Chromium with SwiftShader. It does not provide an RTX 5070 Ti or any verified physical GPU. Software results establish shader execution and reproducibility on that adapter, not hardware throughput. The local hardware procedure requires checking the adapter reported by the selected backend and refuses to label an unidentified or software adapter as the requested device.

## Qualification on the published integration base

The [current integration record](../../../scripts/qualification/results/vfx/integration-bcd9e1b8/README.md) qualifies public source `5e6b6e691f4e3c44ac7d07bd514c4af0afc56d63`, tree `7aa88337b7bc5028727fa0cba3d65885b27a51c8`, on published `next` at `bcd9e1b8`. It is separate from the historical results below. [Draft PR #1276](https://github.com/Exoridus/ExoJS/pull/1276) remains the integration and visual-review boundary.

The [complete source-candidate CI](https://github.com/Exoridus/ExoJS/actions/runs/47893292607) passed its required `verdict`: 23,168 unit tests passed with 15 skips, mandatory Naga 26.0.0 was enabled, and the allocation/physics regressions passed. Chromium and Firefox WebGL2 Core each passed 1,291 tests with two skips; Chromium WebGPU Core passed 1,212 and WebGPU Media passed 16. Native VFX field cases executed in both pinned Chromium backends and Firefox WebGL2. Firefox WebGPU was unsupported on the host, so its dependent rows did not run. Build, static gates, site, package/release/create-app checks, example/Playground smoke and skip-budget checks passed. The [CI record](../../../scripts/qualification/results/vfx/integration-bcd9e1b8/ci-source-candidate.json) retains exact job references and outcomes. Later report-only descendants still require their own exact-head verdict.

Local requalification passed all 82 VFX unit tests, 13 runner-policy tests, 256 named WebGL2 checks and 119 named WebGPU checks. The full test typecheck examined 1,607 source files with zero known errors. Both native input sequences retained 13 recorded stages, zero incidental UI/control/popup impulses and a positive GPU density response to an intentional world impulse. A narrow example-helper guard prevents native controls from also modifying the world; upstream Reactive UI code is unchanged. Initial concurrent process failures and the host's `tsx` IPC restriction remain recorded alongside the unchanged successful repetitions.

All 30 refreshed complete-scene profiles passed without a new failure or retry. Each retained 24 warmup frames, eight measured frames and one repeat. The two High/WebGPU fluid cells used preselected 300-second deadlines; the other cells used 120 seconds. Their eight-frame windows advanced approximately 0.467 simulation seconds in 44.11 wall seconds for Inferno and 41.17 for Living Fog. All 18 Shockwave cells retained 35 draws and four WebGL2 or 16 WebGPU backend passes at 0, 8 and 32 sources. Field ownership and matching-step pass inventories agree with the earlier campaign, but the two campaigns are not a controlled speed comparison. Actual driver allocation counts are unavailable, and asynchronous GPU timer coverage differs between backends. The [full raw/CSV record](../../../scripts/qualification/results/vfx/integration-bcd9e1b8/performance/README.md) preserves these limits, active software adapters and all observations.

Fresh matched builds against `bcd9e1b8` retain the same 21,404-byte stock VFX and 2,070-byte field-only gzip sizes; all nine budgets pass without changing existing budgets. Ordinary Application imports are byte-identical at 1,583,338 raw / 424,055 gzip bytes. Complete Core differs by only its one build-info revision string (-6 raw / -3 gzip bytes); normalizing that marker makes the two files identical. The runtime source/build stamp is `a5fced6361964eb1477856b60cbf9b001f9a5df2`. Full data and original hashes are in the [current bundle comparison](../../../scripts/qualification/results/vfx/integration-bcd9e1b8/bundles.json).

Local Git HTTPS authentication was unavailable, while the connected GitHub API had verified write access. All ten original and rebased source trees were transferred and independently matched to their local tree IDs. API-authored commit metadata differs; the source-recovery record retains the original raw commit bytes and both reachable snapshot histories instead of silently replacing the measurement references. The unmodified pre-push hook passed its nine selected gates with the exact source-ref input before publication.

## Historical qualification before the published UI integration

The results in this section were recorded on the original baseline. The archival branch `archive/vfx-v022-measured-93048e1` preserves tree-identical snapshots of the measured source and original report. The [source provenance record](../../../scripts/qualification/results/vfx/SOURCE-PROVENANCE.md) retains the exact original commit objects for recovery. Refreshed integration results are recorded separately.

The runtime implementation was built and checked at `ed44a2223558625b44abf9ac2488c63783244cd9`, with source stamp `5fa39cdd0064f384755bc50b958a5092f5168a1f`. The final performance campaign used clean candidate `93048e1d19c40de1fc084387984fa6af5da2e561`, which adds explicit diagnostic launch tooling and documentation without changing the runtime or examples. Later report-only changes and the test-target-compatible deferred Promise fixture do not alter those measured production sources.

The final named checks passed 82 VFX resource/numerical unit tests, 13 qualification-policy/observer tests, 256 WebGL2 field/GLSL tests and 119 WebGPU field/WGSL tests. The final complete `exojs*` and `rendering-perf` unit inventory passed 22,899 tests with 82 skipped, across 1,333 passed files and one skipped file (22,981 tests and 1,334 files total); it completed in 656.38 seconds on an otherwise idle host. The full test typecheck passed 1,585 source files with zero errors, and the independent Node process-supervision tests passed 62 cases. Separate rendering-allocation checks passed 18 tests in two files, and physics-performance qualification passed two tests in one file. No test budget or numerical tolerance was relaxed.

Local browser qualification used nonpinned Chromium 158.0.8127.0 and SwiftShader. The environment could not install the pinned Playwright Chromium build because its download returned HTTP 403, and no local Naga executable was available. The benchmark package typecheck passed, but the existing structural benchmark gate could not launch that missing pinned browser and is not recorded as a local pass. Required pinned-browser, Naga and full-matrix results must therefore be read from exact-head CI, separately from these local results. Some standard local wrapper commands could not start the `tsx` CLI because this environment forbids its Unix-domain IPC socket. The corresponding documented script entry points were run with `node --import tsx` instead; no socket policy, script gate or security setting was changed.

### Complete-scene software measurements

The [retained performance evidence](../../../scripts/qualification/results/vfx/performance/README.md) contains 30 completed native scene profiles: 12 Inferno/Living Fog quality/backend combinations and 18 Shockwave quality/backend/source-count combinations. Every completed cell has 24 observed warmup frames, eight measured frames and one repeat. Raw JSON, unrounded CSV, launch provenance, historical failures and a hash index are retained together. These short software windows do not establish sustained physical GPU performance.

The original High/WebGPU profiles exceeded their 120-second deadlines after 19 of 24 Inferno warmup frames and 22 of 24 Living Fog warmup frames. Those invocations remain failed. Separate runs with 300-second budgets preserved the same candidate, workload, warmup and sample inventory and completed both profiles. Their eight-frame observation windows took 45.65 and 58.32 wall seconds while simulation advanced approximately 0.467 seconds. The bounded catch-up policy deliberately does not pretend that this slow software execution is real time.

All 18 Shockwave profiles completed under the original 120-second deadline. Across 0, 8 and 32 active contributors, the sampled complete scene retained 35 draw calls and four WebGL2 or 16 WebGPU backend passes. This confirms the measured shared-composition submission inventory; it is not a timing comparison against separate per-source captures, nor proof that shader arithmetic is constant with source count. GPU timer observations arrive asynchronously and can repeat, and backend timer coverage differs. The report therefore provides ranges, step counts, pass counts, wall time and simulation advancement rather than a backend ranking.

Every completed profile recorded zero engine-counted scene/field downloads. Small asynchronous timer-result reads remain enabled. The simulation owns 12 persistent render textures; field and descriptor storage is 446,976 bytes at 96 x 48, 1,064,448 at 160 x 69 and 2,732,544 at 256 x 111. Complete scene residency is recorded separately as engine-accounted bytes, not queried driver VRAM. Actual driver allocation counts are unavailable.

Chromium's standard headless software WebGPU recipe failed native canvas shared-image creation on this host even though offscreen numerical tests passed. The preserved process log identifies a `WebgpuSwapChainTexture` backing failure before device loss. Adding only an ANGLE software flag also failed. The explicit Vulkan/SwiftShader recipe completed the unchanged native scene; the maintained `--software-vulkan` option records that choice, requires `--software`, and leaves hardware launches and shared CI profiles unchanged. [Chromium issue 575926500](https://issues.chromium.org/issues/575926500) documents a closely matching independent reproduction. A successful explicit-recipe profile does not mean the standard recipe passed.

### Matched bundle measurements

The [matched bundle report](../../../scripts/qualification/results/vfx/bundles.json), [stock size-budget output](../../../scripts/qualification/results/vfx/size-limit.json) and [Core revision comparison](../../../scripts/qualification/results/vfx/core-revision-comparison.json) retain the original bytes and hashes. Both baseline and candidate were built with the same installed Rolldown 1.2.19 tooling; the custom comparison uses gzip level 9.

| Measurement                                 |                             Result | Interpretation                                                                              |
| ------------------------------------------- | ---------------------------------: | ------------------------------------------------------------------------------------------- |
| Full optional VFX, stock size check         |                  21,404 gzip bytes | Below the new 21,500-byte budget; no overshoot                                              |
| Field-resource selection, stock size check  |                   2,070 gzip bytes | Below the new 2,200-byte budget; no overshoot                                               |
| Full optional VFX, custom incremental entry |                  21,598 gzip bytes | Different generated entry from the stock size wrapper; includes all optional implementation |
| Ordinary Application bundle                 | 1,561,674 raw / 418,021 gzip bytes | Baseline and candidate are byte-identical                                                   |
| Core entry                                  |             -6 raw / -4 gzip bytes | Only the embedded `4b3e6e0-dirty` versus `ed44a22` revision string differs                  |

Replacing that single Core revision string in memory makes the two Core files byte-identical. This is a provenance difference, not a rendering optimization. All nine stock budgets pass, and no pre-existing budget was increased. The two new optional-entry budgets are the only new budget requests.

## Deferred capabilities and integration requirements

- General particle dynamic-field bindings, GPU event queues, GPU-resident trail history and particle scatter into shared fields remain with the particle architecture assignment. The new field contract supports a later native adapter without mandatory readback.
- Higher-order advection, multilevel pressure, viscosity/diffusion, open fluid boundaries, distance-field obstacles and automatic tilemap raster adapters are deferred. Circle/box solids are the implemented obstacle representation.
- Automatic adaptive quality, per-source conservative screen tiles, pooled multi-domain scheduling and WebGPU compute fusion are deferred. Current quality is explicit and bounded; no unmeasured optimization is advertised as a speedup.
- Geometry-driven custom fields can be produced using native shader/target APIs; there is no automatic conversion of arbitrary scene geometry into a distortion contributor.
- A new metaball renderer and a general multilayer VFX graph are deferred to keep the primary distortion/fluid slices coherent. Numeric density and feedback fields are reusable foundations, not claims that those additional renderers already exist.
- Physical GPU qualification and human visual acceptance remain open integration gates. Required exact-head CI passed for the public source candidate and must also pass for the final PR head. The implementation remains in Draft for v0.22 and does not authorize a release, version change or merge.

## Primary technique references

- [Stam, Stable Fluids](https://www.research.autodesk.com/publications/stable-fluids/) and [Harris, GPU Gems chapter 38](https://developer.nvidia.com/gpugems/gpugems/part-vi-beyond-triangles/chapter-38-fast-fluid-dynamics-simulation-gpu): practical GPU field simulation and split stepping.
- [Bridson and Mueller-Fischer, Fluid Simulation course](https://www.cs.ubc.ca/~rbridson/fluidsimulation/): MAC placement, pressure solves and dissipative transport comparisons.
- [Fedkiw, Stam and Jensen, Visual Simulation of Smoke](https://www.graphics.stanford.edu/papers/smoke/): buoyancy, moving obstacles and vorticity confinement for visually useful coarse gas grids.
- [Crane, Llamas and Tariq, GPU Gems 3 chapter 30](https://developer.nvidia.com/gpugems/gpugems3/part-v-physics-simulation/chapter-30-real-time-simulation-and-rendering-3d-fluids): obstacle-aware real-time simulation and the cost/quality tradeoffs of higher-order advection. Its 3D rendering pipeline is not imported into this 2D implementation.
- [Epic, Pixel Normal Offset refraction](https://dev.epicgames.com/documentation/en-us/unreal-engine/refraction-using-pixel-normal-offset-in-unreal-engine): useful nonphysical offsets and scene-color sampling limits.
- [Khronos, EXT_color_buffer_float](https://registry.khronos.org/webgl/extensions/EXT_color_buffer_float/) and [W3C WebGPU](https://www.w3.org/TR/webgpu/): attachment, filtering and binding capability boundaries.
