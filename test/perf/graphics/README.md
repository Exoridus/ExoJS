# Graphics performance harness

These are explicit performance projects, separate from ordinary browser regression lanes. The serial driver launches a fresh browser process for each variant, workload, backend, and measurement mode. A Node-side browser command writes the measured record to stdout; the driver validates it and saves JSON together with source, harness, browser, and host provenance.

## Reproduce

Prepare independent checkouts with the repository's pinned package manager, dependencies, and built tooling. Run the driver from the checkout containing this harness:

```bash
node --import tsx test/perf/graphics/runGraphicsBenchmark.ts \
  --variant baseline=/absolute/path/to/baseline \
  --variant native=/absolute/path/to/candidate \
  --variant msaa-base=/absolute/path/to/actual-pr-base \
  --compiled compiled=/absolute/path/to/original-compiled-candidate \
  --backends webgl2,webgpu \
  --workloads small-ui,game-motion,static-rectangles,dynamic-redraw,dynamic-circles,varied-rounded-rectangles,incremental-append,large-rectangles,raster-cache \
  --modes cpu,gpu,alloc \
  --frames 80 --warmup 20 --repeats 1 \
  --out /absolute/path/to/evidence \
  --browser /absolute/path/to/chromium
```

`--browser` is optional when Playwright's installed Chromium is available. `--browser-profile ci` is the default and preserves the existing `CHROMIUM_WEBGL2_ARGS` and `CHROMIUM_WEBGPU_ARGS` launch flags. `--browser-profile native` removes the forced SwiftShader flag from WebGL2 and keeps the existing native-compatible WebGPU flags. Native mode fails before scene construction if the obtained adapter is software, fallback, or cannot be identified as hardware; it never downgrades to a CI measurement. Each result records the selected profile, exact requested browser arguments, and obtained adapter identity. Use separate output directories for CI and native runs.

The driver copies only this benchmark's TypeScript files and its dedicated Vitest configuration into the comparison checkouts. It never replaces runtime source. All variants run source through Vite with `__DEV__=false`, including the fallback global used by prebundled modules; the actual flag is recorded. This exercises production branches, not a minified distribution bundle. `--compiled` loads that checkout's original `CompiledGraphics`; a checkout without that class cannot run that representation.

For native texture-region qualification, run the same driver with `--browser-profile native --workloads texture-region-32,texture-region-256 --backends webgl2,webgpu`. Keep CPU, GPU, and allocation modes in their separate cells. Confirm the recorded adapter is the intended physical device before interpreting the results; native admission establishes hardware identity, not a particular GPU model.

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
- **API buffer counters:** separate observers count source-write calls and requested source bytes, buffer-object creation calls, storage requests and requested capacity, and immediately mapped-at-creation capacity. They start after backend initialization. WebGL source-bearing `bufferData` and `bufferSubData` calls contribute source writes; numeric `bufferData` contributes storage only. WebGPU `queue.writeBuffer` contributes source writes. `createBuffer` contributes an object/storage request; the returned `GPUBuffer.size` and immediate `mapState` provide its API-reported capacity without reading the caller's descriptor twice. These are requested API work, not physical transfers, accepted commands, or driver memory. Do not add storage capacity, source bytes, mapped capacity, or the partial native accountant together.
- **Native pack-cache counters:** a one-time scan of already-created registry renderers finds the internal pack cache before scene construction and measurement. The observer compares the returned pack with the entry identity before and after `get()`: a new identity counts a creation, the surviving identity counts a hit, and `null` counts a decline. Retries can add calls. Removals are not labeled evictions because source disposal, capacity/idle retirement, and clear have different causes. Older checkouts without this hook report `null` and a reason; no new runtime module is imported into them.
- **Compilation counters:** lightweight wrappers count actual native shader-stage/module and program/pipeline creation calls after backend initialization. The first frame, end of warmup, end of the measured window, and individual measured-frame deltas are recorded. These include lazily created texture-normalization or mipmap programs, but exclude built-in initialization/prewarm. Wrappers increment counters without retaining descriptors or allocation-heavy call logs.
- **Geometry work counters:** benchmark-only wrappers observe actual methods after initial authored construction, without adding a core API. `graphicsVariantAllocations` counts native `GraphicsMesh._createVariant` calls, including the scale-zero source-data wrapper; `adaptiveVariantAllocations` is the subset with positive scale, where a new detail variant is allocated. Reusing an existing variant does not increment either count. `geometryInvalidations` counts all `Geometry.invalidate()` calls, including packed data and other geometry, so it is not itself a tessellation count. `analyticEncodedGeometryUpdates` counts analytic helper updates that advance their Geometry version after encoded vertex/UV data change. These hooks are discovered structurally from the first source child; unavailable native or analytic hooks remain `null`, including on older comparison checkouts. Initial authoring is excluded; snapshots after initial compilation, first frame, warmup, and measured window establish the boundaries. `geometryWorkDuringWindow` and each non-allocation frame's `geometryWork` are deltas. Wrappers retain no per-call objects or logs, and their scalar bookkeeping cost is included in CPU timing where applicable. Functions are restored at teardown.
- **Render-array identity proxy:** `firstMeshRenderArrayIdentityChanges` counts changes to the first representation mesh's render-vertex array identity across warmup and measurement, excluding its initial observation. It is not geometry regeneration: analytic updates mutate arrays in place, while selecting a cached detail variant can change identity without generating geometry.

The harness checks WebGPU validation scopes and WebGL errors before publishing a record. Browser rendering correctness, edge quality, clip/mask behavior, multisample mutation, and lifecycle regressions have their own focused suites; timing these nine scenes does not establish those separate contracts. The original CompiledGraphics rejects live `addShape` sources, so retained-descriptor mutation is a separate capability difference rather than a silently adapted compiled benchmark.

## Buffer observation semantics and availability

The source-range rules follow the [WebGPU `writeBuffer` specification](https://gpuweb.github.io/gpuweb/#dom-gpuqueue-writebuffer) and the [WebGL2 buffer overloads](https://registry.khronos.org/webgl/specs/latest/2.0/#3.7.3). Typed-array offsets and lengths use elements; ArrayBuffer and DataView ranges use bytes. A typed-array subview contributes its own range, not the entire backing allocation. Omitted length means the remainder. WebGPU explicit size zero means zero bytes; WebGL explicit length zero means the remainder. A numeric WebGL `bufferData` request has no CPU source payload, and an invalid null source is not reported as a successful zero-byte upload.

Fixed-parameter wrappers preserve the receiver, arguments, overload arity, return value, and original exceptions. Counters and availability change only after the original call returns without a synchronous exception; asynchronous GPU validation and GL errors still invalidate the benchmark cell. The wrappers use scalar counters without per-call logs, rest arrays, or per-buffer bookkeeping objects. Unsupported or coercion-sensitive source ranges make the affected metric group unavailable without performing an extra conversion. Installation rolls back if any required method cannot be replaced. Cleanup restores the original own-property descriptor or removes an inherited-method shadow, including after failure; it does not overwrite a later observer's replacement.

CPU and GPU modes record cumulative API/pack snapshots after initial compilation, after the first frame, after warmup, and after the measured window. New first-frame and per-frame snapshots follow the completion drain, matching the warmup/window boundary, while the CPU timer and existing native/geometry samples retain their original scope. `bufferTrafficDuringWindow` and `packCacheDuringWindow` subtract the warmup boundary. Every non-allocation sample contains the corresponding frame deltas; strict reporting reconciles their sums with the cumulative window and rejects availability that reappears after becoming unknown. Snapshot objects are created outside the CPU interval. The fixed API wrapper cost and native-only pack map lookups are inside CPU timing where applicable.

Source-write bytes exclude direct writes into mapped buffer ranges: those writes do not call `queue.writeBuffer`, and mapped capacity is not a substitute for their byte count. The separately reported object/storage/mapping counters expose the creation work without claiming total CPU-to-GPU transfer bytes.

The new API and pack observers are **disabled in allocation mode**. Their snapshots remain `null`, with the reason `disabled during sampled allocation to preserve existing attribution`; no per-frame sample objects are created there. Existing compilation/geometry observers and the source-URL attribution rule are unchanged. A missing API, old pack hook, or unsupported range is never silently represented as zero work. Compare API ratios only when both sides expose the metric with the same definition.

Records with these observers use schema version 2 and carry their instrumentation definition. Preserve schema-1 records and their exact report generator when qualifying a later run; do not fill absent historical fields with zeros or retrofit new metrics. A strict schema-2 report must bind commits, source and harness hashes, browser/settings, representations, observer definitions, and expected availability to a fresh freeze. Diagnostic smoke records establish transport, API support, and counter reconciliation only.

## Interpretation

Compare identical backend, workload, mode, frame count, warmup count, and browser provenance. Review the full distribution and native counters alongside CPU percentiles. A small scene can have lower absolute cost while a percentage looks large, and a finite frame window does not characterize all application frame tails. With the default 80 measured frames, nearest-rank p99 is the largest sample; one run is not an estimate of run-to-run uncertainty.

Schema-1 and schema-2 CPU timings have different observer overhead. They cannot establish a causal before/after timing ratio for a runtime repair. Use the matched schema-2 actual-base/native comparison for performance, and source regressions plus observed pack creations and API buffer calls to verify the repaired mechanism.

An unchanged original CompiledGraphics checkout can have a different merge base from the ordinary baseline and native candidate. Its record preserves that fact. Such a result compares the complete candidates; differences cannot automatically be attributed solely to the snapshot class. Physical-GPU performance, multiple browser families, application presentation, and broader content require additional hosts and workloads.
