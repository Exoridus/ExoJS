# Matched native stroke evidence

This fixture draws through native `Graphics`, resolves an `Rgba8Srgb` RenderTexture, and writes its exact pixels to PNG. The 2D canvas only transports the readback into the PNG encoder; it does not draw the strokes. The same fixture can import a separate baseline source checkout with `--root`.

```bash
node --import tsx test/perf/graphics-strokes/capture.ts \
  --root /absolute/path/to/source-checkout \
  --backend webgl2 \
  --chromium /absolute/path/to/chromium \
  --out /absolute/path/to/stroke-evidence \
  --motion
```

Repeat with `--backend webgpu` and a separate output directory. Without `--chromium`, Playwright selects its installed Chromium. Baseline and candidate runs must use the same fixture digest, browser, launch arguments and settings. The Vite cache belongs to the output directory so concurrent runs do not share writable caches.

## Scenarios

The target view is 768 x 432. The 48 stills cover each scenario at target density 1 and 2, each with requested sample counts 1 and 4. Contours are captured with local, screen and minimum width policies at zoom 0.75; opacity uses the same policies at zoom 0.8. Width and grid stills additionally cover zoom 0.0001, 0.1, 10 and 10,000. Requested and effective sample counts are separate manifest fields.

| Scenario | Arrangement                                           | What to inspect                                                                                                                                                                                                                          |
| -------- | ----------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Styles   | Three columns, three rows                             | Butt/round/square caps; miter/round/bevel joins; inside/center/outside closed-rectangle alignment. Dark dashed guides mark the authored rectangle.                                                                                       |
| Dashes   | Three columns, two rows                               | A joined open path, an odd dash array on a cubic curve, and a closed contour. Top row uses local width 8; bottom row uses local width 1 with a 3-texel minimum.                                                                          |
| Widths   | Three columns, three rows                             | Rows compare local, screen and minimum width. Columns compare uniform, nonuniform and reflected transforms. Each cell has its own clip; thick local strokes cannot obscure the other policies.                                           |
| Contours | Curved and concave outlines, plus a selection overlay | Gradient-painted circles, ellipses, rounded rectangles and a simple closed concave path use each width policy. Blue dashed selection bounds and square handles remain native screen-space geometry.                                      |
| Opacity  | Three columns, two rows                               | Simple miter/bevel joins and a reflected closed contour retain uniform interior opacity at alpha 0.45. Separate crossing strokes intentionally accumulate; a self-crossing fallback and zero/short round caps expose distinct semantics. |
| Grid     | One adaptive grid                                     | A bounded 1/2/5 world-spacing recipe with screen-width lines, five minor intervals and distinct world axes.                                                                                                                              |

Width examples alter authored endpoint distance inversely with zoom to keep the projected line length visible. The width still responds to the actual native transform. They do not prove large-world-coordinate precision or arbitrary path topology.

## Units and coverage

An explicit RenderTexture has no independent logical pixel-ratio metadata: one `screen` stroke unit is one target texel. Doubling the target dimensions while retaining the same view doubles the projected path length but leaves the screen stroke width constant in texels, so its displayed width halves at a fixed CSS preview size. This target-density experiment is distinct from root canvas DPR. The browser suite tests root DPR 1 and 2 separately, where six logical screen units occupy six or twelve device pixels.

Straight lines use analytic edge coverage. General joins, dashed paths and aligned closed outlines use native geometry and the effective native sample count. A one-sample capture intentionally exposes their unsmoothed triangle edges; this fixture does not describe every stroke as analytic. Noncenter alignment is demonstrated only on simple closed rectangles with noncolliding offsets.

## Deterministic motion

`--motion` writes one four-second WebM for each of the dash, width, grid and opacity scenarios. Each clip contains 48 independently rendered frames at 12 fps. Dash phase follows an authored frame index; width and grid zoom sweep logarithmically from 0.001 to 1,000, while opacity exercises a moderate zoom sweep. The manifest retains both the sequence index and authored frame. Playback timing is authored; the clips do not measure application frame pacing or GPU throughput.

## Provenance and failures

`capture.json` includes the source commit, source-tree digest, harness digest, browser version and executable, launch arguments, target size, native draw/upload counters, supported/effective sample counts and all capture settings. Source and harness digests are checked before and after the run; a changed input invalidates the captures and fails the command. Each record says whether the source exposes `strokeOptions`; an older baseline can draw the same calls while ignoring the new options, and is labeled accordingly. WebGPU validation errors, WebGL errors, failed requests, browser crashes and console errors fail the capture command.

The independent browser tests use resolved alpha area and interior/exterior pixel probes to check widths, caps, corner regions, dash phase, alignment and style snapshots. Diagonal subpixel strokes are checked across quarter-pixel phases against exact length times width. Round endpoints, short capsules and coincident endpoints are compared with an independently integrated geometric reference and RGBA8 quantization bounds. Separate probes check authored gradient mapping and screen-width preservation through masks and cached captures, including restoration of explicit-target texel units afterward.

These images supplement those assertions; neither substitutes for native Playground interaction or human visual review. Device-loss skips are reported separately from passes. Keep output untracked under `.workspace/visual-review/current/`.

## Matched performance measurements

Run the same candidate-owned harness against each source checkout, serially on an otherwise idle host:

```bash
node --import tsx test/perf/graphics-strokes/benchmark.ts \
  --root /absolute/path/to/source-checkout \
  --backend webgl2 \
  --chromium /absolute/path/to/chromium \
  --modes local,screen \
  --frames 60 \
  --out /absolute/path/to/stroke-benchmark
```

Repeat for WebGPU. Use `--modes local` for a parent without `strokeOptions`; its ignored style options remain explicitly labeled unsupported controls. The original defaults are retained: 400-line static and zooming grids, 1,000 debug lines, and 120 moving polylines, dashed curves, complex outlines, incrementally modified paths, or mixed fill/stroke drawings. The single-sample target is 512 x 512. Each workload/mode/population/repeat starts a fresh browser, then runs separate timing, allocation-sampling and instrumented-counter passes. The default is 24 warmup frames before 60 measured frames, with one repeat.

For projection-sensitive qualification, select explicit populations and longer windows:

```bash
node --import tsx test/perf/graphics-strokes/benchmark.ts \
  --root /absolute/path/to/source-checkout \
  --backend webgl2 \
  --chromium /absolute/path/to/chromium \
  --workloads static-lines,zoom-lines,affine-lines,zoom-grid,moving-polylines,affine-polylines,closed-polylines,curved-outlines,circles,complex-outlines,transparent-polylines,transparent-overlap,incremental-paths,mixed-fill-stroke \
  --modes local,screen --counts 100,1000,4000 \
  --warmup 40 --frames 120 --repeats 1 \
  --gpu --heap --profile --raf \
  --out /absolute/path/to/stroke-benchmark
```

Use the same frozen candidate harness for both source roots. Run three matched pairs serially, alternating which source runs first, and use distinct output directories. `--repeats` repeats a single source arm; it does not automatically interleave another checkout. Keep optional measurement flags identical within each pair. `--headed` uses a visible browser, including under Xvfb where required by the adapter; headless/headed state is recorded and must match between arms. A short `--warmup 1 --frames 3 --counts 100` run establishes harness transport, not performance qualification.

Explicit populations place drawings inside a bounded grid without changing their stroke width or individual shape size. Dense populations can overlap. Explicit line-grid populations split between vertical and horizontal centerlines; `--counts default` preserves the original layouts exactly. Population overrides therefore define new matched workloads, not a rescaling of historical timing records.

| Additional workload     | Per-frame operation                                     | Purpose                                                                  |
| ----------------------- | ------------------------------------------------------- | ------------------------------------------------------------------------ |
| `static-lines`          | No camera or node change                                | Small/static-path overhead control                                       |
| `zoom-lines`            | Continuous camera zoom                                  | Straight-stroke projection invalidation                                  |
| `affine-lines`          | Rotation, nonuniform scaling and alternating reflection | Full-affine straight expansion                                           |
| `affine-polylines`      | The same affine changes on connected polylines          | Join topology and projected fallback cost                                |
| `closed-polylines`      | Zooming closed rectangle outlines                       | Closed seam and miter topology                                           |
| `transparent-polylines` | Zooming simple alpha-0.5 connected paths                | Transparent joined-path submission cost                                  |
| `curved-outlines`       | Zooming undashed cubic paths                            | Flattening and curve fallback cost                                       |
| `circles`               | Zooming circle outlines                                 | Curvature-dependent representation cost                                  |
| `transparent-overlap`   | Zooming alpha-0.5 self-crossing paths                   | Transparent fallback/submission cost; correctness belongs to pixel tests |

CPU submission wall time includes authored changes and native submission but excludes the completion wait. Completion wall time includes that CPU work and `queue.onSubmittedWorkDone()` for WebGPU or a blocking one-pixel typed-array `readPixels()` for WebGL2. Chromium's [WebGL `finish()` implementation](https://chromium.googlesource.com/chromium/src/+/9e818a5aefb3c9cffe78cd1877c32d2ac89584cf/third_party/blink/renderer/modules/webgl/webgl_rendering_context_base.cc) calls `Flush()`. A typed-array readback supplies the required completion barrier, with its own transfer/IPC cost, as described in the [WebGL 2 specification](https://registry.khronos.org/webgl/specs/latest/2.0/#3.7.9). These are wall times, not GPU clock measurements or presentation frame intervals. Every measured frame waits for completion before the next submission. Raw ordered samples accompany nearest-rank p50/p95/p99 summaries. WebGL errors and scoped WebGPU validation errors fail a run.

`constructionMs` measures authored scene creation. `firstFrameCpuMs` records the first native render's CPU submission, including any lazy geometry/material preparation and initial backend work, while excluding the completion wait. It refers to the first warmup frame, or the first measured frame when warmup is zero. `warmupCpuTotalMs` sums CPU submission across all warmup frames and is zero without warmup. These startup observations are separate from warmed percentiles: moving preparation from authoring to first rendering must not be reported as eliminated total setup cost. Shader/pipeline setup, geometry preparation and other first-frame work are not individually isolated by these wall times.

Allocation measurements use a separate Chrome sampling pass with a 16 KiB interval and include collected objects. The reported byte estimates cover the whole run, including setup, warmup and teardown; they are neither an exact allocation census nor per-frame allocation counts. Source-URL attribution separates engine-associated samples from the whole page. `--heap` adds forced-GC CDP heap readings before construction, after warmup, after measurement and after teardown in that allocation pass, and retains the complete sampled `.heapprofile`. The signed warmed-window heap delta includes JIT, browser-page and harness effects. Typed-array backing stores are not fully represented in sampled allocation; CDP backing-store fields remain separate where available.

Instrumented counters separately record native draw calls, passes and batches, requested API buffer bytes, pack-cache hits/creations/declines, geometry variant builds, returned variant array bytes and geometry invalidations. Available analytic/GPU update hooks also count actual `Geometry.version` changes. Projected updates classify unchanged selections, existing cached selections and constructed variants; these count update calls, not distinct paths. Missing hooks produce null metrics and an explicit availability list. Flatten hooks observe the initially retained source callbacks; dynamic replacement sources may not expose the same callback, so this is not a census of all curve work.

The top-level `submissionWorkMs` phases partition the observed render call into authored/view changes, target setup, traversal/submission and final flush. Geometry and reauthoring timers are nested diagnostics inside those phases. Projected-update timing includes flattening, tessellation, cache lookup and variant creation. In particular, `_createVariant` wraps already constructed arrays into rendering geometry; its duration is not the complete tessellation cost. Never add nested timers or attribute the entire CPU frame to tessellation. `--profile` records a separate complete-run Chrome `.cpuprofile` at a 1 ms sampling interval to locate actual CPU stacks, including construction and warmup. Its sampled timings do not replace the primary uninstrumented distribution.

`--gpu` adds a separate pass using the existing native optional GPU timer. `latestResolvedGpuMs` preserves nullable, potentially delayed/repeated readings rather than pretending each belongs to its current CPU frame. WebGPU timestamps cover render-pass intervals, excluding uploads; WebGL availability depends on the native elapsed-query support. Software-adapter timestamps remain software measurements. No CPU wall time substitutes for an unavailable GPU timer.

`--raf` adds a separate paced pass with one completed native render per `requestAnimationFrame` callback. Its ordered callback-interval samples and p50/p95/p99 describe browser scheduling around this offscreen workload, including missed callback opportunities while rendering. They are distinct from the unpaced submission/completion distributions and from actual display presentation times. Keep browser visibility and headless/headed state identical within each pair; software rendering and remote scheduling also affect these intervals.

Native WebGPU upload telemetry is partial; API traffic counters are reported alongside it. They measure requested buffer calls/source bytes and capacity, not driver transfers. A zero projection-dependent geometry-update count does not imply zero upload bytes: changing transforms and existing submission metadata still upload. Compare the same baseline and candidate observation definitions rather than treating missing historical fields as zero.

Source and harness digests are checked before and after each run. The records identify the actual browser executable, launch arguments and renderer/adapter. Software-renderer results must be labeled as such. A source-module Vite run with production defines is not a minified distribution benchmark, and a parent that lacks a requested style is not an equivalent-output performance baseline for that style. Keep timings, allocation estimates and counter observations distinct when drawing conclusions.
