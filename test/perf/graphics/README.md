# Graphics performance harness

These are explicit performance projects, separate from ordinary browser regression lanes. The serial driver launches a fresh browser process for each variant, workload, backend, and measurement mode. A Node-side browser command writes the measured record to stdout; the driver validates it and saves JSON together with source, harness, browser, and host provenance.

## Reproduce

Prepare independent checkouts with the repository's pinned package manager, dependencies, and built tooling. Run the driver from the checkout containing this harness:

```bash
node --import tsx test/perf/graphics/runGraphicsBenchmark.ts \
  --variant baseline=/absolute/path/to/baseline \
  --variant native=/absolute/path/to/candidate \
  --compiled compiled=/absolute/path/to/original-compiled-candidate \
  --backends webgl2,webgpu \
  --workloads small-ui,game-motion,static-rectangles,dynamic-redraw,dynamic-circles,varied-rounded-rectangles,incremental-append,large-rectangles,raster-cache \
  --modes cpu,gpu,alloc \
  --frames 80 --warmup 20 --repeats 1 \
  --out /absolute/path/to/evidence \
  --browser /absolute/path/to/chromium
```

`--browser` is optional when Playwright's installed Chromium is available. The driver uses the existing `CHROMIUM_WEBGL2_ARGS` and `CHROMIUM_WEBGPU_ARGS` profiles. It copies only this benchmark's TypeScript files and its dedicated Vitest configuration into the comparison checkouts. It never replaces runtime source. All variants run source through Vite with `__DEV__=false`, including the fallback global used by prebundled modules; the actual flag is recorded. This exercises production branches, not a minified distribution bundle. `--compiled` loads that checkout's original `CompiledGraphics`; a checkout without that class cannot run that representation.

Run comparisons without concurrent browsers, builds, or other CPU-intensive work on the host. Runtime source and the harness must remain unchanged across the run. The driver checks the `src/` content digest and the canonical and copied harness digests before and after each cell and against their initial digests. Each JSON record also contains the checkout commit, merge base with the first reference checkout, working-tree status, lockfile hash, harness hash, browser executable hash, launch flags, and host metadata. A changed runtime or harness aborts the run.

Variants run consecutively within each matched mode/workload/backend/repeat group. Argument order reverses in alternating groups, keeping the baseline and native variants adjacent when supplied in the order above and alternating which one runs first. The exact cell order is recorded. This reduces systematic order bias; it cannot eliminate host drift or replace independent repeated runs.

The output directory contains one JSON file per cell and an incrementally updated `manifest.json`. Separate invocations append to the manifest; rerunning the same cell identifier replaces that record. Use separate directories for experiments with different parameters. Failed cells produce a failure log and stop the driver instead of becoming successful measurements.

For a small smoke check, select one workload, one mode, and three measured frames after one warmup frame. Such a check establishes transport and execution only; it is not qualification evidence.

## Workloads

All scenes use the same authored calls, alternating two opaque colors, and a 480-pixel grid inside a 512 by 512 target.

| Workload                    | Authored shapes | Shape mix                                                        | Per-frame operation                            |
| --------------------------- | --------------: | ---------------------------------------------------------------- | ---------------------------------------------- |
| `small-ui`                  |              64 | Circle, rounded rectangle, rectangle                             | Reuse unchanged scene                          |
| `game-motion`               |             512 | Circle, rounded rectangle, rectangle                             | Translate the common root                      |
| `static-rectangles`         |           2,048 | Rectangle                                                        | Reuse unchanged scene                          |
| `dynamic-redraw`            |             512 | Rectangle                                                        | Clear and reauthor every frame                 |
| `dynamic-circles`           |             512 | Circle                                                           | Clear and reauthor every frame                 |
| `varied-rounded-rectangles` |           1,000 | Rounded rectangles with varied widths, heights, and corner radii | Reuse unchanged scene                          |
| `incremental-append`        | 9,000 initially | Rectangle                                                        | Append one rectangle per warmup/measured frame |
| `large-rectangles`          |          18,000 | Rectangle                                                        | Reuse unchanged scene                          |
| `raster-cache`              |           2,048 | Rectangle                                                        | Reuse the native `cacheAsTexture` result       |

These workloads measure the current native Graphics path, the ordinary baseline, and the original explicit compiled snapshot under the same harness. The compiled static, moving, and cached scenes destroy their source immediately after the snapshot. The compiled redraw scene retains its source, clears and reauthors it, and replaces the snapshot every frame. The append scene uses the same immediate authoring call on all three candidates; the compiled arm resnapshots the growing source each frame. Initial and final authored shape counts are recorded, including append operations during warmup. Construction and initial compilation are recorded separately. Per-frame rebuild cost belongs to the redraw or append timing.

`sourceMeshCount` counts authored children before any source destruction. `representationMeshCount` and representation vertex/index counts inspect the actual rendered root's retained mesh data. A raster cache additionally presents its native cached quad; that quad is not included in the representation mesh data counts. Native draw and upload counters show its actual submission behavior.

## Measurement boundaries

Both APIs render to an explicit single-sample `Rgba8Srgb` RenderTexture. This keeps target format and output semantics matched and avoids depending on platform canvas presentation support. The result measures native offscreen rendering. It does not measure canvas presentation or browser compositing.

- **CPU mode:** `performance.now()` brackets scene mutation, backend stats reset, clear, native render-plan submission, and `flush()`. `queue.onSubmittedWorkDone()` for WebGPU and `gl.finish()` for WebGL2 occur after that interval. Frames are serialized with completed work between them; this is submission latency, not pipelined application throughput. Raw samples and nearest-rank p50, p95, and p99 are retained. Backend initialization, the first frame, and scene construction are reported separately from the warmed window.
- **GPU mode:** the engine's optional native timer is enabled in a separate process. WebGPU records the sum of timestamped render-pass intervals, excluding queue uploads; WebGL2 uses its native elapsed-query support when available. Results may trail the current frame. An unsupported timer produces `null`, never a CPU-time substitute. A timestamp query on a software adapter remains a software-adapter measurement.
- **Allocation mode:** a separate process uses CDP `HeapProfiler.startSampling` at a 512-byte interval and includes objects collected by minor and major GC. It stores the complete sampled call tree, whole-page estimates, and engine-attributed estimates. Engine attribution follows source URLs and native child frames. Sampling is approximate; typed-array backing stores are not fully represented. CPU percentiles from this instrumented mode are not reported as benchmark CPU results.
- **Retained heap:** allocation mode collects garbage and reads CDP `Runtime.getHeapUsage` before the scene, after warmup, after the measured window, and after teardown. The signed window delta includes the full browser test page and runtime, including JIT and test infrastructure. It is not a precise engine-only retained-memory or leak measurement. Backing-store and embedder fields are preserved when supplied by CDP.
- **Native counters:** each non-allocation frame records draw calls, submitted nodes, batches, render passes, buffer and texture upload bytes, and the engine's GPU-memory estimate. These are native accounting values, not driver memory measurements.
- **Compilation counters:** lightweight wrappers count actual native shader-stage/module and program/pipeline creation calls after backend initialization. The first frame, end of warmup, end of the measured window, and individual measured-frame deltas are recorded. These include lazily created texture-normalization or mipmap programs, but exclude built-in initialization/prewarm. Wrappers increment counters without retaining descriptors or allocation-heavy call logs.
- **Geometry work counters:** benchmark-only wrappers observe actual methods after initial authored construction, without adding a core API. `graphicsVariantAllocations` counts native `GraphicsMesh._createVariant` calls, including the scale-zero source-data wrapper; `adaptiveVariantAllocations` is the subset with positive scale, where a new detail variant is allocated. Reusing an existing variant does not increment either count. `geometryInvalidations` counts all `Geometry.invalidate()` calls, including packed data and other geometry, so it is not itself a tessellation count. `analyticEncodedGeometryUpdates` counts analytic helper updates that advance their Geometry version after encoded vertex/UV data change. These hooks are discovered structurally from the first source child; unavailable native or analytic hooks remain `null`, including on older comparison checkouts. Initial authoring is excluded; snapshots after initial compilation, first frame, warmup, and measured window establish the boundaries. `geometryWorkDuringWindow` and each non-allocation frame's `geometryWork` are deltas. Wrappers retain no per-call objects or logs, and their scalar bookkeeping cost is included in CPU timing where applicable. Functions are restored at teardown.
- **Render-array identity proxy:** `firstMeshRenderArrayIdentityChanges` counts changes to the first representation mesh's render-vertex array identity across warmup and measurement, excluding its initial observation. It is not geometry regeneration: analytic updates mutate arrays in place, while selecting a cached detail variant can change identity without generating geometry.

The harness checks WebGPU validation scopes and WebGL errors before publishing a record. Browser rendering correctness, edge quality, clip/mask behavior, multisample mutation, and lifecycle regressions have their own focused suites; timing these nine scenes does not establish those separate contracts. The original CompiledGraphics rejects live `addShape` sources, so retained-descriptor mutation is a separate capability difference rather than a silently adapted compiled benchmark.

## Interpretation

Compare identical backend, workload, mode, frame count, warmup count, and browser provenance. Review the full distribution and native counters alongside CPU percentiles. A small scene can have lower absolute cost while a percentage looks large, and a finite frame window does not characterize all application frame tails. With the default 80 measured frames, nearest-rank p99 is the largest sample; one run is not an estimate of run-to-run uncertainty.

An unchanged original CompiledGraphics checkout can have a different merge base from the ordinary baseline and native candidate. Its record preserves that fact. Such a result compares the complete candidates; differences cannot automatically be attributed solely to the snapshot class. Physical-GPU performance, multiple browser families, application presentation, and broader content require additional hosts and workloads.
