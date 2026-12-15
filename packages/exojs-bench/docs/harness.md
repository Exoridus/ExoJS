# Unified benchmark methodology

## One acquisition plan

`pnpm bench` resolves one catalog into exact cells before acquiring anything. A cell identifies its domain, executable path, engine/configuration, backend, scenario, load/unit, sampling settings, instrumentation, lifecycle cycle and independent repetition. The planner consumes the implemented rendering and physics definitions and shared load metadata. There is no Reference or Competitive acquisition mode.

A rendering library is compared only where its adapter implements the scenario. ExoJS-only mesh, material, lighting and other native probes remain valid workloads. Unsupported combinations are explicit plan entries without timings. The Pixi lighting placeholders of the former reference matrix are excluded because the archetypes explicitly declare those scenes non-comparable; the real ExoJS lighting cases remain. Pixi's layout arm continues to exercise its installed layout/Yoga integration. Physics retains ExoJS, Matter, Planck, Nape and Rapier. Rapier is a WASM reference arm, not a pure-JavaScript peer.

The regular campaign uses the primary load of every implemented scenario and normal configurations. Larger ladders, retained variants, culling-margin experiments, more independent repetitions and additional instrumentation are orthogonal settings. The dry run prints the exact same cells that workers execute, including sample budgets and unsupported capabilities. A worker cannot silently regenerate a different matrix.

## Identity and reuse

Production measurements serve the emitted `dist/esm` modules. Source-served development observations are stamped `vite-source` and cannot become production evidence. The source stamp records the harness commit/tree, dirty status, tracked diff and workspace lockfile digest. Executable fingerprints hash the actual served modules. The executable's own revision/tree is distinct from the harness revision; a harness correction never rewrites a published runtime tag. A fresh source-content stamp is required even when those revisions differ.

Cell IDs include full measurement settings and workload semantics; repetition indices remain distinct. Identical measurement requests from several analytical consumers collapse to one cell. Different warmup/sample counts, cycles, capture, instrumentation or executable paths do not collapse. Output paths and selector order are not measurement identities. Read-only reports do not modify acquisition evidence.

Accepted results may be resumed only with compatible executable, harness, dependencies and host identities. Workers use fresh processes, deterministic randomized ordering, and the existing per-arm browser isolation. Resumption reloads the latest accepted snapshot while owning the machine lock; queued resumptions cannot overwrite one another's newer work. A browser-build change across attempts rejects the new attempt. A final provenance envelope is required for reuse: raw cells from a killed worker are kept, but cannot independently attest that the executable stayed unchanged through the attempt.

## Timing boundaries

Rendering runs in an isolated browser page at the established 1280 x 720 viewport and DPR 1. Scene construction, warmup, timed work, optional capture and disposal remain separate lifecycle stages. All arms use the scenario's existing deterministic mutation inputs. Structural and numerical equivalence checks remain in the native adapters and harness.

`timing` disables profiling probes; `gpu` requests hardware timestamp measurements; `deep` additionally records CPU update/submission splits, graphics API activity and browser heap observations. Selecting several instrumentation values creates separate passes. Instrumented timings are never pooled with ordinary timings. `--cpu-profile` preserves the separate V8 sampling investigation for explicitly selected Chromium rendering cells. It retains the raw CDP payload and self-time attribution in the same supervised bundle; profiler self time never enters ordinary timing comparisons. Physics has its own fixed-step CPU strategy and does not repeat for graphics instrumentation selections.

CPU update, CPU submission, GPU timestamps and observed frame cadence answer different questions. CPU submission is not GPU execution. Unavailable or disjoint GPU timestamps remain unavailable. API counters are observed calls and upload volumes, not a claim about physical memory allocation. Owned GPU allocation estimates and optional browser heap observations are estimates; neither represents total VRAM or proves a leak. Lifecycle cycles share a browser process and do not count as independent repetitions.

Raw samples are retained. The report computes medians and tail percentiles within each repetition before summarizing independent repetitions; it does not pretend hundreds of correlated frames are hundreds of independent experiments. Resource, numerical and visual discrepancies remain visible. There is no overall engine score that combines unrelated scenarios, backends or units.

Physics preserves the established per-load warmup/step budgets, fixed timestep, seeded scene descriptors, per-arm solver settings and clock-floor batching. Body/contact counters are engine-specific proxies and are disclosed by the driver. Numerical scene divergence is a failure, not an unsupported capability. Increasing sample counts does not make different solver semantics equivalent.

## Measuring colour-pipeline cost

The engine renders in linear light by default. Managed colour textures are normalized on upload; rendering uses sRGB-encoded or half-float working surfaces and an output pass. Historical profiles that predate this default describe the earlier pipeline. Read their original engine version, timestamp and executable provenance; never relabel an old ratio as a result for the current pipeline.

These costs have separate measurement boundaries:

- Deterministic draw/pass counts, upload bytes and one-time normalization are asserted by `test/rendering/color-pipeline-perf.test.ts`. `test/rendering/color-memory-accounting.test.ts` checks owned-allocation formulas. The colour-managed moving-sprite allocation scenario checks per-frame allocations. These correctness tests do not require idle hardware.
- Steady-state timings come from the canonical benchmark. Warmup excludes first-upload normalization, scratch allocation and mip generation. Relevant existing scenarios include `filter-chain-1`, `filter-chain-2`, `filter-chain-4`, `composite`, `mixed-blend`, `overdraw` and the `static-heavy` retained-replay control. First-upload, resize and device-loss latency have no dedicated timed archetype; this implementation does not invent a wall-clock measurement for them.
- `RenderStats.gpuMemoryBytes` is the engine's estimate of owned storage. The harness does not currently sample it. Texture/target formulas account for texel formats, mip levels, multisampling, depth, compressed blocks and normalization staging; driver padding and implementation-specific layouts remain outside that estimate. Browser heap and observed upload traffic must not be presented as this metric or as total VRAM.

Use a fresh output directory and explicit scenario selectors for colour-pipeline investigations. Keep production executable, harness, browser, hardware and sampling identities alongside every before/after comparison. Retain the deterministic correctness results with the timing evidence. Existing historical timing baselines and signed profiles remain unchanged; re-recording and publication require separate deliberate review.

## Cancellation, contamination and failures

All measurement entry points share the existing machine-wide ownership lease. Ctrl+C cancels lock/idle waits and supervises the active child process tree. An uncertain cleanup retains the lease for explicit inspection. `pnpm bench --unlock` only recovers a dead owner; age never authorizes stealing a live or unreadable lease.

Each attempt gets a unique directory. Its command, raw observations, worker identity envelope, supervisor acceptance receipt and optional load log remain immutable. The session snapshot is updated atomically. Failed and contaminated attempts remain present. Invalid cells can be retried explicitly; accepted budget exits are not repeatedly sampled until a favorable value appears. Automatic retries are limited to monitoring contamination and at most two retries.

Supported NVIDIA monitoring establishes a bounded idle interval before each acquisition and continuous CPU/GPU telemetry during it. A saturated GPU during a measurement is expected, not evidence of contamination by itself. Missing samples, clock discontinuities and changed devices invalidate the attempt. Validation replays the load log and checks that its time interval covers the worker's actual measurement interval. Monitoring cannot attribute all external GPU/process activity.

## Correctness, historical evidence and publication

Capture is separate diagnostic work because holding a scene after its timed frames changes its lifecycle. Screenshots are evidence for inspection, not automatic visual approval. Inspect framing, transforms, visible counts, blend order, text and transparency against the scenario contract. Retain the original capture alongside the corresponding attempt.

Historical signed profiles and their raw provenance are not rewritten. Their frozen schemas and analytical readers remain for historical interpretation; they are not parallel acquisition systems. Historical source and production results are never silently reclassified under the new protocol. A deterministic plan reduction is not a measured engine-performance improvement.

The website accepts the unified schema through its own validated view and retains the historical profile view. A standalone published JSON cannot establish that the referenced raw/log bundle is intact; the UI labels that distinction. Review and publication remain separate from evidence validation. No benchmark command publishes a package, merges a PR or changes a release tag.
