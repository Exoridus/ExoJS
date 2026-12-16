# @codexo/exojs-bench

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
