# Experimental qualification and evidence record

## Status and scope

This document defines the bounded qualification record for the spatial research lab. **Execution-result fields below remain pending until populated from a frozen-tree run and its preserved artifacts.** Source inspection, executable code and a runnable command do not establish that a test passed. Software rendering does not qualify physical GPU throughput, and a successful bounded prototype does not establish production readiness or competitive general-purpose 3D rendering.

The source audit baseline is ExoJS `next` [`cedc958828a39bbb8fcebd88dfae169e0a5e6907`](https://github.com/Exoridus/ExoJS/tree/cedc958828a39bbb8fcebd88dfae169e0a5e6907). The eventual Draft PR head and each tested source/build identity must be recorded independently. VFX candidates remain separate; this qualification does not merge or qualify those candidates. Refer to the [integration audit](integration-audit.md) for their exact inspected heads.

The experiment is opt-in repository content. The native reference uses ordinary production sprites and a separate entry without a runtime spatial import. The available-but-unused reference imports the experimental renderer but does not construct its camera, instance buffers, depth target or pass. Active spatial rendering uses a dedicated color/depth target followed by the ordinary ExoJS composition/UI path. Its local backend-internal type bridge is a demonstrated research seam, not a stable installed-package extension contract. [Implementation](../SpatialRenderer.ts) | [Control entry](../native.ts) | [API alternatives](api-options.md)

## 1. Identity and environment ledger

Populate the final column from retained execution records; do not infer missing hardware data from a machine description.

| Field                       | Required record                                                     | Recorded value/evidence                            |
| --------------------------- | ------------------------------------------------------------------- | -------------------------------------------------- |
| Audited production baseline | Exact commit                                                        | `cedc958828a39bbb8fcebd88dfae169e0a5e6907`         |
| Research PR/head            | Draft PR URL and exact head                                         | Pending final persistence                          |
| Tested experiment           | Revision, dirty list, input SHA-256 manifest                        | Pending `source-before.json` / `source-after.json` |
| Executed core/build         | Fresh core build identity, served artifacts and hashes              | Pending built-artifact receipt                     |
| Dependency/runtime          | Lockfile hash, Node and pnpm, TypeScript, Playwright                | Pending execution receipts                         |
| OS/CPU/memory               | Host metadata and any container constraints                         | Pending `run.json`                                 |
| Browser                     | Actual version, executable, acquisition source and launch arguments | Pending final browser receipt                      |
| Actual rendering backend    | Requested and reported backend for every cell                       | Pending cell metadata                              |
| Actual GPU/adapter          | Metadata from the device used by ExoJS, plus CDP/system context     | Pending cell metadata                              |
| Surface                     | Canvas backing 960 x 600, DPR 1, manual stepping                    | Pending validation record                          |
| Browser profile             | Default, explicit software profile, or physical mode                | Pending `run.json`                                 |
| Physical NVIDIA run         | Selected RTX 5070 Ti, OS/driver, load/thermal evidence              | Not claimed; local follow-up required              |

### Execution-host browser provenance

The environment investigation identified no system Chromium. The normal Playwright Chromium 153 download failed with HTTP 403. A separately obtained `@sparticuz/chromium@158.0.0` browser artifact supplied `/tmp/chromium` and reported Chromium `158.0.8127.0`. Its exact package/download/executable receipts should accompany the final environment record. It is not the normal Playwright-managed browser build and must not be presented as one.

This host needs an explicit alternate Vulkan/SwiftShader profile for the tested raw WebGPU environment probe. The corresponding lab-runner selector is `--software-profile chromium-vulkan`; the actual launch arguments are retained in `run.json`. The raw probe's success establishes only that its own canvas can obtain and use a WebGPU device under those arguments. It does not establish that ExoJS pipelines, depth, resource lifetime or images pass. The final execution table must distinguish the default-profile failure, the raw probe and the native ExoJS run.

`--physical` rejects software/fallback and unrecognized device identity rather than treating missing adapter metadata as hardware success. A recognized hardware vendor alone is insufficient to identify the maintainer's particular card; confirm the actual selected RTX 5070 Ti using the complete backend/CDP/system evidence. The software profile is incompatible with `--physical`. None of these selectors substitutes for a proper workload, stable operating conditions or physical measurements. [Runner classification](../measure.ts)

## 2. Reproduction and input integrity

The [run guide](../README.md) contains exact build, strict TypeScript, numerical-test, live-lab, software and physical commands. The recommended wrapper is:

```sh
node --import tsx experiments/spatial/run.ts --out .workspace/spatial/review-01 --quick
```

Use a new empty ignored evidence directory. Finish all source/document/dependency changes before acquisition. The runner records source identity before and after execution and marks changed inputs invalid. This includes experiment documentation, so even a concurrent prose edit can invalidate that source fingerprint. Keep failed attempts and launch failures with their original commands and timestamps.

The lab's bundler imports installed production `dist` through package entry points. A source commit and lockfile do not by themselves prove that `dist` was fresh. Retain the fresh core-build receipt, experiment build manifest, selected executable input/output hashes and browser-served artifact identity. The build manifest's esbuild dependency graph is useful for inclusion and attribution; a module's byte count alone is not a cryptographic identity. The lower-level `measure.ts --url ...` form requires an explicitly matched server build. Do not silently attach a new source hash to a previously served bundle.

Dirty research trees can be useful diagnostic evidence when their file hashes and exact modifications are preserved, but they are not a clean PR-head qualification. `tracked-input.patch` does not contain untracked file bodies; use a committed revision or preserve a source archive as well as hashes when reproducing an uncommitted experiment. After the final code changes, reacquire affected browser/numerical evidence at the final tested inputs. Unchanged-input provenance may justify reusing an artifact; a filename or timestamp cannot.

## 3. Correctness record

Record pass/fail, command, exact input identity and the path within the published review bundle. A skipped or unsupported test remains distinct from a pass.

| Check                                 | Assertion/evidence required                                                                                                                            | Result                                                            |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------- |
| Strict experiment TypeScript          | `tsc --project experiments/spatial/tsconfig.json --noEmit`                                                                                             | Pending final execution                                           |
| Focused spatial math                  | Independent inverse reference, multiplication/TRS, handedness, both depth ranges, project/unproject, rays, plane/box intersections, frustum boundaries | Pending final execution                                           |
| WebGL2 execution                      | Correct requested backend, no shader/GL execution failures                                                                                             | Pending final execution                                           |
| WebGPU execution                      | Correct requested backend, no pipeline/WGSL/device validation failures                                                                                 | Pending final execution                                           |
| Opaque depth and painter controls     | Near surface wins under both depth-enabled submission orders; last submitted surface wins with depth disabled                                          | Pending backend-specific pixel results                            |
| Transparent depth test                | Opaque depth suppresses a transparent surface behind it                                                                                                | Pending backend-specific pixel results                            |
| Premultiplied composition             | Independent linear equation using straight texel alpha times tint alpha, encoded expected sRGB readback                                                | Pending backend-specific pixel results                            |
| Transparent depth writes              | Intersecting surfaces expose and reject unintended writes without pretending center sorting is exact                                                   | Pending backend-specific pixel results                            |
| Cutout                                | Discarded alpha writes neither color nor depth                                                                                                         | Pending backend-specific pixel results                            |
| Perspective UV                        | Analytical ray-plane UV samples selected where affine interpolation predicts another checker tile                                                      | Pending backend-specific pixel results                            |
| Near/camera-plane clipping            | Analytical visible, near-clipped and behind-camera sample classifications                                                                              | Pending backend-specific pixel results                            |
| Native UI/Graphics order              | Spatial target stays unchanged while automatic UI composites later native Graphics in painter order                                                    | Pending backend-specific pixel results                            |
| Recreation/disposal                   | Stable declared allocation bytes after warmup and idempotent explicit disposal                                                                         | Pending backend-specific pixel results                            |
| WebGL context recovery                | Real lost/restored events, resource generation, image and memory behavior                                                                              | Pending dedicated lifecycle result; not covered by disposal alone |
| Intentional WebGPU device destruction | Terminal device destruction observed explicitly, without claiming unexpected-loss recovery                                                             | Pending dedicated lifecycle result                                |
| Unexpected WebGPU loss/recovery       | Independently induced recoverable failure and verified rebuild, if feasible                                                                            | Unqualified unless a separate reproducible result is supplied     |
| Baseline native depth disposal        | Independent target-creation/unbound-destruction probe, separated from prototype workaround                                                             | Pending diagnostic result; preserve any exposed baseline failure  |
| 2D entry equivalence                  | Matched native versus available entry output and steady-state draw/pass/upload/resource behavior                                                       | Pending control comparison                                        |
| Visual review                         | Captioned static states and deterministic motion evidence, with identified limitations                                                                 | Pending capture and human review                                  |

The pixel suite in [pixelChecks.ts](../pixelChecks.ts) reads the actual `RenderTexture` through the active ExoJS backend. Its expected values use independent scalar geometry and sRGB/PMA equations, with a stated byte tolerance. The hybrid depth-on/depth-off difference is supplementary diagnostic evidence. Nonzero changed pixels, nonblank output, successful shader creation or a ground-point round trip alone do not prove correct visibility or interpolation.

The transparent-intersection oracle intentionally checks the implementation's object-center ordering and disabled depth writes. It does not claim that ordering reproduces physically correct per-fragment composition at crossing surfaces. This is a known algorithmic limitation, not an unexplained pixel failure to hide.

The [lifecycle probes](../lifecycleChecks.ts) are exposed as `verifyGlRecovery()`, `verifyGpuIntentionalLoss()` and `probeBaselineDepthLifetime()` on `window.spatialLab`; the [run guide](../README.md#interactive-lab) specifies their disposable-page boundaries. The experimental renderer explicitly binds its owned target before destruction to exercise the baseline's depth-target release path. That workaround must remain visible alongside the independent native-target probe and original failures. A corrected prototype result does not mean the underlying production disposal behavior was changed or qualified by this PR.

## 4. Measurement protocol and comparison scope

Each timed cell uses a fresh page. Backends and pages run sequentially. Native and unused-availability cells use `native.html`; spatial/projection/mixed cells use the full lab. The fixed camera is yaw 0.65, pitch 0.55 and distance 19, with each selected projection specified in its cell. Sampling uses `timeSeconds = frame / 60`, reset for each cell/repeat. The runner saves warmup observations separately and alternates a deterministic shuffled order with its reverse. Captures and verification occur outside the timed cells. [Runner](../measure.ts)

| Comparison                                         | What is controlled                                                                       | What changes / valid interpretation                                                                 |
| -------------------------------------------------- | ---------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| Native 2D versus optional module available         | Same native entry, scene, textures, camera-derived frozen placement, counts and sampling | Module import only; compare startup/configuration separately from steady-state frames and resources |
| Native frozen sprites versus CPU-projected sprites | Same authored planar fixture, static camera and assets                                   | CPU point projection path/entry differ; verify output and report changed preparation semantics      |
| CPU-projected versus GPU spatial sprites           | Same declared spatial placements, dimensions, camera and texture content                 | GPU homogeneous geometry and depth/visibility semantics; no automatic equivalent-work speedup claim |
| Spatial sprites depth on/off                       | Same spatial fixture and backend                                                         | Depth attachment/test/write costs and changed visibility are deliberate                             |
| Spatial static versus orbit                        | Same geometry/instances and camera model                                                 | Camera moves; immutable data should remain retained unless sorting/culling requires changes         |
| Shared versus distinct textures                    | Same geometry/count, declared content and texture identity count                         | Binding/group behavior; the prototype has one texture per group                                     |
| Opaque versus transparent orbit                    | Same declared population family                                                          | Sorting, blend, writes and overdraw change; report visible/raster differences                       |
| Mesh one versus two geometries                     | Same mesh population settings except geometry assignment                                 | Vertex/index work and compatible instance groups change                                             |
| Mixed UI on/off                                    | Same spatial scene and camera                                                            | Ordinary UI work and composition; verify native UI remains screen-fixed                             |

Count-driven non-diagnostic `hybrid` assigns approximately 25% cubes and 75% quads without UI in its standard measurement cell; `mixed` assigns approximately 50% cubes and 50% quads and adds UI by default. The two-geometry setting can further alter cube assignment. The authored bridge diagnostic has a fixed geometry set and is used for correctness/media. These workloads are not interchangeable with planar sprites. Dynamic ordinary 2D motion and dynamic spatial height animation differ. Do not publish a speed ratio across those unrelated rows.

### Metric meanings

| Metric                                                   | What the experiment records                          | Limit                                                                                                                                                                                                   |
| -------------------------------------------------------- | ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `cpuMs`                                                  | Browser wall time around synchronous `app.update`    | Includes whole-frame CPU work, not only render preparation; not physical GPU execution time                                                                                                             |
| `prepareMs`, `sortMs`, `transformMs`, `cullMs`, `drawMs` | Instrumented lab scopes                              | Scopes may overlap; never add them all to `cpuMs`                                                                                                                                                       |
| `completionWaitMs`                                       | Queue completion wait or GL finish after the update  | Synchronizes this diagnostic harness and changes scheduling; not a pure GPU timer                                                                                                                       |
| `driverWallMs`                                           | Automation round trip around a step                  | Includes browser automation and completion; not engine frame throughput                                                                                                                                 |
| `gpuFrameTimeMs` when available                          | Last resolved asynchronous engine GPU timing         | Unpaired with this CPU sample; GL includes command stream/uploads while WebGPU sums render passes; no cross-backend GPU ranking                                                                         |
| Draw/pass/pipeline/binding/upload counters               | Engine counters plus explicit custom-pass accounting | `bindingRequests` counts logical spatial group-binding requests including cache hits, not physical cache misses; `pipelineChanges` covers spatial phases only; custom uniform traffic has its own scope |
| `gpuMemoryBytes`                                         | Engine resource accountant's declared live bytes     | Excludes driver caches/allocator overhead; not physical VRAM measurement                                                                                                                                |
| `spatialInstanceBytes`, `spatialTargetBytes`             | Source-layout/payload estimates                      | Capacity/format/sample/driver realization matter; not retained JS heap or measured bandwidth                                                                                                            |
| Startup/configuration time                               | Navigation/readiness and explicit configuration      | Optional import occurs during configuration; compilation/allocation and cache warmth differ                                                                                                             |
| Allocation/GC and physical GPU throughput                | No complete allocator/driver profiler in this runner | Mark unavailable unless separately measured with a defined procedure                                                                                                                                    |

Null GPU timers are unavailable, never zero. CPU and asynchronous GPU durations must not be summed. Per-frame `finish`/queue waits serialize execution; the runner can compare identified preparation/submission costs but does not reproduce an unrestricted pipelined game loop. Use an additional explicitly defined real-time throughput test if that becomes a product acceptance criterion.

## 5. Empirical results to populate

Do not fill this table from source arithmetic or expected performance. Split software and physical results, retain repeat-level distributions, and link each populated row to raw cells in the published evidence index. A failure remains a row with its reason.

| Environment/backend | Cell/count               | Samples/repeats | CPU median / p95 | Preparation / sort | Draws / uploads / bytes | Declared memory | Result / interpretation |
| ------------------- | ------------------------ | --------------- | ---------------- | ------------------ | ----------------------- | --------------- | ----------------------- |
| Pending             | Native 2D                | Pending         | Pending          | Pending            | Pending                 | Pending         | No result asserted      |
| Pending             | Module available, unused | Pending         | Pending          | Pending            | Pending                 | Pending         | No result asserted      |
| Pending             | CPU projection           | Pending         | Pending          | Pending            | Pending                 | Pending         | No result asserted      |
| Pending             | Depth spatial sprites    | Pending         | Pending          | Pending            | Pending                 | Pending         | No result asserted      |
| Pending             | Indexed instances        | Pending         | Pending          | Pending            | Pending                 | Pending         | No result asserted      |
| Pending             | Mixed spatial/native UI  | Pending         | Pending          | Pending            | Pending                 | Pending         | No result asserted      |

### Source-derived costs, separate from measurements

The current experimental instance row is 24 float32 values, or 96 bytes. A 960 x 600 RGBA8 color target plus nominal four-byte depth storage is 4,608,000 bytes (about 4.39 MiB), before other targets, multisampling and driver overhead. These are payload calculations from the [experimental source](../SpatialRenderer.ts), not heap/VRAM measurements. The [pipeline audit](pipeline-audit.md) separately distinguishes the existing CPU matrix representation, packed GPU affine row, tint and sprite instance data. Do not use the spatial row alone as a whole-engine memory comparison.

The research adds no required spatial node/matrix/depth allocation to unchanged production 2D source. Quantitative claims about unused import/initialization cost and tree-shaking still require the control entry, selected bundle contents and measured resources. No existing package-size or performance budget is relaxed by this experiment.

## 6. Evidence contents and review delivery

| Artifact                                                                    | Required use                                                                                                                            |
| --------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `run.json`                                                                  | Exact protocol, command, selected cells/order, host, actual browsers/launch arguments, status and errors                                |
| `source-before.json`, `source-after.json`                                   | Revision, dirty state, input hashes and stability check                                                                                 |
| `wrapper.json`, `server.log`                                                | Owned build/server/measurement child statuses and logs                                                                                  |
| `served-build-manifest.json`, `served-build-manifest-after.json`            | Served build metadata and dependency graph before/after acquisition                                                                     |
| `served-artifacts-before.json`, `served-artifacts-after.json`               | SHA-256 of actual HTTP responses for HTML, CSS, JS and manifest-listed chunks/maps; changing served bytes invalidate the wrapper result |
| `dist-inputs-before.json`, `dist-inputs-after.json` plus core-build receipt | Hash esbuild-referenced `dist` inputs; identify the executable but do not alone prove fresh source-to-dist compilation                  |
| `tracked-input.patch` plus committed head or source archive                 | Preserve modifications; hashes alone cannot reconstruct untracked source                                                                |
| `samples.jsonl`                                                             | Raw warmup and measured observations, deterministic frame times and automation wall time                                                |
| `cell-metadata.jsonl`, `cells.jsonl`, `summary.json`                        | Device/surface/settings and per-repeat completion/failure/distribution records                                                          |
| `browser-events.jsonl`                                                      | Console, pipeline/validation/page/crash and request failures                                                                            |
| `verification-and-media.json` / `.jsonl`                                    | Actual correctness assertions, captures, settings, times and errors                                                                     |
| `media/<backend>/*.png`                                                     | Captioned deterministic static states                                                                                                   |
| `hybrid-motion.mp4` or its retained frame sequence                          | Four seconds stepped at 12 fps; illustrative motion, not measured real-time throughput                                                  |
| Generated `README.md`                                                       | Human-readable run index and table                                                                                                      |
| `SHA256SUMS.json`                                                           | Integrity of the complete retained evidence bundle                                                                                      |

Keep generated evidence ignored and uncommitted. Publish review media through the repository's supported PR attachment workflow or provide a downloadable ZIP containing the generated index, captures, raw records, input/build identity and reproduction instructions. The final tracked qualification record should cite the published review artifact and exact revision; it must not link to private workspace notes. A missing MP4 encoder should be recorded with preserved frames, not treated as an invented video. No GIF duplicate is needed when a video exists.

## 7. Physical follow-up and acceptance boundaries

The [RTX 5070 Ti procedure](../README.md#efficient-rtx-5070-ti-follow-up) starts with a small correctness/media panel, then a matched static panel at 1,024 and 8,192 objects with 60 warmup frames, 240 measured samples and three repetitions. Additional mechanisms are selected only to answer remaining questions. Confirm actual NVIDIA selection, keep the same browser build and operating configuration, and retain driver/load/temperature evidence separately. The research runner is not the consolidated benchmark's monitored production evidence envelope.

Report baseline-to-baseline variation before assigning meaning to small timing deltas. Preserve medians and p95 per repeat; pooling every frame can obscure between-run variability. Identify distributions, counter changes and startup/resource costs together. Favorable software CPU observations may motivate the physical experiment, but cannot demonstrate competitive RTX throughput. Unfavorable distinct-texture, transparency, upload or composition costs must remain visible.

The present qualification does not cover a complete material ecosystem, imported glTF, skeletal animation, morphs, shadows, spatial field simulation, generalized Graphics under perspective, negative/zero scales, multi-camera ownership, arbitrary resize/DPR, all compressed textures, production occlusion culling or supported editor workflows. Context/device recovery has a separate result rather than being inferred from disposal. If a capability is later claimed, add its concrete acceptance test and evidence before promoting the public API.

A production direction advances only when the [roadmap gates](decision-roadmap.md) are met: useful target applications, explicit backend parity, deterministic lifetime, optional code/resource boundaries, acceptable matched physical costs and preserved 2D behavior. A working cube or one successful shader compilation is a feasibility observation, not that decision.
