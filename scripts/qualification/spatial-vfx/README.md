# Native spatial VFX qualification

This harness executes the public native `ParticleSystem3D`, shape, collision,
morph, trail and `SpatialView` implementations. It does not substitute a compute
microbenchmark for a complete rendered workload. Each cell includes the spatial
render textures, native 2D composition and application output transform.

## Repeatable software diagnostic

From the repository root, with dependencies and tooling installed:

```sh
node --import tsx scripts/qualification/spatial-vfx/run.ts \
  --software --source --allow-dirty --executable-path /tmp/chromium \
  --backends webgl2,webgpu --executions auto \
  --scenarios dense,sparse,collisions,soft,morph,trails \
  --counts 1024 --resolutions 720p --warmup 4 --frames 8 --repeats 2
```

The executable path is a host-specific example. Set it to the actual installed
Chromium executable. If this host requires the explicit software Vulkan canvas
recipe for WebGPU, append `--software-vulkan`; the chosen launch flags are saved.
Neither recipe qualifies physical GPU throughput. Software runs default to
headless mode and cannot set `physicalGpuQualified` to true.

The full capacity set is 1,024, 16,384, 65,536, 262,144 and 1,048,576 particles.
Supported outputs are 1280x720, 1920x1080 and 2560x1440, with device pixel ratio
one and no MSAA. Counts mean total population capacity, including all independent
populations in that scenario. Sparse and sub-emission workloads intentionally do
not start with that many live particles. Inspect the recorded final diagnostics.

## Physical NVIDIA RTX 5070 Ti campaign

Use an isolated checkout of the exact candidate commit on the physical machine.
Run the normal build and qualification gates required by the repository before
collecting results. The harness requires a clean checkout and checks the fresh
distribution stamp; source and dirty overrides are restricted to software mode.

1. Record the OS, NVIDIA driver version, browser executable/version, power mode,
   monitor configuration and any background GPU workload alongside the evidence.
   Leave the browser's GPU process, watchdog and security checks enabled.
2. Build the exact candidate using `pnpm build`. Record `git rev-parse HEAD`.
3. Close unrelated GPU workloads. Use a headed browser on the selected GPU.
   Do not pass software, source or dirty flags.
4. Run the population matrix first, then the more expensive effect workloads.
   Do not discard slow repeats or failed cells. A fresh output directory is
   required for every attempt.

```sh
# CPU/GPU crossover on the same native WebGPU renderer and identical workloads.
node --import tsx scripts/qualification/spatial-vfx/run.ts \
  --backends webgpu --executions cpu,gpu \
  --scenarios dense,sparse,churn,camera,invisible,multi-view \
  --counts 1024,16384,65536,262144,1048576 \
  --resolutions 720p,1080p,1440p --repeats 5 --warmup 120 --frames 360 \
  --expect-adapter "RTX 5070 Ti"

# Shared versus independent populations, with equal total capacity/emitter counts.
node --import tsx scripts/qualification/spatial-vfx/run.ts \
  --backends webgpu --executions gpu --scenarios shared,independent,moving,world \
  --emitters 1024 --counts 16384,65536,262144 \
  --resolutions 1080p --repeats 5 --warmup 120 --frames 360 \
  --expect-adapter "RTX 5070 Ti"

# Render-heavy and geometry workloads have different coverage and triangle counts.
node --import tsx scripts/qualification/spatial-vfx/run.ts \
  --backends webgl2,webgpu --executions auto \
  --scenarios morph,surface,collisions,sub-emission,soft,mesh,trails,distortion,atmosphere,hybrid \
  --counts 1024,16384,65536 --resolutions 720p,1080p,1440p \
  --repeats 5 --warmup 120 --frames 360 --expect-adapter "RTX 5070 Ti"
```

Use `--executable-path` if the qualified Chromium is not Playwright's selected
channel. `--headless` is available, but headed and headless campaigns are distinct
conditions and must not be mixed. The active ExoJS backend's adapter label must
explicitly match `RTX 5070 Ti`. Masked or software identities fail physical
qualification; the runner never substitutes the operating system's adapter list.

The baseline before spatial VFX cannot run these new APIs. For existing native
2D regression measurements, use the existing `vfx-performance.ts` and
`spatial/run.ts --baseline <independent-baseline-checkout>` procedures, with
matched source/distribution modes, resolutions and workload settings. Do not
label an unrelated 2D scene as a matched spatial-particle baseline. Bundle
qualification remains separate from frame timing and must use fresh matched
builds without changing existing budgets.

## Workload definitions

All scenes contain an opaque floor and a vertical box. The camera starts at
`(0, 3, 14)` looking at the origin. Default particles are untextured procedural
discs rendered by two-triangle billboards with 0.03 world-unit width, alpha 0.65,
additive blending, scalar Z rotation and 0.5 emission. Initial points use a
deterministically seeded radius-3.5 sphere volume. The complete workload options,
actual population count, execution modes, view count and diagnostics are recorded.

| Scenario       | Controlled distinction                                                                                                                                                  |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `dense`        | Full live population; fixed 1/60 s updates, small isotropic velocity and damping.                                                                                       |
| `sparse`       | Same allocated capacity; one particle per 64 slots initially live.                                                                                                      |
| `churn`        | Quarter-capacity emissions every step; four-step lifetime exercises expiration and slot reuse.                                                                          |
| `shared`       | One population, multiple initial emitter commands around a ring.                                                                                                        |
| `independent`  | Same total capacity, emitter count, positions and seeds; one population per emitter. Explicit GPU mode isolates population overhead from the automatic CPU threshold.   |
| `moving`       | Shared emitter ring; moving parent, local simulation, quarter-capacity emissions and four-step lifetime.                                                                |
| `world`        | Same moving parent and emissions; world simulation preserves earlier emission locations.                                                                                |
| `camera`       | Full static population; orbiting camera with no simulation updates after initialization.                                                                                |
| `invisible`    | Full population with conservative explicit bounds outside the view; simulation continues.                                                                               |
| `multi-view`   | Two cameras share the population; one simulation update and two half-width views.                                                                                       |
| `morph`        | Prepared area-sampled torus to sphere correspondence; reversible smooth progress and bounded dispersion. Preparation time is separate.                                  |
| `surface`      | Static indexed-torus surface sampling prepared once; positions then participate in the ordinary simulation.                                                             |
| `collisions`   | Plane, sphere, box and capsule with gravity. Capsules use endpoint penetration, not swept contact.                                                                      |
| `sub-emission` | Quarter-capacity parents, bounded collision children, depth one, at most 4,096 stored events. All dropped-event/allocation counters are retained.                       |
| `soft`         | Weighted transparency, 0.7-unit billboards, alpha 0.09 and 0.7-unit soft intersection fade. This has much greater coverage than `dense`.                                |
| `mesh`         | Twelve-triangle box instances with the same particle population and scalar Z orientation.                                                                               |
| `trails`       | Dense particle population plus up to 64 independently animated native swept trails, each with 64 history samples. Trails are CPU geometry.                              |
| `distortion`   | Dense particles plus up to 64 overlapping heat/shockwave sources, radius 1.2, strength 8 output pixels and opacity 0.4; all borrow shared native scene color and depth. |
| `atmosphere`   | Soft weighted particle layers, directional/ambient particle lighting and one bounded native point-light proxy illuminating scene geometry. No 3D fluid simulation.      |
| `hybrid`       | Dense spatial particles plus 128 ordinary native 2D graphic rectangles.                                                                                                 |

Each simulation update advances exactly 1/60 s per native RAF. This keeps matched
workloads reproducible even when a software adapter runs slowly; it does not
claim real-time simulation at the observed wall-clock rate. The frame sample
records both simulated time and native RAF interval. A million small additive
particles are not comparable to a million large weighted smoke quads or mesh
particles. Set `--particle-size` explicitly when evaluating coverage; the soft
and atmospheric scenarios retain their documented 0.7-unit size.

## Evidence and timing interpretation

Each output directory contains:

- `report.json`: raw samples for every repeat, startup samples, exact Git and
  source identities, served bundle/input hashes, active adapter information,
  browser flags/version, population diagnostics, errors and failure categories.
- `benchmark.js`, source map and `metafile.json`: the exact compiled/served
  executable and its dependency record, including dirty/untracked source inputs.
- A native canvas PNG per successful cell. `--record` additionally saves a WebM
  for each browser context. Recording may affect timing; compare separately
  recorded and unrecorded runs rather than mixing them.
- `summary.md`: per-cell summaries pointing back to raw evidence. Unfavorable
  measurements remain present; missing GPU timing remains null.

The CPU duration of `population.update` means CPU simulation for CPU populations
and CPU compute submission for device populations. It is not GPU simulation
execution time. Authoring, draw submission and complete native frame durations
are separate samples. The native WebGPU timer sums particle compute and coordinated render passes.
Queue uploads remain excluded, and separate compute-only timing is unavailable. Its
asynchronously resolved values may repeat and are not aligned to a particular
CPU frame. The WebGL2 timer covers the native GL command stream. Do not use these
different timing boundaries for a bare backend speedup claim.

The one queue/fence completion probe follows the measured frames. Its wall time
includes browser scheduling and outstanding work; it is not a substitute GPU
timer. Diagnostic readback happens only after that boundary and has its own wall
duration. No particle-state readback is performed in measured frames. Engine
timers may perform their own optional timestamp readback. Reported memory is
engine-accounted buffers/textures and the optional JS heap observation, not
queried physical VRAM. Display presentation latency is unavailable.

Timeouts, browser crashes and connection failures retain their partial evidence
and are classified separately from numerical/validation failures. They still
make the attempt fail. The harness does not convert either category into a
passing or skipped cell. A successful screenshot records executed native output;
it does not replace the required human visual acceptance of the Playground scenes.

## Authored Playground screenshots and motion

The separate capture runner executes the actual three authored examples, including
their native controls, without substituting a reduced workload or prerecorded image.
It captures two PNG states and one VP8 WebM per scenario/backend. Chromium's native
screencast supplies compositor PNGs and timestamps; FFmpeg encodes their original
time spacing into the video without interpolation or playback speed changes. The
raw frames and timestamps remain available. Capture starts with the first native
frame, lasts eight seconds by default and keeps at most 24 native samples per second.
FFprobe independently verifies the decoded frame count, dimensions and duration.
Both `ffmpeg` and `ffprobe` must be available on `PATH`.

The runner requests the native reverse/nova/stoke key and right-pointer orbit
around the recording midpoint. Input delivery may be delayed on a busy software
adapter; the interactive still records the resulting state. Native motion can
therefore be visibly slow on a software adapter; recordings do not establish
physical GPU frame rates.

```sh
node --import tsx scripts/qualification/spatial-vfx/capture.ts \
  --software --software-vulkan --source --executable-path /tmp/chromium \
  --backends webgl2,webgpu --seconds 8
```

Each scenario runs in a fresh browser. Run browser qualification and captures
serially on constrained software-adapter hosts. Parallel GPU processes can exhaust
host resources and invalidate timing or crash the browser before scene execution.
The runner retains those failures; reruns use new output directories.

Captures use the authored 1280x720 canvas, not a screenshot of a different renderer.
The report includes exact source and served bundle/input hashes, adapter identity,
browser flags, renderer status, frame observations, errors and media hashes. Native
simulation still uses the examples' ordinary time clamp, so software recordings are
wall-clock motion evidence without an exact-frame or physical-throughput claim.
Human visual acceptance remains pending even when capture completes successfully.
