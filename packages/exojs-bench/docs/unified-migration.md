# Unified benchmark migration

`pnpm bench` is the canonical acquisition command. One workload plan and one evidence bundle now support ExoJS analysis, engine and backend comparisons, scaling, regressions and release qualification. Reference and Competitive remain useful descriptions of historical evidence, but are no longer separate acquisition choices.

This document records the replacement workflows, removed components and limits of the migration. The [machine-readable plan comparison](unified-plan-comparison.json) pins its baseline revision and enumerates the changed workload identities. See the [methodology](harness.md), [report interpretation](unified-reports.md) and [release evidence policy](release-benchmark.md) for the corresponding contracts.

## Deterministic before/after evidence

The following counts describe planned acquisition cells. A cell includes one workload, engine/configuration, backend, load, measurement settings and independent repetition. They are not measurements of elapsed time or engine performance.

| Quantity                                                                |                         Previous campaigns |              Unified architecture |
| ----------------------------------------------------------------------- | -----------------------------------------: | --------------------------------: |
| Public campaign acquisition runners                                     |                                          3 |                                 1 |
| Reference rendering cells per repetition                                |                                        259 |       Included in the common plan |
| Competitive rendering cells per repetition                              |                                        154 |       Included in the common plan |
| Physics cells per repetition                                            |                                         35 |                                35 |
| Combined mandatory campaign cells per repetition                        |                                        448 |                               378 |
| Mandatory campaign cells across three independent repetitions           |                                      1,344 |                             1,134 |
| Campaign/domain stages per repetition, with one instrumentation setting |                                          3 |                  2 domain batches |
| Regular default cells, one repetition                                   | Historical commands had different defaults | 225: 190 rendering and 35 physics |

The previous total is `(259 + 154 + 35) * 3 = 1,344`. Its rendering campaigns overlap at 105 semantic workload cells per repetition. Their measurement settings differ: the number of **exact-equivalent historical duplicate cells is zero**. Existing measurements from those campaigns therefore cannot be collapsed or reused simply because their scenario names match.

The semantic union contains `448 - 105 = 343` cells per repetition. The unified mandatory plan adds 39 combinations of already implemented semantics and removes four invalid Pixi lighting placeholders, giving `343 + 39 - 4 = 378`. Across three repetitions, the prospective plan uses 210 fewer acquisition cells, a 15.625% reduction, while preserving valid existing semantic coverage and adding those 39 combinations. This is a deterministic comparison after choosing a common measurement protocol. It does not show a 15.625% runtime improvement or establish a reuse credit for incompatible historical measurements.

### Sampling cost and the normalized control

The common release protocol keeps Competitive's 300 timed frames and 90 warmup frames per cell. Earlier Reference cells used 30/60/90/120 timed frames and 10/25/40 warmup frames according to load. Increasing those windows gives the common analysis more observations at each Reference workload; it does not establish a particular confidence level or make existing short-window evidence invalid.

| Rendering frame budget over three repetitions, including warmup |  Frames | Interpretation                                                 |
| --------------------------------------------------------------- | ------: | -------------------------------------------------------------- |
| Actual previous campaigns                                       | 260,940 | 80,760 Reference plus 180,180 Competitive frames               |
| Unified mandatory campaign                                      | 401,310 | A 53.8% larger frame budget than the actual previous protocol  |
| Previous architecture normalized to the same 300/90 protocol    | 483,210 | A hypothetical control with the same per-cell sampling         |
| Normalized control minus unified campaign                       |  81,900 | 16.95% fewer frames at the common protocol and stated coverage |

Physics remains 54,900 steps across three repetitions. The uniform sampling policy trades a larger mandatory observation budget for consistent measurement windows and fewer campaign initializations. The deterministic cell reduction therefore supports an acquisition/planning simplification, not a claim that the actual old campaign's total frame work or wall time decreases. The bounded regular default below remains smaller than release coverage. The completed v0.21 campaign retains its original sampling protocol and does not need a new campaign to satisfy this future policy.

The four removed placeholders are Pixi/default `lights-unshadowed` and `lights-shadowed` at load 64 on WebGL2 and WebGPU. Their archetypes already declare that lighting comparison unsupported. Real ExoJS lighting cases remain. The added combinations include existing native mesh/material/instancing/split-screen probes, overdraw coverage and Excalibur dirty-scene coverage; the JSON comparison lists every combination.

The regular default is intentionally smaller than mandatory release coverage. It selects primary loads, normal configurations, one independent repetition and ordinary timing. Its budgets are **74,100 rendering frames** and **18,300 physics steps**, including warmup. Rendering uses 300 timed frames after 90 warmup frames per cell. At a hypothetical stable 60 Hz, the rendering frame budget alone corresponds to about 20.6 minutes; initialization, physics, slow frames and teardown add work. No elapsed campaign duration is established by that arithmetic. Each domain has a 45-minute process deadline by default.

The former release sequence acquired reference rendering, competitive rendering and physics separately. A common timing pass now has one rendering batch and one physics batch per repetition. With three repetitions that is six batches instead of nine campaign/domain stages. Per-arm browser isolation and necessary initialization/disposal remain; the plan count is not a measurement of their individual cost. Additional GPU or deep instrumentation deliberately adds separate rendering passes.

## Command migration

| Previous workflow                    | Replacement                                                                                                                         |
| ------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm bench`, `pnpm bench:reference` | `pnpm bench`; select `--engine=exojs` for ExoJS-only work                                                                           |
| `pnpm bench:competitive`             | `pnpm bench`; select engines, scenarios, backends and loads as needed                                                               |
| `pnpm bench:release`                 | `pnpm bench --qualify=/absolute/path/benchmark.json`; explicitly use `--complete` only when missing mandatory acquisition is wanted |
| Package `perf:baseline` alias        | `pnpm bench` with the desired selectors                                                                                             |
| `pnpm bench:micro` alias             | Removed; the source microbenchmark files under `test/bench/` remain available to Vitest                                             |
| Quick                                | `--smoke` for the deliberately small functional check, or explicit selectors for a small timing campaign                            |
| Focused                              | `--engine`, `--backend`, `--domain`, `--scenario`, `--config` and `--load`                                                          |
| Standard                             | The regular default; add `--runs=3` when independent repetitions are required                                                       |
| Full                                 | Explicit `--load=all`, `--config=all` and repetition settings for the intended investigation                                        |
| Deep                                 | `--instrumentation=gpu` or `--instrumentation=deep`; comma-separated selections retain distinct passes                              |
| Long-Run                             | Explicit `--cycles`, `--frames`, `--steps`, `--runs` and bounded `--timeout`                                                        |
| Former `--profile` CPU attribution   | Explicit `--cpu-profile` with rendering, engine, scenario and backend selectors; a separate diagnostic Chromium profiler pass       |
| Regenerate a competitive report      | `pnpm bench --report=/absolute/path/competitive.json` through the historical reader                                                 |
| Compare compatible unified results   | `pnpm bench --report=/absolute/path/current/benchmark.json --baseline=/absolute/path/baseline/benchmark.json`                       |

These mappings preserve the useful controls rather than promising identical historical mode defaults. In particular, smoke is a small ExoJS functional campaign and a regular single repetition is not release qualification. Lifecycle cycles are not independent repetitions.

The existing source microbenchmarks under `test/bench/` and `pnpm perf` diagnostics remain unchanged. `pnpm perf` selects the in-process harnesses under `test/perf/` and specific renderer probes. These development diagnostics remain outside canonical production evidence and do not qualify a release; their results cannot substitute for measurements of the recorded production executable.

Chromium and WebKit remain selectable with `--browser=chromium` and `--browser=webkit`. Browser builds and launch settings are part of comparison provenance. The release policy requires Chromium and supported physical-device monitoring; WebKit remains a diagnostic capability. No Firefox acquisition adapter is introduced.

CPU attribution remains available through the existing internal `profileCell` implementation, now invoked by a bounded investigation in the same acquisition supervision and evidence bundle:

```sh
pnpm bench --domain=rendering --engine=exojs --backend=webgl2 --scenario=dirty-10 --cpu-profile
```

The ordinary frames run first; a separate CDP profiler pass then records V8 attribution. Raw profiles are preserved in the attempt payload and `cpu-profiles.jsonl`. This is diagnostic Chromium work, cannot be combined with mandatory monitoring, and cannot qualify release timing. CDP attribution is not equivalent to `--instrumentation=deep`; profiler samples are not merged into CPU frame-time or GPU columns.

## Implementation and removal inventory

| Component                                                     | Migration                                                                                                                                                 |
| ------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/run.ts`                                                  | Replaced the previous campaign dispatch with the canonical CLI; report and qualification actions select readers before any acquisition import             |
| `src/runCompetitive.ts`, `src/runRelease.ts`                  | Removed; no compatibility acquisition wrappers remain                                                                                                     |
| `src/competitive/acquire.ts`, `plan.ts`, `outputDirectory.ts` | Removed; common planning, ownership, acquisition and checkpoint handling live under `src/unified/`                                                        |
| `src/competitive/catalog.ts`                                  | Removed the 281-line duplicate catalog                                                                                                                    |
| `src/unified/catalog.ts`                                      | Resolves workload metadata from the actual implemented rendering/physics archetypes and shared suite metadata                                             |
| `src/suite/catalog.ts` and domain archetypes                  | Retained as workload/load metadata and executable scenario definitions, including metadata needed by historical consumers; they are not competing runners |
| `src/competitive/metrics.ts`, `hostProbe.ts`                  | Moved to `src/shared/metrics.ts` and `hostProbe.ts`; historical and unified consumers share the implementations                                           |
| `src/release/acquisition.ts`, `loadGuard.ts`                  | Moved to `src/shared/acquisition.ts` and `loadGuard.ts`; monitoring and retry supervision are acquisition concerns                                        |
| Rendering and physics driver result contracts                 | Extracted to pure domain type modules so reporting does not import browser drivers                                                                        |
| `src/physics/arms.ts` and `src/physics/page/harness.ts`       | One canonical arm metadata list serves planning and validation; only the acquisition page loads adapter implementations                                   |
| Competitive mode/catalog/acquisition tests                    | Replaced by canonical option, plan, identity, acquisition/evidence and reporting regression coverage; shared metric and historical-reader tests remain    |
| `docs/competitive-methodology.md`                             | Removed; current methodology lives in `harness.md` and the unified documents                                                                              |
| Historical result schemas and readers                         | Retained for interpretation of original evidence; they do not acquire measurements                                                                        |
| `src/runComparison.ts`                                        | Retained as a read-only reader for archived pooled reference inputs; its former public comparison alias is removed                                        |
| Timing/structural gates and timer/DPR diagnostics             | Retained as specific validation or diagnostic tools, not alternative regular campaigns                                                                    |

The canonical adapter contracts still accommodate different measurement strategies. Rendering, physics and layout are not forced into one timing boundary or into inappropriate comparisons. The existing Pixi layout/Yoga integration remains a workload capability. ExoJS-only probes remain valid, and unsupported combinations appear explicitly rather than as zero-cost results.

## Evidence, reuse and recovery

New acquisition produces a versioned `benchmark.json`, immutable per-attempt `result.json` files, supervisor `attempt.json` receipts, command logs, incremental raw cells and load logs where monitoring is available. The result, receipt and load digests bind the session summary to the original files. Keep the complete bundle when copying evidence.

Executable fingerprints, measured runtime revision/tree, harness revision/tree, workload settings, dependency identities, browser and host provenance determine compatibility. Source-served development data remains distinct from production ESM data. Instrumentation, capture, sampling settings, lifecycle cycles and independent repetitions remain distinct. A later harness correction does not change the original runtime tag or retroactively qualify earlier measurements.

Resumption reloads the latest checkpoint under machine-wide ownership. It selects only missing or invalid compatible cells and retains previous accepted observations, including unfavorable budget exits. Duplicate consumer requests do not create more acquisitions. Failed, contaminated and interrupted attempts remain available for diagnosis.

**Only finalized outcomes are resumable.** An interrupted worker can leave incremental raw-cell journals without a complete provenance envelope. Those samples are preserved, but that unfinished domain work must be reacquired before acceptance. The implementation does not claim per-cell salvage from an unfinalized worker.

Ctrl+C cancels waits and supervises the active child process tree. An uncertain cleanup retains the ownership lease. `pnpm bench --unlock` recovers only a dead owner; it never uses age alone to steal an active or unreadable lease. Automatic retries are bounded and apply to monitoring contamination, not arbitrary source failures or repeated attempts to obtain a better measurement.

Reports derive `report.html`, `summary.md`, `analysis.json`, `observations.csv` and optional `regression.json` from existing data. Report regeneration and qualification do not launch browsers or acquire measurements. Reports preserve raw-evidence links, exclusions and failed attempts; incompatible completed observations cannot produce a pooled summary or ratio.

Historical signed profiles keep their original bytes, schemas, signatures, workloads and provenance. The website retains their reader and adds a validated view for unified documents under `results/unified/`. It does not reinterpret historical source results as production measurements. A published summary document alone cannot verify the referenced raw bundle; that distinction remains visible in the report and website.

## Reproducible operation and validation

Build the selected production executable once, inspect the plan, then acquire:

```sh
pnpm build
pnpm bench --help
pnpm bench --dry-run
pnpm bench
```

There is no silent build or source fallback inside `pnpm bench`. The default output is `packages/exojs-bench/.runs/<timestamp>/`. For explicit output, use a fresh absolute directory; relative paths are resolved from the package working directory and existing evidence directories are not overwritten.

Use the same recorded settings for recovery and analysis:

```sh
pnpm bench --resume=/absolute/path/benchmark.json --dry-run
pnpm bench --resume=/absolute/path/benchmark.json
pnpm bench --report=/absolute/path/benchmark.json
pnpm bench --qualify=/absolute/path/benchmark.json
pnpm bench --complete=/absolute/path/benchmark.json --dry-run
```

`--qualify` exits unsuccessfully with explicit blockers when evidence is insufficient. `--complete` without `--dry-run` is the explicit request to acquire missing mandatory cells. It requires an existing compatible monitored production campaign; software, smoke, source and capture campaigns cannot be upgraded by relabeling them. Start `pnpm bench --monitor` on the intended physical host when no eligible bundle exists.

Deterministic and functional regression commands include:

```sh
pnpm exec vitest run --project=exojs-bench packages/exojs-bench/test/unified-plan.test.ts packages/exojs-bench/test/unified-evidence.test.ts packages/exojs-bench/test/unified-report.test.ts
pnpm exec vitest run --project=bench-browser packages/exojs-bench/test/unified-report.browser.test.ts
pnpm exec vitest run --project=exojs test/site/bench-unified.test.ts
pnpm typecheck:bench
pnpm typecheck:site
pnpm bench --smoke
```

The browser test requires an installed supported Playwright browser. Cloud functional validation used software-rendered Chromium **158.0.8127.0**. It exercised a two-cell rendering/physics smoke campaign, an unchanged resume with zero further acquisitions, report regeneration without a usable browser path, and interactive report filtering/reset/mobile overflow checks. These are functional observations, separate from the deterministic cell-count comparison. They do not measure physical RTX 5070 Ti performance or establish release qualification.

## Physical qualification and review boundaries

Physical RTX 5070 Ti qualification remains separate. Select the intended clean harness and production executable, preserve their distinct revision identities, build once, inspect `pnpm bench --dry-run`, and run the canonical monitored campaign on that host. Validate the bundle with `--qualify`; inspect `--complete --dry-run` before explicitly acquiring genuinely missing mandatory cells. Retain all original measurements, logs and receipts for review.

Supported NVIDIA telemetry establishes idle thresholds, continuous measurement coverage and device/driver consistency. It cannot prove the absence of all competing external workloads. Other hardware can produce diagnostics but currently lacks that mandatory monitoring implementation.

Evidence validation does not replace independent methodology/correctness review, required backend/parity checks, human visual acceptance or release preflight. Stage proposed public evidence through the ordinary repository review process. Benchmark commands do not merge changes, publish packages, promote reports or rewrite tags; the published v0.21.0 tag remains unchanged.
