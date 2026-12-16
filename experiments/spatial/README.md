# Spatial rendering research lab

This repository-only experiment investigates projection-based 2.5D, depth-aware sprite/mesh composition and a bounded indexed 3D path using ExoJS's existing renderer owner. It shares the actual ExoJS device/context, textures, render targets, output transform and screen-space UI. It introduces no stable public exports, release version changes or mandatory spatial dependency for ordinary 2D applications. Its classes and local backend-internal type bridges are research code, not a supported installed-package API.

Production source observations use `next` revision [`cedc958828a39bbb8fcebd88dfae169e0a5e6907`](https://github.com/Exoridus/ExoJS/tree/cedc958828a39bbb8fcebd88dfae169e0a5e6907). Each execution must retain its own experimental revision, dirty-state record, source hashes and built-artifact identity. A successful research run does not qualify a production 3D engine or physical GPU performance.

## Measured assessment

The frozen implementation at [`7eb63000d8ae50a50748a052e70caacb4dbdc1cf`](https://github.com/Exoridus/ExoJS/tree/7eb63000d8ae50a50748a052e70caacb4dbdc1cf) completed 120 cell executions, 3,840 measured samples and 1,920 warmup samples. Both WebGL2 and WebGPU passed 13 independent pixel/resource assertions in both final panels. These are **Chromium/SwiftShader software diagnostics**; no physical GPU throughput claim follows. The matched native, imported-but-unused and frozen CPU-projected controls have identical pixels and recorded draw/pass/upload/resource counters. Optional import still retains code, and its JS heap cost is unresolved. The [qualification record](docs/qualification.md) preserves revisions, raw evidence, unfavorable tails and measurement limits.

The engineering recommendation is **conditional optional hybrid rendering**, preserving the specialized 2D execution path. The supplemental diagnostics expose useful culling and instance reuse, but also transparency batching costs and two baseline WebGPU defects: unbound depth-target disposal and unrecorded retained-transform buffer uploads. Their acquisition completed 16/16 cases while `allChecksPassed` correctly remains false. The prototype's local disposal workaround does not fix production code. General-purpose 3D, a stable spatial public API and RTX 5070 Ti performance remain separate gates in the [roadmap](docs/decision-roadmap.md).

## Read the investigation

| Document                                            | Purpose                                                                                           |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| [Decision and roadmap](docs/decision-roadmap.md)    | Alternatives, recommendation, prerequisites and go/no-go milestones                               |
| [Production pipeline audit](docs/pipeline-audit.md) | Current execution path, 2D assumptions, reuse and transform/storage costs                         |
| [Integration audit](docs/integration-audit.md)      | Assets, Lighting/Lightmap, separate VFX candidates, gameplay, animation, UI and editor seams      |
| [Optimization matrix](docs/optimization-matrix.md)  | Which optimizations transfer, which need different algorithms, and what to measure                |
| [External research](docs/external-research.md)      | Primary technical references and competitive architecture comparison                              |
| [API alternatives](docs/api-options.md)             | Proposed class/package boundaries and usage sketches; these are not current APIs                  |
| [Qualification record](docs/qualification.md)       | Evidence contract, actual execution record, interpretation limits and physical-hardware follow-up |

## What executes

| Mode              | Actual path                                                                                                           | Intended question                                                                        |
| ----------------- | --------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `native-2d`       | Separate `native.html` entry; ordinary ExoJS `Sprite`/`Container`, frozen projected fixture prepared at configuration | Existing 2D steady-state reference without runtime spatial imports                       |
| `available-2d`    | Same separate entry and rendering, with the experimental renderer module imported but never constructed               | Cost of optional code being imported while spatial resources remain unused               |
| `projected`       | CPU point projection and depth-dependent sprite scale; existing native sprite batches                                 | How far the stock sprite path can support camera-facing spatial presentation             |
| `spatial-sprites` | Indexed quad instances, homogeneous GPU projection and billboard flags, optional true depth                           | Perspective interpolation, clipping, depth and static-instance reuse under camera motion |
| `hybrid`          | Authored ground/bridge/supports/sprites/cubes/glass diagnostic when `diagnostic=true`                                 | Sprite/mesh intersections, depth versus painter ordering and transparency limits         |
| `meshes`          | Native indexed cube/quad geometry, persistent buffers, instancing and a simple directional illumination term          | Minimum meaningful native geometry path and geometry/material grouping costs             |
| `mixed`           | Cube/quad population with optional ordinary native UI                                                                 | Cost and ordering of spatial rendering followed by screen-space composition              |

The authored hybrid diagnostic has a fixed object set. Its count slider does not create that many bridges. Without the diagnostic flag, `hybrid` assigns every fourth item to geometry (approximately 25% cubes and 75% quads) and the standard measurement cell has no UI; `mixed` assigns every second item to geometry (approximately 50% cubes and 50% quads) and includes UI by default. A two-geometry variant can further change the cube assignment. The 2D control's motion is screen-space motion and differs from dynamic world-height motion. Those rows are not equivalent workloads. The current spatial batcher binds one texture per group; it does not inherit the stock sprite batcher's multiple-texture optimization automatically. See [SpatialPopulation](SpatialPopulation.ts), [LabScene](LabScene.ts), [native reference](native.ts) and [SpatialRenderer](SpatialRenderer.ts).

## Prerequisites and focused checks

Use the repository's declared Node 24 and pnpm versions and an installed checkout following [CONTRIBUTING](../../CONTRIBUTING.md). The lab imports the built package through public entry points; it does not silently substitute production source for stale or missing `dist`. Build the core package after source or dependency changes:

```sh
pnpm build
```

The standalone experiment has its own strict TypeScript configuration and focused numerical tests. Run these from the repository root and retain their actual output for the tested tree:

```sh
node node_modules/typescript/bin/tsc --project experiments/spatial/tsconfig.json --noEmit
node --import tsx --test experiments/spatial/spatial-math.node.ts
git diff --check
```

These commands cover neither the repository's full applicable PR validation contract nor browser image correctness. The presence of test source, or this guide, is not a recorded passing result. The [qualification record](docs/qualification.md) owns results and exact identities.

The browser runner uses the repository's Playwright dependency. On a normal development host install its browser with the existing repository command, or pass an explicitly identified compatible Chromium executable:

```sh
pnpm exec playwright install chromium
```

`ffmpeg` is optional for MP4 encoding. Without it, deterministic captured PNG frames remain evidence and the encoding failure is recorded. Do not equate encoded playback speed with rendering throughput.

## Interactive lab

Build and serve the experiment from the repository root:

```sh
node --import tsx experiments/spatial/cli.ts serve --port 4178
```

Open `http://127.0.0.1:4178/?backend=webgl2` or `http://127.0.0.1:4178/?backend=webgpu`. The server binds to loopback. `cli.ts` builds once; restart it after changing lab source. Output goes to the ignored `.workspace/spatial/site` directory. `node --import tsx experiments/spatial/cli.ts build` builds without leaving a server running.

Drag the canvas to orbit, use the wheel to change distance, click to inspect approximate object/ground picking, and use the controls to change populations, depth, camera projection, dynamics, textures, culling and UI. The hybrid view deliberately exposes intersections that a single scalar transparent-object sort cannot solve.

For deterministic verification use `?backend=webgl2&manual=1` or `?backend=webgpu&manual=1`. In that mode the application has no autonomous frame loop. The browser console can drive the existing lab API:

```js
await window.spatialLab.configure({ mode: 'hybrid', diagnostic: true, depth: true, ui: true });
await window.spatialLab.step(0.6);
await window.spatialLab.verify();
await window.spatialLab.metadata();
```

The verification uses actual backend readback and independent expected colors/geometry. It covers both opaque submission orders, painter controls, transparent depth rejection and disabled writes, texture/tint alpha multiplication, cutout, perspective texture interpolation, near/camera-plane clipping, native UI/Graphics order and repeated resource disposal. A changed image or a nonblank screenshot alone does not satisfy those assertions. Use the runner below for a saved verification record. Ground/object picking is a ground-plane ray intersection plus a conservative world AABB approximation; it is not alpha-aware or triangle-accurate picking.

Lifecycle checks are separate from routine frame sampling. On the WebGL2 manual page, run the real loss/restoration check with `await window.spatialLab.verifyGlRecovery()`. On a fresh disposable WebGPU manual page, `await window.spatialLab.probeBaselineDepthLifetime()` diagnoses native depth-target disposal independently of the spatial renderer. On another fresh WebGPU page, `await window.spatialLab.verifyGpuIntentionalLoss()` intentionally destroys the device and is terminal for that page; reload before doing further work. Intentional destruction is not evidence that an unexpected device loss recovers. Preserve these returned records separately from timing cells. [Lifecycle checks](lifecycleChecks.ts)

## Reproducible bounded runs

The convenience wrapper owns the build/server process and launches the browser runner in the same execution environment. It avoids assuming that an independently started server is reachable from another execution namespace. It accepts measurement options plus `--port` and `--startup-timeout`; its own server URL replaces `--url`.

```sh
node --import tsx experiments/spatial/run.ts --help
node --import tsx experiments/spatial/run.ts --quick --list
node --import tsx experiments/spatial/run.ts --out .workspace/spatial/quick-01 --quick
```

Each output directory must be new or empty. Output inside the repository must be ignored. Previous failures and unfavorable measurements remain separate records; choose a fresh name instead of overwriting them. Do not edit source, dependencies or experiment documentation during acquisition: the runner compares input fingerprints before and after the run. It also checks the actual backend, a 960 x 600 backing surface, DPR 1 and manual stepping.

Quick mode selects static rows at 128 and 1,024 objects, 12 warmup frames, 32 measured samples and two repetitions by default. It runs both backends sequentially. Every timed cell gets a fresh page; `native-2d` and `available-2d` use the isolated native entry. The cell order is deterministically shuffled and reversed on alternating repetitions. Quick timing is diagnostic, especially at submillisecond costs and in the distribution tail.

Use `--list` before selecting a larger panel. `--full` makes dynamic, camera-orbit, distinct-texture, transparent, culling, two-geometry, orthographic, depth-disabled and UI-disabled variants available; it is not a requirement to execute them all. `--cells` matches substrings, combined with mode/count filters. For example:

```sh
node --import tsx experiments/spatial/run.ts --full --modes spatial-sprites --counts 8192 --cells static,orbit,textures-16,depth-disabled --list
```

To connect to an already owned server instead of using the wrapper:

```sh
node --import tsx experiments/spatial/measure.ts --url http://127.0.0.1:4178 --out .workspace/spatial/manual-server-01 --quick
```

The lower-level form makes the operator responsible for matching the served build to the recorded source. Keep the build manifest and served JavaScript hashes with the run; Git identity alone does not prove which `dist` or browser bundle executed.

### Software renderer profile for this execution host

The investigation host lacked a system Chromium and the normal Playwright Chromium 153 download returned HTTP 403. A separately obtained `@sparticuz/chromium@158.0.0` artifact provided `/tmp/chromium`, reporting Chromium `158.0.8127.0`. This is explicit browser provenance, not the normal Playwright browser or a physical NVIDIA measurement. See the [environment record](docs/qualification.md) for what was actually executed and its retained receipts.

The optional `chromium-vulkan` software profile supplies Vulkan/SwiftShader launch arguments needed by this browser environment. It applies the same requested profile to both backend launches and cannot be combined with `--physical`. A raw WebGPU canvas succeeding under that profile is only an environment capability probe; ExoJS qualification still requires its own recorded assertions.

```sh
node --import tsx experiments/spatial/run.ts --out .workspace/spatial/software-01 --executable /tmp/chromium --software-profile chromium-vulkan --quick
```

Do not install this server-oriented browser artifact as an ExoJS production dependency or silently substitute it for another browser in a comparison. The normal runner profile remains available; failures of that profile are evidence, not zero-cost results. `run.json` records actual browser version, executable, launch arguments and device identity.

### Supplemental correctness and counter diagnostics

With the lab server already running as described above, the focused probe uses fresh pages for culling equivalence, 16-texture transparent ordering, actual queue-write accounting and lifecycle cases:

```sh
node --import tsx experiments/spatial/probe.ts --url http://127.0.0.1:4178 --out .workspace/spatial/probe-review-01 --executable /tmp/chromium --software-profile chromium-vulkan
```

This CLI is **software diagnostic tooling, with no `--physical` option**. Its default WebGL launch also forces SwiftShader; omitting the alternate profile does not make it a physical probe. Use the main `run.ts --physical` procedure below for hardware timing. The probe's four sampled frames are counter/correctness observations, and queue instrumentation must not enter timing comparisons.

The completed final probe rejects 3,379 of 8,192 objects with identical pixels on both backends. At 8,192 objects and 16 textures, opaque content groups into 16 spatial draws while the ordered transparent fixture requires 8,192. It independently reproduces the baseline depth-lifetime defect and actual WebGPU queue writes hidden by zero native counters. Known baseline failures remain explicit; intentional GPU destruction does not qualify unexpected-loss recovery. See [the qualification record](docs/qualification.md) for exact identities and results.

## Efficient RTX 5070 Ti follow-up

Use a local desktop session, a freshly built frozen research checkout and one explicitly chosen Chrome/Chromium executable for both backends. Close other graphics-intensive applications and keep the power/thermal configuration stable. Record OS, driver, browser and adapter identity; check the actual backend's device description against the RTX 5070 Ti rather than relying solely on the installed card. A hybrid laptop or remote desktop can select a different adapter.

`--physical` uses a headed browser, removes software-forcing profile arguments and rejects a software/fallback or unrecognized device identity. Unknown identity fails closed. It does not certify the driver, require the specific RTX model, provide telemetry monitoring or turn the research protocol into release qualification. If the identity is masked or another GPU is selected, fix the environment and rerun; do not relabel an unverified run.

First acquire a short correctness/media panel. Replace the executable path with the actual browser location; the quoted Windows path is an example, not a required platform:

```sh
node --import tsx experiments/spatial/run.ts --out .workspace/spatial/rtx-correctness-01 --physical --executable "C:/Program Files/Google/Chrome/Application/chrome.exe" --modes native-2d,spatial-sprites,meshes,mixed --counts 128 --warmup 12 --samples 16 --repeats 1 --no-video
```

After resolving any image or execution failure, run the matched static panel. This deliberately limits the initial physical acquisition to two populations and six paths, rather than a broad release campaign:

```sh
node --import tsx experiments/spatial/run.ts --out .workspace/spatial/rtx-static-01 --physical --executable "C:/Program Files/Google/Chrome/Application/chrome.exe" --quick --modes native-2d,available-2d,projected,spatial-sprites,meshes,mixed --counts 1024,8192 --warmup 60 --samples 240 --repeats 3 --no-media
```

The exact native versus unused-availability control is the direct 2D-overhead comparison. Native meshes and mixed geometry have different workloads and must not be presented as speedups over sprites. CPU projection versus GPU/depth sprites changes semantics and may change visibility; explain those changes alongside timing. Use the per-cell raw samples and counters to check matching rather than assuming mode names imply equivalence.

Select additional mechanism tests only to resolve a remaining question. For example, the following limits the extra panel to spatial sprites at 8,192 objects; substring `orbit` also selects transparent/culling orbit variants:

```sh
node --import tsx experiments/spatial/run.ts --out .workspace/spatial/rtx-sprite-mechanisms-01 --physical --executable "C:/Program Files/Google/Chrome/Application/chrome.exe" --full --modes spatial-sprites --counts 8192 --cells static,orbit,textures-16,depth-disabled --warmup 60 --samples 240 --repeats 3 --no-media
```

Capture NVIDIA driver/load evidence in a separate terminal if available, retain it with the review bundle, and stop the command after the run:

```sh
nvidia-smi --query-gpu=index,name,uuid,driver_version,pstate,temperature.gpu,utilization.gpu,utilization.memory,memory.used,clocks.current.graphics,power.draw --format=csv --loop=1
```

The script does not automatically ingest that telemetry. Save terminal output explicitly and identify its time interval. Report per-repeat median/p95 and the baseline-to-baseline spread before interpreting small differences. Change one workload dimension at a time; keep browser/backend, dimensions/DPR, texture data, camera, sample policy and hardware fixed. Larger counts are appropriate only if the selected panel has not exposed a concrete scaling limit. See [qualification interpretation](docs/qualification.md) for CPU/GPU timing and memory limitations.

## Evidence and repository boundaries

The runner preserves `run.json`, source identities, raw `samples.jsonl`, cell records, browser failures, a summary, verification results and separate still/motion captures. The generated `README.md` indexes the run; `SHA256SUMS.json` binds its files. The wrapper adds `wrapper.json`, `server.log`, served build manifests, HTTP artifact hashes and referenced `dist` input hashes before/after execution. It rejects changed served artifacts; the recorded `dist` bytes still require a fresh-build receipt to associate them with the source. Keep the complete bundle when archiving or sharing; a favorable summary row without its inputs and failures is insufficient.

PNG stills and the optional deterministically stepped MP4 are captured outside timed samples. They establish the stated visual state and motion sequence, not real-time frame rate. Review media belong in the PR attachment or downloadable review ZIP with its index and reproduction guide. Keep generated evidence ignored and uncommitted in accordance with [AGENTS](../../AGENTS.md); do not add experimental modules to production exports or relax existing size/performance gates.

The repository's consolidated [`pnpm bench` workflow](../../packages/exojs-bench/README.md) remains the authority for its supported benchmark/release evidence. This lab has workloads and renderer internals outside that benchmark catalog, so its bounded research runner reports a distinct schema and does not masquerade as `pnpm bench --qualify` evidence. A subsequent production proposal must add the necessary supported contracts and regression guards through their normal review process.
