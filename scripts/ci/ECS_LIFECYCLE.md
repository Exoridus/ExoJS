# Component lifecycle compaction

`ComponentRuntime` batches behavior-schedule compaction during scene suspension, populated-subtree detachment and runtime disposal. This removes repeated schedule scans at bulk lifecycle boundaries while keeping membership changes and lifecycle callbacks synchronous.

## Root cause and implementation

Outside an active frame or dispatch, each deactivation previously invalidated its behavior and immediately scanned both update schedules. Removing N behaviors that implement `update` and `fixedUpdate` therefore scanned shrinking lists N times. The schedule-maintenance work grew quadratically, even though the scene operation was one bulk transition.

A private nesting counter now spans the bulk loops in `setLive(false)`, `detachSubtree` and `dispose`. `_unschedule` still clears ticking state immediately. The outermost bulk exit compacts once when no frame or dispatch is active. Each counter increment has a `try/finally` exit, so nested operations and exceptions do not leave compaction permanently suppressed. This changes neither public signatures nor the steady-frame dispatch loop.

The following invariants constrain the optimization:

- Query membership, runtime ownership, active state and disable hooks change at their existing points. Deferring array cleanup must not defer observable lifecycle effects.
- Compaction remains stable: surviving behaviors keep their order in each schedule.
- A disable hook can reactivate an earlier behavior. Outside a frame or dispatch, scheduling first removes stale entries so the reactivated behavior follows existing survivors instead of reviving its former position.
- An open frame or dispatch retains its existing deferred-mutation rules. Closing a frame from inside a behavior must not shrink a list that the current pass is still indexing.
- A behavior can move between runtimes while its old runtime still holds a stale list entry. Dispatch checks both ticking state and runtime identity; compaction only clears a list-owner field when that field still names the runtime doing the cleanup.

Ordinary bulk removal now performs linear schedule maintenance. Callback-driven reactivation can intentionally force an earlier compaction to preserve order, so this is not a linear-time guarantee for arbitrary mutating callbacks. Detaching one populated subtree forms one batch. `Container.removeChildren()` still invokes a separate subtree operation for each child and is outside the parent-level batching scope.

## Deterministic regression coverage

[`component-runtime-lifecycle-scaling.test.ts`](../../test/core/component-runtime-lifecycle-scaling.test.ts) instruments actual `_ticking` reads on real behavior components. Each of the 128-behavior suspension, detachment and disposal regressions observed 16,640 reads before the fix and now passes an upper bound of 1,024. The bound measures scheduling work rather than elapsed time or calls to a specific helper.

The tests also check query membership, disable counts, both update phases after reactivation, callback-driven reactivation order, and nested subtree removal with a surviving behavior. The focused set includes existing component, container reentrancy and scene frame-boundary coverage:

```sh
corepack pnpm exec vitest run --project=exojs \
  test/core/component-runtime-lifecycle-scaling.test.ts \
  test/core/components.test.ts \
  test/rendering/container-component-reentrancy.test.ts \
  test/core/scene-frame-boundary.test.ts
```

All 189 tests passed for the reviewed source and test inputs. Core source typechecking, focused test typechecking, ordinary commit hooks, the ordinary feature-branch pre-push checks, a fresh production build and dist freshness checks also passed. Hosted CI and browser/media qualification remain separate requirements.

## Production comparison

The comparison uses clean baseline `25bc013c3bae01c0d3df08b6798b082351cc197d` and candidate `8f790ba0594101f8b8aaf9f4b1879f823ef494f7`. Both were freshly built in normal production mode. The same-process imported BuildInfo reported revisions `25bc013` and `8f790ba`, version `0.20.0` and development mode disabled. Source hashes were `369f8b412b1b013498c28148d72dd54508cc079e` and `f063cf7a76b9f342885f0e6bdbf86367f609baeb`, respectively. The measurement harness SHA-256 was `01ef8a2dbeb20fc2bfad6eaffa353691d4ab2e9f583202bd978e7df043dfc0b5`.

The workload creates native Scene, SceneScope, Container and BehaviorComponent objects, using an App peripheral stub for loader and interaction. Each behavior implements both update phases. Three independent process pairs alternate baseline/candidate, candidate/baseline, baseline/candidate. Each operation at 1,000, 5,000 and 10,000 behaviors discards five warmup cycles and retains 15 samples. A complete measured cycle sums removal, restoration or attachment, and the next complete fixed/update frame. Setup, assertions between phases and final disposal are outside those timers. Every cycle asserts query membership, active state and exact callback counts; every process checks loaded build identity, source freshness and output hashes before and after the workload.

The table reports the median of the three process medians in milliseconds. Each cycle is summed before its median is calculated; the table does not add medians from separate phases.

| Complete measured cycle            | Behaviors | Baseline ms | Candidate ms |  Change |
| ---------------------------------- | --------: | ----------: | -----------: | ------: |
| Suspend, restore, next frame       |     1,000 |       4.790 |        0.509 | -89.37% |
| Suspend, restore, next frame       |     5,000 |      95.429 |        1.448 | -98.48% |
| Suspend, restore, next frame       |    10,000 |     334.758 |        2.540 | -99.24% |
| Detach subtree, attach, next frame |     1,000 |       3.736 |        0.934 | -75.00% |
| Detach subtree, attach, next frame |     5,000 |      77.121 |        5.454 | -92.93% |
| Detach subtree, attach, next frame |    10,000 |     378.121 |        9.274 | -97.55% |

Each complete-cycle process median improved in all three paired comparisons. Their baseline/candidate process-median ranges were 3.850-5.242/0.501-0.532 ms and 3.672-4.684/0.920-0.982 ms at 1,000 behaviors; 90.321-121.926/1.400-1.927 ms and 75.465-88.028/4.561-5.653 ms at 5,000; and 321.606-356.470/2.492-2.718 ms and 343.374-625.954/9.079-11.621 ms at 10,000, for suspension and detachment respectively.

### Restoration and steady-frame controls

| Phase                 | Behaviors | Baseline ms | Candidate ms |  Change |
| --------------------- | --------: | ----------: | -----------: | ------: |
| Restore               |     1,000 |    0.269728 |     0.255687 |  -5.21% |
| Restore               |     5,000 |    1.243672 |     0.670198 | -46.11% |
| Restore               |    10,000 |    1.348947 |     1.221719 |  -9.43% |
| Attach subtree        |     1,000 |    0.470433 |     0.522629 | +11.10% |
| Attach subtree        |     5,000 |    5.035747 |     2.940211 | -41.61% |
| Attach subtree        |    10,000 |    8.817609 |     5.470676 | -37.96% |
| Steady complete frame |     1,000 |    0.040149 |     0.039929 |  -0.55% |
| Steady complete frame |    10,000 |    0.476616 |     0.405358 | -14.95% |

The 1,000-behavior attachment phase was slower in every pair: +11.10%, +15.71% and +10.17%. The first 10,000-behavior restore pair was 5.52% slower, despite the lower aggregate restore median. The steady control averages 100 complete frames per sample. Its 1,000-behavior candidate process medians were 0.038456, 0.039929 and 0.053936 ms versus baseline 0.038655, 0.040149 and 0.042633 ms; the third candidate pair was 26.51% slower. These controls do not establish a general steady-frame or FPS improvement.

All raw samples, per-process medians and p95 values were retained. With 15 samples, the harness's p95 is the largest retained observation and is descriptive rather than a reliable tail estimate. The candidate's third 10,000-behavior detach-cycle process had a largest retained sample of 135.724 ms; the lower median is not a frame-time guarantee. Measurements ran on Node 24.22.3, Linux x64 and an AMD EPYC 9V74 host. Other task builds and timings were paused, but the host was shared. This workload does not measure renderer throughput, browser frame pacing or memory savings. Runtime disposal has deterministic structural coverage but was not separately timed. Earlier development-source diagnostics remain separate from production evidence; they included a 32.38% unfavorable restore-only result at 1,000 behaviors despite a lower complete-cycle cost.

## Package cost

Fresh production size-limit measurements compared the clean baseline and candidate using the same build configuration. All seven existing gzip budgets passed without changes or overshoot.

| Entry                        | Baseline bytes | Candidate bytes | Growth bytes | Budget bytes |
| ---------------------------- | -------------: | --------------: | -----------: | -----------: |
| Core                         |        433,744 |         433,797 |          +53 |      700,000 |
| Skeleton                     |         10,232 |          10,232 |            0 |       10,250 |
| Spine                        |          4,989 |           4,989 |            0 |        5,000 |
| Lighting                     |         40,776 |          40,776 |            0 |       41,000 |
| Lightmap, no cascades        |         18,904 |          18,903 |           -1 |       19,000 |
| Forward, no occluder tracing |          5,421 |           5,420 |           -1 |        5,500 |
| Debug                        |          4,893 |           4,893 |            0 |        5,000 |

Build revision metadata is included in the outputs, so isolated one-byte differences in unrelated entries are not treated as runtime optimizations. No exports, dependency inputs or budgets changed.
