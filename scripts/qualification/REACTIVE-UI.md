# Reactive UI qualification

`reactive-ui-bench.ts` compares independently built production distributions.
Build the base and candidate with the same package toolchain first. Older
checkouts supply `dist/exo.esm.js` directly. For a checkout with the UI entry,
esbuild bundles the public root, rendering, UI, platform and JSX modules from
that checkout's distribution. Workspace TypeScript paths are disabled.

The runner captures the exact executed bytes beside the report. Each input
records its checkout, method, module paths, captured file, SHA-256 and size.
Rebundled inputs also record the esbuild version, entry source and settings.
These measurements complement the rendering, visual, size and CI gates.

Run the script with the repository's supported Node version, using Node's native
TypeScript support. Do not wrap it in a transpiler: the browser fixture is
serialized from the function's source, and injected transpiler helpers would
not be present in the browser page.

## Browser and backend qualification

```sh
node scripts/qualification/reactive-ui-bench.ts \
  --base ../reactive-base --candidate . \
  --out .workspace/reactive-ui/browser.json \
  --backend both --objects 512 --samples 7 --steps 5 --warmup 10
```

Playwright must have a usable Chromium installation. `--executable <path>` can
select an already installed executable. The runner does not install a browser.
It serves the captured bundles over loopback on port `39379`; `--port` changes
that port. Browser launch and individual cell failures are recorded in the JSON
and produce a nonzero exit status.

Each cell gets a fresh page. The default matrix runs WebGL2 and WebGPU separately,
rejects an unintended backend fallback, and records the actual browser and
reported graphics adapter. Each backend gets a separate Chromium process using
the repository's `browserProfile` configuration, shared with the browser test
lanes and capability preflights. The report records its actual profile and launch
options. WebGL2 uses ANGLE SwiftShader; WebGPU uses the supported unsafe-WebGPU
and GPU-blocklist flags without merging the WebGL2 flags. Set
`EXOJS_WEBGPU_CI_HEADED=1` and run under Xvfb on the Linux CI host, as in the
existing WebGPU lane. `EXOJS_BROWSER_HEADED=1` selects a headed WebGL2 process.
These flags do not prove that a particular backend is available; the recorded
adapter and backend identify what actually ran. Software-backend timings must
not be presented as hardware-GPU results.

The application uses a controlled frame clock advancing by `1000 / 60` ms.
Warmup steps precede seven samples by default. Each sample covers five writes and
render-demand steps; GPU completion and a browser animation-frame yield occur
outside its CPU interval. The report retains individual samples and reports
median, p10, and p90 per-step CPU wall-clock times. This includes instrumentation,
source writes, native preparation, and command submission. The report separates
construction (including backend startup in Chromium), the first warmup step,
and the remaining warmup steps. It also records GPU drain waits outside the CPU
interval and before the animation-frame yield. Drain waits measure time until
submitted work completes from that point. They do not measure GPU execution
time or the application's achievable frame rate.

### CPU profiling

Pass `--profile-dir <directory>` in a separate Chromium diagnostic run. It records
one Chrome CPU profile per cell, sampled every 200 microseconds from the first
measured update to the last GPU drain. Construction and warmup stay outside the
profile. The capture includes renderer work and idle samples between updates.
Use unprofiled runs for wall-clock comparisons.

```sh
node scripts/qualification/reactive-ui-bench.ts \
  --base ../reactive-base --candidate . --backend webgl2 \
  --objects 512 --mode imperative,observable \
  --scenario fanout,fanout-independent,fanout-transform \
  --profile-dir .workspace/reactive-ui/profiles \
  --out .workspace/reactive-ui/profile.json
```

`fanout` writes one shared value in reactive modes. `fanout-independent` writes
one separate source per widget. `fanout-transform` uses the same scene and shared
source to update rotation without invalidating widget paint.

### Physical NVIDIA qualification

On Windows, pass the NVIDIA PCI device ID to select the hardware launch path
and require that both Chromium backends report that device. For the RTX 5070 Ti
the ID is `0x2c05`. Use the first four hexadecimal digits of
`nvidia-smi --query-gpu=pci.device_id --format=csv,noheader` for another NVIDIA
device. Add a separate output path for each repetition and run them sequentially:

```sh
node scripts/qualification/reactive-ui-bench.ts \
  --base ../reactive-base --candidate . --backend both --nvidia-device 0x2c05 \
  --objects 512 --samples 9 --steps 5 --warmup 20 \
  --out .workspace/reactive-ui/hardware-run-1.json
```

The hardware path shares the release benchmark's host lock and requires 15
continuous seconds at or below 15% CPU and 10% GPU before collecting timings.
It reports a failed acquisition if conditions do not settle within 60 seconds.
Keep other sustained CPU and GPU jobs stopped throughout the run. The idle guard
does not identify load from individual processes once the workload starts.
Run the full matrix more than once and record host load, thermal and power
conditions along with the JSON output. `--counts-only` skips the idle wait
and timing fields while retaining the adapter check and lock. Use it when
recording video with `--evidence-dir` on hardware.

### Remote qualification

`.github/workflows/reactive-ui-qualification.yml` runs this additional comparison
on relevant pull requests against `next`, or by manual dispatch with a baseline
branch, tag, or commit (default `next`). It checks out the exact candidate, resolves
the baseline once, and builds it in a detached `.worktrees/reactive-base` with its
own frozen install. Both builds use the same pinned Node/pnpm and installed
TypeScript version; their revision metadata identifies their respective commits.

One runner executes both backends sequentially, first the 512-object counters
matrix (one sample, eight steps, four warmups), then the 512-object CPU matrix
(seven samples, five steps, ten warmups). The existing qualification supervisor
provides bounded commands and the existing Chromium/Xvfb setup provides the
browser. No timing threshold or existing CI budget is changed.

The `reactive-ui-qualification-<candidate SHA>` artifact contains raw reports,
captured release bundles with SHA-256 names, baseline/candidate revisions and
lockfile hashes, toolchain versions, and supervisor records. A successful upload
alone is not a successful measurement: inspect each report's `failures`, actual
backend/adapter, counters, samples, and provenance. The main CI lanes and human
visual review remain separate requirements.

## Deterministic counters without a browser

```sh
node scripts/qualification/reactive-ui-bench.ts \
  --runtime node --counts-only \
  --base ../reactive-base --candidate . \
  --out .workspace/reactive-ui/native-demand-counts.json \
  --objects 512 --samples 1 --steps 8 --warmup 4
```

This mode uses the same captured production bundles in Node. It requests root
bounds and visible widget paint-resource getters. It checks unchanged-work,
keyed identity/order, Stack row order, and destruction of every fixture widget.
`--counts-only` omits timing and heap observations; it is suitable for smoke runs
while other checks are executing.

Without `--counts-only`, Node mode also records CPU wall-clock and heap samples.
These are **synthetic native-demand CPU measurements**. Node mode has no DOM,
browser rendering, text rasterization, GPU, retained-plan processing, render
textures, or visual output. Its repeated-demand scenario does not qualify
multiple views or render passes. It cannot satisfy backend parity, visual
approval, or browser performance requirements. A failed browser installation is
not a reason to reinterpret Node results as browser evidence.

## Workloads and comparison modes

| Scenario              | Work per step                                                                                                                                                           |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `unchanged`           | Demand a large unchanged collection of ProgressBars.                                                                                                                    |
| `single-change-large` | Change one bar in that collection.                                                                                                                                      |
| `fanout`              | Change one source shared by every bar; the computed mode shares one memo.                                                                                               |
| `many-writes`         | Write one bar's value 100 times before demand.                                                                                                                          |
| `deep-layout`         | Change a leaf beneath 16 alternating row/column Stacks. Browser mode changes Label text; Node mode changes an explicit ProgressBar width.                               |
| `toggle-states`       | Alternate all Toggles between checked and unchecked, with the default skin and no labels.                                                                               |
| `list-reorder`        | Reverse up to 128 stable keyed rows, retaining each row's identity.                                                                                                     |
| `hidden-reveal`       | Change a hidden subtree and reveal it every fourth step.                                                                                                                |
| `multiple-passes`     | Browser: render, change a source, render with a second view, render to a RenderTexture, and render again. Node: make corresponding repeated geometry/resource requests. |

Each scenario compares the base and candidate's imperative setters and explicit
Observable `.map()` bindings. Direct readers and `computed()`-backed readers run
on bundles with native JSX. With an earlier baseline this gives 54 default Node
cells and 108 cells across both browser backends. With native JSX in both builds
the default gives 72 Node cells and 144 browser cells. Select subsets with
comma-separated `--scenario` and `--mode` values.

Imperative and explicit Observable list cells use a local keyed map, move
existing children with `addChildAt`, and explicitly invoke `Stack.layout()`.
Reader and computed list cells use `ForEach`. Both paths
must produce the same key order and row positions. The fixture owns all nodes
it constructs, including factory results created outside JSX ownership capture,
and explicitly destroys any of those rows left after range disposal.

Counters distinguish reader and computed callback execution, target setters,
fixture layout/paint hooks, `Graphics.clear`, fixture widget creation/destruction,
row factories, retained capture/reconciliation calls, and native collection.
`resourceIdentities` counts distinct native paint-resource nodes observed through
the fixture's bar/toggle getters. It is an identity-based lower bound on resource
creation, not a complete allocation profile. Timing intervals include this
sampling overhead in both variants.

Do not equate paint-hook calls with all graphics work: baseline value setters can
update graphics directly without calling `_repaint()`. `Graphics.clear` and
resource identities provide additional comparable evidence. The browser also
records renderer counters and upload bytes; Node records no GPU or retained
activity. Heap observations are `usedJSHeapSize` in Chromium or `heapUsed` in Node,
without forced collection. They are neither exact allocated bytes nor peak
memory measurements.

The runner asserts no new reader/computed/layout/paint/resource work on unchanged
steps, no recreated keyed rows on reorder, correct final row order/positions,
and complete fixture destruction. Other counters remain observations: layout
can legitimately require several passes, and its count alone does not establish
whether those passes were necessary.

## Optional PNG and WebM evidence

```sh
node scripts/qualification/reactive-ui-bench.ts \
  --base ../reactive-base --candidate . \
  --out .workspace/reactive-ui/browser-visual.json \
  --backend both --scenario toggle-states,list-reorder,hidden-reveal \
  --mode observable,reader --objects 32 \
  --evidence-dir .workspace/reactive-ui/visual
```

`--evidence-dir` requires browser mode. It records a WebM per cell and a final PNG.
After the measured samples, a separate 120-frame animation phase advances one
simulation step per browser animation frame; these steps are outside the
reported measured work and CPU samples. Hidden UI is explicitly revealed for
the final PNG. Therefore the PNG depicts the capture phase's final state, not
necessarily the `final` state recorded at the end of the measured phase.

Review the artifacts for correctness and record browser, backend, input bundles,
and reviewer. Generating these files is not independent human visual approval.
If the browser cannot execute, these commands remain a reproduction plan and no
PNG/WebM success may be reported.
