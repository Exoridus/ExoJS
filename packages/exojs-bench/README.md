# Benchmark workspace

This private workspace runs from the repository root. Start with `pnpm bench --help`. Read the [methodology](docs/harness.md) before acquiring data or [read an existing report](docs/unified-reports.md) without running a benchmark. The [release procedure](docs/release-benchmark.md) covers release evidence.

One acquisition command produces evidence for ExoJS analysis, cross-engine and backend comparisons, scaling, regressions and release qualification:

```sh
pnpm build
pnpm bench
```

The default measures **225 cells**: 190 rendering cells and 35 physics cells, covering every implemented scenario at its primary load. It uses the normal adapter configurations, one independent repetition, 300 timed rendering frames after 90 warmup frames, and the established physics step budgets. The 74,100 rendering frames correspond to about 20.6 minutes at a stable 60 Hz before initialization, physics, slow frames and teardown. This is a sampling-budget projection, not a measured runtime guarantee. Each domain has a 45-minute process deadline. `--runs=3` obtains independent repetitions; a single regular pass is not enough for release qualification or a stable cross-run ranking.

Production ESM is the default. No command silently builds or substitutes source modules. Run `pnpm build` once when the executable is missing or stale. On supported NVIDIA hosts the regular production command automatically records idle and load evidence; elsewhere it produces explicitly diagnostic data. `--monitor` requires monitoring rather than accepting its absence. Host telemetry does not establish that every external competing workload was absent.

## Select work, not benchmark modes

```sh
pnpm bench --help
pnpm bench --list
pnpm bench --dry-run
pnpm bench --engine=exojs --backend=webgpu
pnpm bench --domain=physics --scenario=raycast --load=low
pnpm bench --scenario=particles --load=all --runs=3
pnpm bench --scenario=dirty-10 --instrumentation=timing,gpu,deep
pnpm bench --scenario=lifecycle-churn --engine=exojs --cycles=20
pnpm bench --smoke
pnpm bench --domain=rendering --engine=exojs --backend=webgl2 --scenario=dirty-10 --cpu-profile
```

Selectors combine orthogonally. `--load` accepts `low`, `primary`, `high`, `all`, or explicit comma-separated values. Physics accepts only its existing seeded load ladder. `--config=all` includes retained/culling investigation variants; the regular configurations are `current`, `default`, `webgl2` and `native`. Unsupported adapters appear in the plan with a reason and never as zero-cost results. `--browser=webkit` preserves existing WebKit diagnostics where the host supports it. `--runtime=source` is available for development diagnostics and has a distinct executable identity. `--capture` retains separate visual diagnostic evidence and cannot qualify release timing.

## Native 3D comparison

Use `pnpm bench --domain=spatial --dry-run` to list the bounded competitive matrix. Production acquisition takes a frozen ExoJS checkout and compares its native instancing and ordinary scene workloads with pinned Three.js, Babylon.js and PlayCanvas. See the [native 3D method](docs/spatial-comparison.md) for reproduction, physical admission, metrics and evidence.

## Rigid-body 3D CPU diagnostics

After `pnpm build` and `pnpm exec playwright install chromium`, run the dedicated Chromium matrix through the same command and host lock.

```sh
pnpm bench --domain=physics3d --dry-run
pnpm bench --domain=physics3d --samples=240 --runs=3
pnpm bench --domain=physics3d --engine=exojs --profile
pnpm bench --domain=physics3d --engine=exojs --allocations --scenario=active1000,dense,sleep10000,awake200
pnpm bench --domain=physics3d --scenario=convex,compound --samples=240 --runs=3
pnpm bench --domain=physics3d --scenario=mesh,heightfield,sweeps,ccd,chain --samples=240 --runs=3
pnpm bench --domain=physics3d --runtime=source --scenario=stack,active1000
```

Each cell uses a fresh page with one minified browser ESM bundle. Engines rotate by repetition. The default uses built ExoJS, JavaScript Crashcat and single-thread embedded WASM Rapier 3D and Jolt. Use `--chromium=<executable>` for a specific local browser. Output under `.runs/physics3d-*/` includes the plan, source and executable identities, adapter fixture bytes (raw and gzip-9, including embedded WASM), cold module and world costs, heap snapshots, raw times and nearest-rank percentiles. Module loading includes local interception and compilation. CDP heap sizes do not cover all WASM or process memory. This diagnostic domain has no GPU work, release verdict, automatic ranking or report importer.

All arms advance 1/60 s per public step, use the engines' own default solvers, 1 kg dynamics, unit-height primitives except in `ccd`, friction 0.5, zero restitution, zero damping and discrete contacts except in `ccd`. Free flight uses 0.3 m/s, gravity off and sleep off. Contact cases use -9.81 m/s². Warmup is 60 steps, or 135 for natural sleep. Quality checks run outside timing except the ray and sweep distance reductions. A failed check rejects the cell and fails the command after saving results. Compare matching accepted cells only and inspect observed drift, penetration and settling alongside costs. The checks bound gross physical errors. They cannot establish identical trajectories, solver accuracy or contact topology.

Run `--allocations` separately from `--profile` to sample with phase clocks off. The probe steps the simulation directly except where query, churn, platform or synchronization work defines the workload. It records GC events and post-GC JS heap at module load, after warmup and after teardown. The world delta includes benchmark body handles. Use the ordinary timing run for latency comparisons.

| Scenario                               | Timed unit and controls                                                                                                                                                                                                                                                               |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `sparse100`, `active500`, `active1000` | One step of separated moving spheres. The first includes 500 static boxes. Peak position error under 2 cm.                                                                                                                                                                            |
| `stack`, `dense`, `mixed`              | Ten boxes, a 5 × 5 × 5 box pile, or the same layout with spheres, boxes and capsules. Floor penetration under 5 cm, stack drift under 20 cm, dense mean height within 20 cm of 2.5 m. After timing, box centers must move less than 10 cm over another second. Mixed bodies may roll. |
| `convex`, `compound`                   | 25 independent two-body towers dropped from 0.65 m and 1.75 m. Each body is a regular pentagonal prism or two boxes. Both shapes must pass the same center and ray checks described below.                                                                                            |
| `sleep10000`                           | One floor, 9,998 sleeping boxes, one awake. Each ordinary sample averages 16 steps to reduce clock quantization.                                                                                                                                                                      |
| `awake200`                             | One floor, 9,799 sleeping boxes and 200 awake boxes spread across the same grid.                                                                                                                                                                                                      |
| `queries`                              | 128 downward closest rays against 4,096 static boxes. Maximum distance error under 1 mm.                                                                                                                                                                                              |
| `mesh`, `heightfield`                  | 128 downward closest rays over a 64 × 64 m surface with 8,192 triangles or 65 × 65 height samples. Maximum distance error under 1 mm for meshes and 2 mm for heightfields.                                                                                                            |
| `sweeps`                               | 128 closest sphere casts against 4,096 static boxes. Face, edge and miss cases. Maximum distance error under 1 mm.                                                                                                                                                                    |
| `ccd`                                  | Reset 32 dynamic spheres and step once at 90 m/s toward a 2 cm static slab. Check all 28 impacts and four misses within 1 cm on each axis.                                                                                                                                            |
| `chain`                                | Eight swinging chains with eight awake spheres and one fixed pin apiece. Each local anchor pair must coincide within 5 mm.                                                                                                                                                            |
| `churn`                                | Replace ten of 100 spheres each step.                                                                                                                                                                                                                                                 |
| `platform`                             | One sinusoidal kinematic floor with 25 boxes. Relative displacement under 1 m.                                                                                                                                                                                                        |
| `sync`                                 | ExoJS only. Step 500 bodies and interpolate to 500 unparented Node3D instances, validating horizontal positions.                                                                                                                                                                      |

The tower cases use 50 awake dynamics with the same material and mass as the primitive cases. The prism has ten vertices, a 0.5 m circumradius and a height of 1 m. The compound uses two 0.35 × 1 × 1 m boxes of 0.5 kg each at local X offsets ±0.325 m. The gap between the feet is 0.30 m. ExoJS and Rapier use two attached colliders, Crashcat a compound shape and Jolt an immutable compound shape on a dynamic body. Hull input and vertex order match. Construction happens outside timing. Builders reuse geometry or descriptors when supported, so the setup metric includes each engine's own cooking and attachment costs.

For these towers `stackError` bounds every center coordinate against the expected settled pose within 5 cm. `geometryError` checks 75 downward rays against the ideal top and floor heights within 5 cm. Each column must support both outer hits and expose the floor through the gap or outside the prism footprint. These probes run only during inspection. They reject missing colliders, bounding-box substitutes and unsettled drops. Vertical penetration uses the downward support under the observed orientation. The same quality limits apply after the extra settling second, with maximum travel under 10 cm. The comparison is specific to the admitted geometry. During workload selection an octagonal prism with a 1 × 1 m footprint and 0.3 m corner cuts failed the same center test in Rapier 0.21. Its timings were discarded.

Surface probes visit all 4,096 cells in 32 samples. Each vertex samples 0.5 cos(0.43 x) + 0.3 sin(0.75 z) in metres. Every cell is planar up to float rounding, so either diagonal admits the same reference distance by linear interpolation along each axis. The heightfield arm excludes Crashcat, which exposes meshes only. Jolt uses 8-bit height samples per block. Its quantization produced 1.42 mm maximum error in the source probe, hence the separate 2 mm limit for all heightfields.

The sphere has radius 0.25 m and travels up to 20 m downward. It first contacts a box after 9.25 m over its center, 9.30 m at 0.15 m beyond an edge and misses midway between boxes. ExoJS reuses its first successful sweep result. Crashcat and Jolt reuse closest-hit collectors. All query cases publish static indexes before timing. The `rayError` field stores maximum absolute distance error in metres, including sphere sweeps. A missed hit or false positive fails the case.

The CCD sample includes teleporting each 0.1 m radius sphere to Y = 0.2 m, resetting its downward velocity and taking one step with gravity off. Free travel is 1.5 m per step, enough to skip the slab in one native substep. At X = 0, 2, …, 54 m, centers must stop at Y = 0.1 m. The remaining lanes clear the X = 55 m edge and verify the full speed. After timing the same coordinate checks run again after two extra steps without resets. `maxTravel` includes only the 28 stopped bodies. ExoJS uses static CCD and Rapier uses hard CCD. Crashcat and Jolt use linear casts with maximum penetration set to 5% of radius. Their default settings allowed 20 mm of penetration in the initial probe.

Each chain hangs vertically under gravity, with sphere centers spaced 1.4 m apart. The 64 ball joints connect local Y offsets of −0.7 m and +0.7 m. All links start with lateral speed proportional to their distance below the fixed anchor, reaching 1.40625 m/s at the eighth link. Every lower tip center must move over 0.5 m in positive X during warmup. Horizontal displacement must remain below 3 m at both inspections. `anchorError` reports the largest gap reconstructed from body poses and local offsets.

Use `--profile` separately. It adds phase timers on ExoJS, disables batching and runs additional post-timing passes for GC tracing and allocation sampling. Net JS heap growth can be negative after collection. Sampling includes collected objects at a 4 KiB interval, can affect optimization and includes harness overhead. Treat small or empty samples as inconclusive. Keep the system idle for local measurements and preserve each repetition separately.

## Continue and analyze existing evidence

The default output is `packages/exojs-bench/.runs/<timestamp>/`. An explicit `--out` is relative to the package working directory; use an absolute path when invoking from another directory. Existing output directories cannot be overwritten.

```sh
pnpm bench --resume=/absolute/path/benchmark.json
pnpm bench --report=/absolute/path/benchmark.json
pnpm bench --report=/absolute/path/new/benchmark.json --baseline=/absolute/path/old/benchmark.json
pnpm bench --qualify=/absolute/path/benchmark.json
pnpm bench --complete=/absolute/path/benchmark.json --dry-run
pnpm bench --complete=/absolute/path/benchmark.json
```

`--report` and `--qualify` never launch a browser or reacquire data. `--resume` refreshes the checkpoint under machine-wide ownership and selects only missing or invalid cells. Completed unfavorable budget exits remain evidence. `--complete` requires a monitored production hardware bundle and explicitly adds the missing release-policy cells, using the same planner and runner. Compatible regular cells retain their original acquisition identities; independent repetitions and different instrumentation remain separate.

The explicit `--cpu-profile` investigation uses the selected rendering cells in a separate V8 sampling pass after their ordinary frames. Raw CDP nodes/time deltas and attributed self time remain in the bundle and report; they never populate timing/GPU ratios or qualify a release.

Each bundle contains `benchmark.json`, immutable per-attempt `result.json` and supervisor `attempt.json` receipts, command logs, incremental raw cells, and monitored load logs where available. Hashes bind the summarized observations and their acceptance to the original files. Keep the whole directory when moving evidence. A partially interrupted domain may have raw checkpoints without a finalized provenance envelope; those observations are retained but must be reacquired before acceptance.

Reports include `report.html`, `summary.md`, `analysis.json`, `observations.csv` and optional `regression.json`. They preserve failed attempts and report unsupported metrics. Original historical profiles remain unchanged. Historical competitive session JSON can be regenerated with `pnpm bench --report=<competitive.json>`; the internal `runComparison.ts` reader remains for archived pooled reference inputs and never acquires data.

The preserved v0.21.0 campaign can be imported through the same `--qualify` and `--report` options with a versioned historical envelope. Its published npm runtime, recorded Phaser harness correction and original nine-segment protocol are validated independently. Accepted historical evidence does not require the new sampling policy or a new campaign. See [historical release evidence](docs/historical-release-evidence.md) for the exact archive inputs and one-off index preparation.

See [measurement methodology](docs/harness.md), [release evidence](docs/release-benchmark.md), [migration and deterministic evidence](docs/unified-migration.md), [report interpretation](docs/unified-reports.md), and the [adapter contract](src/rendering/adapters/README.md).
