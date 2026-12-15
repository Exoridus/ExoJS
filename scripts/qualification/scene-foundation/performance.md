# Performance qualification: scene foundation candidate

## Decision and scope

The candidate has reproducible retained-heap savings for dormant nodes and a substantial reduction in stable material-key preparation. It also has measurable costs: material changes on every key read are slower, Sprite construction/destruction is slower in both acquisitions, first-frame allocation increases, and the fully rendered bootstrap scene retains slightly more heap. Several CPU and sampled-allocation results change direction between acquisitions. These results support specific improvements and tradeoffs; they do **not** establish universal performance acceptance.

This report preserves two complete, sequential campaigns: **186 canonical invocations**, 93 per campaign, with three repeats per arm and 689 metric cells per campaign. Both campaigns completed every invocation and passed evidence-integrity validation with zero errors. The first campaign exposed a real benchmark instrumentation defect. Its collection timings are excluded from qualification, while its unaffected families remain evidence alongside the second campaign. No unfavorable sample, failed attribution attempt, or inconvenient acquisition is replaced by a later result.

These are **Node source/dev CPU and JavaScript-memory measurements**, using CPU stubs or the existing recording WebGL backend. They are not optimized-distribution timings, browser frame pacing, or physical GPU results. The native structural measurements and package budgets below have their own identities and interpretation. Physical qualification remains the separate [hardware campaign](hardware-campaign.md).

## Exact identities and protocol

| Identity                             | Baseline                                   | Candidate runtime                          |
| ------------------------------------ | ------------------------------------------ | ------------------------------------------ |
| Git head                             | `3f12358929f48409275fb8e584d92b2a05939bb9` | `08eb9e9a7471c01d64dc4d581ba0a29d3fe4aa78` |
| Git tree                             | `eff6f00ed490ffca51b0d65f697cd2129a8179ca` | `a850d29009d699f051cf02d85cfa09d569797842` |
| Canonical runtime source/build stamp | `285bd02cb0eee3d2c0e483806be1f568dcbde511` | `29cccbbdb7668c8dc5acf270e4a82347eec56459` |

Both arms used Node `v24.22.3`, V8 `13.6.233.17-node.63`, Linux x64, and the reported `AMD EPYC 9V74 80-Core Processor` with nine logical CPUs visible to the process. Runtime source hashes and built source stamps matched before and after each campaign. No production source changed between the two acquisitions. The original candidate checkout was clean; the corrected acquisition additionally had the recorded benchmark/helper/test changes. The baseline intentionally received the identical selected test/tool harness. Those harness changes are not represented as a clean baseline checkout or as baseline production changes.

Campaign **A** is the preserved original acquisition, recorded as `2026-12-09T05:50:17Z` through `05:52:57Z` in its manifest. Campaign **B** is the corrected acquisition, recorded as `2026-12-09T06:05:25Z` through `06:07:56Z`. These are recorded UTC provenance timestamps, not benchmark durations. Each used the same command inventory and serial arm order: baseline/candidate, candidate/baseline, baseline/candidate. No other local heavy workload was intentionally run in those acquisition windows. Coarse load averages were recorded, but they do not prove continuous host isolation or physical-hardware load qualification.

The canonical [`scripts/perf.ts`](../../perf.ts) supplies source conditions, the shader loader, and tsx. The loader executes source with `__DEV__=true`, `__VERSION__='0.0.0'`, and `__REVISION__='source'`. The built stamp is a stale-artifact guard; it does not turn these measurements into optimized-release measurements. The complete harness/configuration fingerprints, stdout/stderr, result files, exit codes, and initial/final identities accompany each campaign. Campaign B's copied/fingerprinted harness closure has 20 files, including the corrected profiler helper. Source cleanliness checks include untracked and ignored-but-untracked runtime files because the canonical source hasher includes filesystem contents.

| Canonical family             | Jobs per arm per repeat | Workload and sample scope                                                                                                       |
| ---------------------------- | ----------------------: | ------------------------------------------------------------------------------------------------------------------------------- |
| `scene-graph`                |                       1 | Twelve cells, 240 iterations each; includes flat/deep graphs, bounds, mutation, and 512-object construction/destruction batches |
| `rendering`                  |                       1 | Three CPU-stub rendering cells and six material-key cells, 240 iterations each                                                  |
| `collect-phase`              |                       1 | Static/mixed 1k, 5k, and 10k trees; 15 warmup frames and 41 samples per clean/instrumented phase                                |
| `renderers:instance-cost`    |                       5 | Bounds, materialized Bounds, SceneNode, Container, Sprite; 20,000 instances and forced GC                                       |
| `renderers:alloc:cell`       |                       5 | Static/moving 1k sprites, 1k depth-16 hierarchy, 1k meshes, cached container filter; one 200-frame window per repeat            |
| `renderers:bootstrap:cell`   |                       2 | 10,000 sprites, CPU and allocation modes; 100-frame ramp, 600-frame steady warmup, 100-frame steady window                      |
| Candidate-only instance cost |                       1 | 20,000 Sprites with the owned transform facade materialized; no baseline counterpart                                            |

This gives 45 baseline and 48 candidate invocations per campaign. Averages, minima, maxima, medians, p95/p99, raw timing arrays, counters, heap residency, sampled allocation, signed heap deltas, and profiler-on durations are retained in the analysis artifacts. Allocation object counts and physical GPU execution times are not supplied by these probes.

### Reading the tables

`B` and `C` mean baseline and candidate. Triplets are the three run-level observations in repeat order. For timing rows, each triplet contains that run's median unless another statistic is named. `C/B` divides the candidate median of runs by the baseline median of runs; smaller is favorable for the stated work. Tables round for readability; the archive retains full precision, every sample, and per-cell ranges. Ranges shown as `median [minimum, maximum]` describe variation among the three run-level statistics. They are not confidence intervals. No trimming, significance test, pooled-percentile claim, or combined speedup score is applied.

Scene/render/material tails use nearest-rank `ceil(n × p) - 1`; collection uses `floor(n × p)`, capped at `n - 1`. A median of three run p99 values is not a pooled frame p99. Scene/rendering workloads retain cold samples; material keys retain their 32-tick warmup. Collection's existing 30% noise-floor advisory is not converted into a new pass/fail budget. Small sub-microsecond deltas and single-run tails require particular caution.

## Measurement defect, repair, and preserved evidence

Campaign A's original collection harness wrapped `Container.prototype.collect` before resolving the inherited `Drawable.prototype.collect`. Restoring with assignment left the container's wrapper as an own method on the candidate's Drawable prototype. Because candidate Drawable inherits Container, subsequent nominally clean scenarios retained frame-object allocations and clock calls. Baseline Drawable was a sibling of Container and did not retain this wrapper. The exact-source probe verified three failed method restorations and continuing traversal-clock activity on the candidate, versus restored methods and zero activity on the baseline. Consequently the later scenarios are not comparable clean measurements; their apparent mixed collection regression cannot be assigned to the engine.

The same audit found two attribution errors: `SceneNode.inView` was not the actual cull admission method, and phase totals were copied after playback, allowing playback's world-transform queries into the purported build breakdown. Campaign A's collection timing and attribution family is therefore excluded as a whole. Its originally reported mixed build ratios **1.544× / 1.656× / 1.826×** and pipeline ratios **1.448× / 1.577× / 1.799×** remain in the archive and this record; they are not silently relabeled or erased.

The corrected [`collect-phase-profiler.ts`](../../../test/perf/collect-phase-profiler.ts) restores exact own descriptors or deletes introduced properties, unwinds in reverse order under `finally`, rejects non-callable targets, and scopes the instrumentation synchronously. [`collect-phase-benchmark.ts`](../../../test/perf/collect-phase-benchmark.ts) wraps shared `RenderNode.collect` once, observes `_inCullRect`, and snapshots build attribution before optimize/play. Workloads, seeds, mutation fractions, sample counts, warmup counts, and clean timed boundaries remain unchanged. The new [`collect-phase-profiler.test.ts`](../../../test/perf/rendering/collect-phase-profiler.test.ts) passed six tests for repeated inherited restoration, post-profile clock inactivity, actual culling, descriptor/receiver/result preservation, and failure cleanup. Scoped types, named lint, independent source review, and 18 synthetic evidence-parser checks passed. The full corrected acquisition then ran in a new directory.

An integrity-parser PASS establishes completeness, hashes, numeric summaries, and recorded identity. It does not independently establish that instrumentation leaves the runtime untouched. Campaign A demonstrates why both kinds of evidence are required. Campaign A's 256 and campaign B's 189 numerically adverse metric ratios are correlated statistics, not counts of distinct engine regressions.

## Dormant node residency and facade cost

The canonical [`run-instance-cost.ts`](../../../test/perf/rendering/run-instance-cost.ts) preallocates its holder, measures `heapUsed` after forced GC, constructs 20,000 objects, and measures again. These values are incremental retained JavaScript heap per instance, not allocation traffic, total process memory, or rendered-scene memory. Texture setup precedes the baseline reading. The Container instances have no children, and the Sprite instances have not been rendered.

| Acq. | Cell                  | Baseline repeats                     | Candidate repeats                    | Median B → C            |     C/B |
| ---- | --------------------- | ------------------------------------ | ------------------------------------ | ----------------------- | ------: |
| A    | `Bounds`              | 379.1136 / 379.1124 / 379.0844       | 136.826 / 136.8952 / 136.826         | 379.1124 → 136.826      | 0.3609× |
| B    | `Bounds`              | 378.4776 / 379.0856 / 379.0844       | 136.826 / 136.826 / 136.826          | 379.0844 → 136.826      | 0.3609× |
| A    | `Bounds:materialized` | 445.2804 / 441.344 / 442.7904        | 444.208 / 445.3632 / 445.3572        | 442.7904 → 445.3572     | 1.0058× |
| B    | `Bounds:materialized` | 444.6796 / 441.6048 / 440.3872       | 441.5332 / 444.6404 / 444.7568       | 441.6048 → 444.6404     | 1.0069× |
| A    | `SceneNode`           | 1,468.666 / 1,468.7056 / 1,468.622   | 1,236.2548 / 1,236.3384 / 1,236.268  | 1,468.666 → 1,236.268   | 0.8418× |
| B    | `SceneNode`           | 1,468.7056 / 1,468.7056 / 1,468.666  | 1,236.2988 / 1,236.2548 / 1,236.268  | 1,468.7056 → 1,236.268  | 0.8417× |
| A    | `Container`           | 1,893.9692 / 1,893.9724 / 1,893.9692 | 1,508.9568 / 1,508.928 / 1,508.9744  | 1,893.9692 → 1,508.9568 | 0.7967× |
| B    | `Container`           | 1,894.0132 / 1,893.9692 / 1,893.9692 | 1,508.9304 / 1,508.9316 / 1,508.9592 | 1,893.9692 → 1,508.9316 | 0.7967× |
| A    | `Sprite`              | 2,923.1372 / 2,922.6836 / 2,923.1564 | 2,690.3024 / 2,690.2984 / 2,690.9076 | 2,923.1372 → 2,690.3024 | 0.9203× |
| B    | `Sprite`              | 2,923.3936 / 2,922.8412 / 2,922.902  | 2,690.7484 / 2,690.6568 / 2,690.2776 | 2,922.902 → 2,690.6568  | 0.9205× |
| A    | `Sprite:transform`    | —                                    | 2,723.0432 / 2,722.8528 / 2,723.0684 | — → 2,723.0432          |       — |
| B    | `Sprite:transform`    | —                                    | 2,722.6304 / 2,722.3972 / 2,723.1748 | — → 2,722.6304          |       — |

The consistent savings match concrete removed eager work. [`Bounds`](../../../src/math/Bounds.ts) now creates its Rectangle only when `getRect()` is requested. [`Container`](../../../src/rendering/Container.ts) creates hierarchy-owned state lazily and creates the mutable child array only on first insertion. These savings benefit dormant nodes and unused accumulators. Fully materialized Bounds is slightly larger in both campaigns; there is no claim that its full materialized representation shrank.

[`Transform2D`](../../../src/core/Transform2D.ts) contains one owner reference and returns the node's existing vectors. Materializing it raises candidate Sprite residency by **32.7408 bytes in A** and **31.9736 bytes in B**, from the difference of the corresponding run medians. That is about 1.2% over the candidate dormant Sprite. The extra facade is optional and has no baseline API counterpart; this is a measured candidate cost, not a cross-version speedup cell. Direct transform properties do not materialize it. An application exposing a facade for every Sprite pays this cost for every Sprite.

## Collection after the instrumentation repair

Only campaign B qualifies this section. All eighteen population/drawn/culled counter cells match exactly across arms and repeats. For mixed 1k/5k/10k trees, average submitted leaves are respectively **239.2 / 1197.2 / 2237.4** and average cull events **605.8 / 3311.8 / 6561.2** in both arms. Static submitted leaves are **265 / 1477 / 2986**, also identical; retained replay explains their zero repeated cull events. The fixture retains the same deterministic mixed width/depth tree and 7.5% mutation selection.

The following build and aligned pipeline distributions include every population and mode. `pipelineTotal` sums each frame's measured build, optimize, and play windows. It excludes reset/setup, flush, and release outside those windows and is not end-to-end frame time. The historical console TOTAL remains the sum of phase medians; it must not be confused with the median of this aligned sum.

| Nodes / mode    | Window        | Baseline repeat medians (ms)     | Candidate repeat medians (ms)  | Median B → C         |     C/B |
| --------------- | ------------- | -------------------------------- | ------------------------------ | -------------------- | ------: |
| 1,000 / static  | build         | 0.028773 / 0.020181 / 0.031828   | 0.022113 / 0.03334 / 0.023766  | 0.028773 → 0.023766  | 0.8260× |
| 1,000 / static  | pipelineTotal | 0.176046 / 0.131168 / 0.180672   | 0.142484 / 0.169626 / 0.147312 | 0.176046 → 0.147312  | 0.8368× |
| 1,000 / mixed   | build         | 0.693064 / 0.496197 / 0.490859   | 0.575407 / 0.554796 / 0.570239 | 0.496197 → 0.570239  | 1.1492× |
| 1,000 / mixed   | pipelineTotal | 0.793096 / 0.572964 / 0.588096   | 0.647416 / 0.635458 / 0.645092 | 0.588096 → 0.645092  | 1.0969× |
| 5,000 / static  | build         | 0.072479 / 0.082425 / 0.081573   | 0.080801 / 0.080612 / 0.082885 | 0.081573 → 0.080801  | 0.9905× |
| 5,000 / static  | pipelineTotal | 0.365851 / 0.406633 / 0.386513   | 0.372671 / 0.378891 / 0.39173  | 0.386513 → 0.378891  | 0.9803× |
| 5,000 / mixed   | build         | 2.314239 / 2.172193 / 2.28959    | 2.066665 / 2.035698 / 2.170271 | 2.28959 → 2.066665   | 0.9026× |
| 5,000 / mixed   | pipelineTotal | 2.548392 / 2.455951 / 2.496131   | 2.303612 / 2.24257 / 2.447868  | 2.496131 → 2.303612  | 0.9229× |
| 10,000 / static | build         | 0.19937 / 0.19243 / 0.196215     | 0.167562 / 0.169525 / 0.17254  | 0.196215 → 0.169525  | 0.8640× |
| 10,000 / static | pipelineTotal | 0.811102 / 0.783511 / 0.769389   | 0.732504 / 0.758793 / 0.785533 | 0.783511 → 0.758793  | 0.9685× |
| 10,000 / mixed  | build         | 13.543697 / 7.892283 / 10.769298 | 7.602819 / 7.172499 / 8.293487 | 10.769298 → 7.602819 | 0.7060× |
| 10,000 / mixed  | pipelineTotal | 14.875825 / 9.002074 / 11.856976 | 8.506911 / 7.927928 / 9.108545 | 11.856976 → 8.506911 | 0.7175× |

At 1k mixed nodes, build is **14.9% higher**, an additional **0.0740 ms** at the median of run medians; pipeline is **9.7% higher**, or **0.0570 ms**. At 5k and 10k mixed nodes, measured build is 9.7% and 29.4% lower, and pipeline is 7.7% and 28.3% lower. These are qualified observations of this source/dev fixture, not a monotonic scaling guarantee. The 1k increase remains visible rather than being hidden by the larger favorable cells.

Phase medians in milliseconds, B → C (C/B):

| Nodes / mode    | Build                          | Optimize                      | Play                          | Transform write, nested in play | Mutation, outside pipeline    |
| --------------- | ------------------------------ | ----------------------------- | ----------------------------- | ------------------------------- | ----------------------------- |
| 1,000 / static  | 0.028773 → 0.023766 (0.8260×)  | 0.024247 → 0.024537 (1.0120×) | 0.107332 → 0.09903 (0.9227×)  | 0.080083 → 0.076599 (0.9565×)   | 0.000201 → 0.00016 (0.7960×)  |
| 1,000 / mixed   | 0.496197 → 0.570239 (1.1492×)  | 0.009594 → 0.007642 (0.7965×) | 0.058859 → 0.066891 (1.1365×) | 0.033034 → 0.040996 (1.2410×)   | 0.014261 → 0.013811 (0.9684×) |
| 5,000 / static  | 0.081573 → 0.080801 (0.9905×)  | 0.033671 → 0.033941 (1.0080×) | 0.261765 → 0.253261 (0.9675×) | 0.194092 → 0.184788 (0.9521×)   | 0.0002 → 0.00014 (0.7000×)    |
| 5,000 / mixed   | 2.28959 → 2.066665 (0.9026×)   | 0.031768 → 0.023225 (0.7311×) | 0.246291 → 0.187382 (0.7608×) | 0.190348 → 0.136083 (0.7149×)   | 0.064588 → 0.043255 (0.6697×) |
| 10,000 / static | 0.196215 → 0.169525 (0.8640×)  | 0.063396 → 0.058018 (0.9152×) | 0.513724 → 0.508517 (0.9899×) | 0.386593 → 0.390259 (1.0095×)   | 0.00022 → 0.00016 (0.7273×)   |
| 10,000 / mixed  | 10.769298 → 7.602819 (0.7060×) | 0.118349 → 0.08575 (0.7246×)  | 0.903702 → 0.753296 (0.8336×) | 0.708963 → 0.581466 (0.8202×)   | 0.234964 → 0.190847 (0.8122×) |

The 1k mixed transform-write subwindow is 0.033034→0.040996 ms, **+0.007962 ms / +24.1%**; it is nested inside play and must not be added again to the pipeline. Its stub calls real `TransformBuffer.write` with node transforms/tint; it does not upload to a real GPU. Candidate structural child support adds dispatch around leaf collection and bounds, while matrix composition and the compact 36-byte transform/tint layout remain specialized 2D implementations. These are actual source differences, but the campaign does not isolate a function-level cause of every timing delta. The corrected instrumented pass provides attribution only and is kept out of clean-time comparisons.

Static 1k build has a lower median but higher p95/p99, and static 5k has adverse optimize/play tails. The tail inventory below retains these costs. No runtime optimization was made merely to fit the earlier contaminated results.

## Scene mutation, construction/destruction, and rendering

The full median inventory for both unaffected scene-graph acquisitions follows. Retaining both matters: z-index churn changes from +35.4% to +0.5%, while Sprite construction/destruction remains slower in both (+5.8% and +8.0%). SceneNode construction/destruction improves in both, but Drawable's median gain shrinks from 7.2% to 0.6% and its second-acquisition p99 increases. These distinctions preclude one aggregate “node construction” claim.

| Acq. | Cell                                     | Baseline repeats               | Candidate repeats              | Median B → C        |     C/B |
| ---- | ---------------------------------------- | ------------------------------ | ------------------------------ | ------------------- | ------: |
| A    | `addchild-removechild-churn`             | 0.902966 / 0.675723 / 1.214225 | 0.723585 / 1.176453 / 0.789395 | 0.902966 → 0.789395 | 0.8742× |
| B    | `addchild-removechild-churn`             | 0.86567 / 0.859461 / 0.859295  | 0.700075 / 1.146358 / 0.688442 | 0.859461 → 0.700075 | 0.8146× |
| A    | `affine-rotation-scale-bounds-2k`        | 0.697285 / 0.599469 / 0.636845 | 0.636719 / 0.638077 / 0.684666 | 0.636845 → 0.638077 | 1.0019× |
| B    | `affine-rotation-scale-bounds-2k`        | 0.688458 / 0.631126 / 0.638472 | 0.606649 / 0.687672 / 0.768808 | 0.638472 → 0.687672 | 1.0771× |
| A    | `affine-shear-bounds-2k`                 | 0.539082 / 0.51393 / 0.59432   | 0.541306 / 0.490955 / 0.515422 | 0.539082 → 0.515422 | 0.9561× |
| B    | `affine-shear-bounds-2k`                 | 0.525121 / 0.47471 / 0.520003  | 0.454966 / 0.480795 / 0.534465 | 0.520003 → 0.480795 | 0.9246× |
| A    | `affine-translation-bounds-2k`           | 0.340188 / 0.384785 / 0.390964 | 0.379397 / 0.37776 / 0.417344  | 0.384785 → 0.379397 | 0.9860× |
| B    | `affine-translation-bounds-2k`           | 0.411455 / 0.338059 / 0.377479 | 0.369362 / 0.389207 / 0.377709 | 0.377479 → 0.377709 | 1.0006× |
| A    | `bounds-cache-1k-nodes`                  | 0.02363 / 0.025178 / 0.024112  | 0.024798 / 0.027902 / 0.01672  | 0.024112 → 0.024798 | 1.0285× |
| B    | `bounds-cache-1k-nodes`                  | 0.027487 / 0.025373 / 0.015648 | 0.019029 / 0.024241 / 0.032769 | 0.025373 → 0.024241 | 0.9554× |
| A    | `deep-tree-invalidation-11k`             | 0.000361 / 0.000731 / 0.000762 | 0.000821 / 0.000391 / 0.000821 | 0.000731 → 0.000821 | 1.1231× |
| B    | `deep-tree-invalidation-11k`             | 0.000671 / 0.000391 / 0.00037  | 0.000781 / 0.000381 / 0.000411 | 0.000391 → 0.000411 | 1.0525× |
| A    | `drawable-construction-destruction-512`  | 0.559462 / 0.559844 / 0.563524 | 0.526769 / 0.509357 / 0.519518 | 0.559844 → 0.519518 | 0.9280× |
| B    | `drawable-construction-destruction-512`  | 0.545592 / 0.528481 / 0.381715 | 0.526519 / 0.498606 / 0.525221 | 0.528481 → 0.525221 | 0.9938× |
| A    | `parent-motion-world-bounds-ordinary-2k` | 0.390618 / 0.386607 / 0.399603 | 0.398075 / 0.388791 / 0.387514 | 0.390618 → 0.388791 | 0.9953× |
| B    | `parent-motion-world-bounds-ordinary-2k` | 0.381986 / 0.383243 / 0.390318 | 0.370849 / 0.36837 / 0.399873  | 0.383243 → 0.370849 | 0.9677× |
| A    | `parent-motion-world-bounds-retained-2k` | 0.679083 / 0.550264 / 0.582133 | 0.589087 / 0.56368 / 0.608362  | 0.582133 → 0.589087 | 1.0119× |
| B    | `parent-motion-world-bounds-retained-2k` | 0.546849 / 0.534886 / 0.563765 | 0.577264 / 0.545843 / 0.567354 | 0.546849 → 0.567354 | 1.0375× |
| A    | `scenenode-construction-destruction-512` | 0.261078 / 0.267508 / 0.266852 | 0.223181 / 0.224829 / 0.217127 | 0.266852 → 0.223181 | 0.8363× |
| B    | `scenenode-construction-destruction-512` | 0.274058 / 0.250673 / 0.264508 | 0.237553 / 0.207583 / 0.169254 | 0.264508 → 0.207583 | 0.7848× |
| A    | `sprite-construction-destruction-512`    | 1.028344 / 0.983582 / 1.029917 | 1.08834 / 1.043137 / 1.131089  | 1.028344 → 1.08834  | 1.0583× |
| B    | `sprite-construction-destruction-512`    | 0.982731 / 0.934513 / 0.859184 | 1.025055 / 0.991148 / 1.009456 | 0.934513 → 1.009456 | 1.0802× |
| A    | `zindex-churn-1k`                        | 0.023576 / 0.022989 / 0.023766 | 0.02378 / 0.031913 / 0.04012   | 0.023576 → 0.031913 | 1.3536× |
| B    | `zindex-churn-1k`                        | 0.025744 / 0.02335 / 0.02306   | 0.023806 / 0.023325 / 0.02346  | 0.02335 → 0.02346   | 1.0047× |

Source review finds real new admission/lifecycle work in [`Container`](../../../src/rendering/Container.ts): dimensional/runtime admission, validation around callback-capable asset checks and detach, and reentrant lifetime handling. Leaf Drawable/Sprite also inherits child-capable dispatch. These protect tested correctness contracts. The cold bootstrap profile below did not isolate a safe removal or prove how much each change costs. Affine rotation/scale, translation, shear, ordinary-parent and retained-parent results remain workload-specific; tail changes are preserved even where medians are similar or lower.

| Acq. | Cell                     | Baseline repeats               | Candidate repeats              | Median B → C        |     C/B |
| ---- | ------------------------ | ------------------------------ | ------------------------------ | ------------------- | ------: |
| A    | `dense-visible`          | 0.100596 / 0.097036 / 0.096911 | 0.098398 / 0.102239 / 0.097547 | 0.097036 → 0.098398 | 1.0140× |
| B    | `dense-visible`          | 0.100972 / 0.095329 / 0.099055 | 0.103035 / 0.100356 / 0.096996 | 0.099055 → 0.100356 | 1.0131× |
| A    | `dense-mostly-offscreen` | 0.003625 / 0.002003 / 0.002373 | 0.002328 / 0.002343 / 0.002278 | 0.002373 → 0.002328 | 0.9810× |
| B    | `dense-mostly-offscreen` | 0.002063 / 0.003595 / 0.002053 | 0.002499 / 0.002243 / 0.002299 | 0.002063 → 0.002299 | 1.1144× |
| A    | `camera-pan`             | 0.131573 / 0.141788 / 0.129055 | 0.111973 / 0.117723 / 0.151197 | 0.131573 → 0.117723 | 0.8947× |
| B    | `camera-pan`             | 0.121824 / 0.121713 / 0.099781 | 0.127723 / 0.109215 / 0.126606 | 0.121713 → 0.126606 | 1.0402× |

These rendering rows use the canonical CPU stub, not native GPU submission. The 8,000-node “dense-visible” fixture averages 1,376 submitted nodes; its average cull counter is 27.6. The 8,000-node “mostly-offscreen” fixture submits zero nodes and rejects the root, averaging one cull event. The 6,000-node camera-pan fixture averages 1,019.3 submitted nodes and 1,660.3 cull events. Those counters are identical across arms and both acquisitions. The offscreen median difference in B is about **0.000236 ms**, and must not be described as a large-population GPU regression simply because its ratio is 1.114×. Camera-pan changes from favorable to adverse between acquisitions; no persistent camera-motion speedup is established by these timings.

## Material key preparation: stable reads versus mutations

[`rendering-benchmark.ts`](../../../test/perf/rendering-benchmark.ts) performs **16,384 key reads per tick** over 1, 16 or 256 materials. Each material owns a distinct shader. The stable case retains its state; the adversarial case toggles blend mode before every read. Both execute the same 32-tick warmup and 240 measured iterations in both arms.

| Acq. | Cell                                      | Baseline repeats               | Candidate repeats              | Median B → C        |     C/B |
| ---- | ----------------------------------------- | ------------------------------ | ------------------------------ | ------------------- | ------: |
| A    | `material-keys-1-stable`                  | 0.123016 / 0.12288 / 0.123482  | 0.057782 / 0.057777 / 0.057787 | 0.123016 → 0.057782 | 0.4697× |
| B    | `material-keys-1-stable`                  | 0.122815 / 0.122905 / 0.123221 | 0.057787 / 0.057777 / 0.057777 | 0.122905 → 0.057777 | 0.4701× |
| A    | `material-keys-1-blend-change-per-read`   | 0.958845 / 0.947022 / 1.020097 | 1.024048 / 1.095852 / 1.064735 | 0.958845 → 1.064735 | 1.1104× |
| B    | `material-keys-1-blend-change-per-read`   | 1.076768 / 0.97568 / 0.96854   | 1.07462 / 1.000112 / 1.102361  | 0.97568 → 1.07462   | 1.1014× |
| A    | `material-keys-16-stable`                 | 1.041519 / 1.092711 / 1.126908 | 0.059951 / 0.059961 / 0.060021 | 1.092711 → 0.059961 | 0.0549× |
| B    | `material-keys-16-stable`                 | 1.071015 / 1.014564 / 1.019786 | 0.060225 / 0.05996 / 0.059961  | 1.019786 → 0.059961 | 0.0588× |
| A    | `material-keys-16-blend-change-per-read`  | 1.114309 / 1.13801 / 1.190018  | 1.168295 / 1.233925 / 1.210915 | 1.13801 → 1.210915  | 1.0641× |
| B    | `material-keys-16-blend-change-per-read`  | 1.240705 / 1.094945 / 1.126622 | 1.174771 / 1.189097 / 1.229953 | 1.126622 → 1.189097 | 1.0555× |
| A    | `material-keys-256-stable`                | 1.218946 / 1.24745 / 1.314712  | 0.068648 / 0.061457 / 0.069099 | 1.24745 → 0.068648  | 0.0550× |
| B    | `material-keys-256-stable`                | 1.273721 / 1.241806 / 1.206018 | 0.069415 / 0.067186 / 0.066881 | 1.241806 → 0.067186 | 0.0541× |
| A    | `material-keys-256-blend-change-per-read` | 1.311591 / 1.341666 / 1.386153 | 1.328902 / 1.412769 / 1.485122 | 1.341666 → 1.412769 | 1.0530× |
| B    | `material-keys-256-blend-change-per-read` | 1.323606 / 1.321612 / 1.319379 | 1.33332 / 1.371187 / 1.412648  | 1.321612 → 1.371187 | 1.0375× |

The source explanation is direct. [`Material.pipelineKey`](../../../src/rendering/material/Material.ts) caches the derived key per material until blend mode changes. The existing [`MaterialKey`](../../../src/rendering/material/MaterialKey.ts) registry's last-tuple fast path is insufficient for interleaved distinct shaders, so stable 16/256-material reads avoid repeated descriptor construction and registry lookup. The stable median gains recur in both acquisitions: roughly **53%** lower at one material and **94–95%** lower for interleaved 16/256-material populations. This is a key-preparation improvement, not a whole-renderer frame-time percentage.

Every-read mutation removes the cache-hit benefit and pays its validation/update work. Median cost rises **10.1–11.0% at one material**, **5.5–6.4% at sixteen**, and **3.8–5.3% at 256** across the two campaigns. In B, the additional medians are approximately **0.099 / 0.062 / 0.050 ms per 16,384 reads**, or **6.0 / 3.8 / 3.0 ns per read** as a descriptive division of that batch delta. The source supports the existence of this tradeoff; it does not isolate every nanosecond from JIT or sampling variability. Mutation tails also worsen, particularly the 256-material p99 in B. Both paths remain in the evidence.

## Sampled steady allocation

The canonical [`run-allocation-cell.ts`](../../../test/perf/rendering/run-allocation-cell.ts) uses the existing allocation sampler with one 200-frame window per repeat. Despite the historical `kbPerFrame` name, its divisor is 1024, so values below are **KiB/frame**. These are sampled traffic estimates, not exact object counts or heap residency.

| Acq. | Cell                           | Baseline repeats      | Candidate repeats     | Median B → C  |     C/B |
| ---- | ------------------------------ | --------------------- | --------------------- | ------------- | ------: |
| A    | `sprite/1000 static`           | 1.394 / 1.455 / 1.564 | 1.45 / 1.546 / 1.457  | 1.455 → 1.457 | 1.0014× |
| B    | `sprite/1000 static`           | 1.601 / 1.52 / 1.479  | 1.527 / 1.586 / 1.424 | 1.52 → 1.527  | 1.0046× |
| A    | `sprite/1000 moving`           | 2.407 / 2.415 / 2.395 | 2.32 / 2.422 / 2.644  | 2.407 → 2.422 | 1.0062× |
| B    | `sprite/1000 moving`           | 2.527 / 2.478 / 2.491 | 2.637 / 2.585 / 2.641 | 2.491 → 2.637 | 1.0586× |
| A    | `deep-hierarchy/1000 d16 1%`   | 2.071 / 2.035 / 2.033 | 1.995 / 2.055 / 1.968 | 2.035 → 1.995 | 0.9803× |
| B    | `deep-hierarchy/1000 d16 1%`   | 1.947 / 2.168 / 2.047 | 2.055 / 2.064 / 1.983 | 2.047 → 2.055 | 1.0039× |
| A    | `mesh/1000`                    | 1.156 / 1.017 / 1.011 | 1.241 / 0.913 / 1.043 | 1.017 → 1.043 | 1.0256× |
| B    | `mesh/1000`                    | 0.934 / 1.312 / 0.997 | 1.138 / 1.285 / 1.011 | 0.997 → 1.138 | 1.1414× |
| A    | `filter/container-cached 1000` | 2.496 / 2.895 / 2.624 | 2.401 / 2.451 / 2.574 | 2.624 → 2.451 | 0.9341× |
| B    | `filter/container-cached 1000` | 2.466 / 2.421 / 2.424 | 2.61 / 2.533 / 2.544  | 2.424 → 2.544 | 1.0495× |

Campaign B is numerically adverse in all five cells. The largest relative change is mesh, **0.997→1.138 KiB/frame**, about **144 bytes/frame**; moving sprites increase **2.491→2.637 KiB/frame**, about **150 bytes/frame**. Cached-filter traffic rises **2.424→2.544 KiB/frame**, about **123 bytes/frame**, after being lower in A. Static sprite and deep-hierarchy B deltas are about **7 and 8 bytes/frame**. These absolute costs and all repeats matter more than an isolated ratio near a small denominator.

Moving-sprite B repeat ranges do not overlap (baseline 2.478–2.527; candidate 2.585–2.641 KiB/frame), but A's corresponding ranges overlap and its median increase is only 0.6%. Mesh ranges overlap in both campaigns; filter and deep-hierarchy directions reverse. No allocation-callsite trace in this campaign identifies a new allocation count responsible for these small steady deltas. They remain measured costs/uncertainty, not a proven allocation optimization or a justified production edit. The bootstrap first-frame shift below has a clearer source mechanism and a much larger absolute effect.

## Cold bootstrap and the rendered-memory boundary

The unchanged [`run-bootstrap-cell.ts`](../../../test/perf/rendering/run-bootstrap-cell.ts) constructs 10,000 textured Sprites into one flat root, with the separate fixture array outside construction in the allocation mode. CPU mode has no allocation profiler. Each value below is the whole named phase; ramp/steady windows are not per-frame latency percentiles.

| Acq. | Phase        | Baseline repeats (ms) | Candidate repeats (ms) | Baseline median [range] | Candidate median [range] |     C/B |
| ---- | ------------ | --------------------- | ---------------------- | ----------------------- | ------------------------ | ------: |
| A    | harness      | 7.8 / 10.5 / 9        | 8.6 / 9.7 / 27.1       | 9 [7.8, 10.5]           | 9.7 [8.6, 27.1]          | 1.0778× |
| B    | harness      | 7.6 / 8.4 / 9.1       | 8.2 / 7.4 / 8.8        | 8.4 [7.6, 9.1]          | 8.2 [7.4, 8.8]           | 0.9762× |
| A    | textures     | 0.1 / 0.1 / 0.1       | 0.1 / 0.1 / 0.5        | 0.1 [0.1, 0.1]          | 0.1 [0.1, 0.5]           | 1.0000× |
| B    | textures     | 0.1 / 0.1 / 0.1       | 0.1 / 0.1 / 0.1        | 0.1 [0.1, 0.1]          | 0.1 [0.1, 0.1]           | 1.0000× |
| A    | construct    | 78.8 / 61.5 / 65.6    | 92 / 89.2 / 135.5      | 65.6 [61.5, 78.8]       | 92 [89.2, 135.5]         | 1.4024× |
| B    | construct    | 86.2 / 113.5 / 71.3   | 135 / 56.9 / 90.4      | 86.2 [71.3, 113.5]      | 90.4 [56.9, 135]         | 1.0487× |
| A    | frame1       | 205.6 / 129.3 / 155   | 110.9 / 119 / 399.9    | 155 [129.3, 205.6]      | 119 [110.9, 399.9]       | 0.7677× |
| B    | frame1       | 168.6 / 146.2 / 121.6 | 133.3 / 105.4 / 119.7  | 146.2 [121.6, 168.6]    | 119.7 [105.4, 133.3]     | 0.8187× |
| A    | ramp         | 83.9 / 96 / 121.7     | 116.6 / 85 / 154.7     | 96 [83.9, 121.7]        | 116.6 [85, 154.7]        | 1.2146× |
| B    | ramp         | 79 / 101.1 / 131.3    | 106 / 64.8 / 110.3     | 101.1 [79, 131.3]       | 106 [64.8, 110.3]        | 1.0485× |
| A    | steadyWarmup | 44.7 / 36.5 / 40.6    | 27.9 / 58 / 32.5       | 40.6 [36.5, 44.7]       | 32.5 [27.9, 58]          | 0.8005× |
| B    | steadyWarmup | 42.2 / 33.6 / 36.6    | 57.4 / 22.8 / 59.5     | 36.6 [33.6, 42.2]       | 57.4 [22.8, 59.5]        | 1.5683× |
| A    | steady       | 12.3 / 10.6 / 6.2     | 2.9 / 15.9 / 3.2       | 10.6 [6.2, 12.3]        | 3.2 [2.9, 15.9]          | 0.3019× |
| B    | steady       | 9.6 / 9.9 / 3.1       | 8.5 / 18.9 / 13.7      | 9.6 [3.1, 9.9]          | 13.7 [8.5, 18.9]         | 1.4271× |

The initial construction result is **65.6→92.0 ms, +40.2%**, with non-overlapping run ranges 61.5–78.8 and 89.2–135.5 ms. B measures **86.2→90.4 ms, +4.9%**, with much broader overlapping ranges 71.3–113.5 and 56.9–135.0 ms. Neither observation erases the other. The clean construction cost remains variable and is not declared solved.

The steady and warmup results are more direct warnings against selecting a favorable acquisition. Steady is **10.6→3.2 ms in A** but **9.6→13.7 ms in B** for 100 frames. Warmup is **40.6→32.5 ms in A** but **36.6→57.4 ms in B** for 600 frames. B's adverse deltas are 4.1 ms per steady window and 20.8 ms per warmup window; dividing them gives about 0.041 and 0.0347 ms/frame, but those averages are not frame-time distributions. Large repeat variation and direction reversals prevent a stable steady-state speedup claim. First-frame medians are lower in both acquisitions, but A includes a 399.9 ms candidate run, which remains in the table and archive.

### Independent cold-construction investigation

Source review found added validation/leaf-dispatch work but no accidentally allocated per-leaf child array or whole-population admission traversal. A separate, explicitly instrumented diagnostic ran the exact canonical CPU fixture with 100-microsecond Node CPU sampling. Its first fixed profile filename attempt retained only loader-worker profiles, so that capture is unusable for main-thread attribution and remains preserved. The corrected thread-specific capture retained both main/worker profiles, identifying the main thread by actual bootstrap module frames and the verified anonymous TSX `buildInto` frame.

Within samples with `buildInto` ancestry, inclusive Sprite construction accounts for about **80.4% baseline / 76.0% candidate**, `addChild` for **12.9% / 16.2%**, and `_attachChild` for **5.2% / 9.0%**. Inclusive entries overlap and must not be added. Profiled construction output reverses direction, **201.5 / 89.0 ms**, and GC sampled during the observed construction span varies substantially. These instrumented observations neither explain away the clean regression nor isolate a new dominant hotspot sufficient to justify a production change. Runtime stayed unchanged for B. The review, raw profiles, unusable first capture, manifests and selector are archive entries identified below.

### Allocation and residency after the scene renders

Medians in bytes; signed heap changes are kept as differences, without interpreted ratios.

| Acq. | Phase        | Sampled allocation B → C (C/B)    | Heap after B → C (C/B)            | Signed retained delta B → C |
| ---- | ------------ | --------------------------------- | --------------------------------- | --------------------------- |
| A    | harness      | 1,217,368 → 1,256,400 (1.0321×)   | 20,897,912 → 21,099,592 (1.0097×) | 777,464 → 781,032           |
| B    | harness      | 1,234,920 → 1,232,504 (0.9980×)   | 20,917,888 → 21,096,840 (1.0086×) | 797,440 → 778,280           |
| A    | textures     | 7,912 → 7,224 (0.9130×)           | 20,789,512 → 20,991,392 (1.0097×) | -110,688 → -110,960         |
| B    | textures     | 7,064 → 8,352 (1.1823×)           | 20,806,664 → 20,990,824 (1.0089×) | -111,224 → -105,896         |
| A    | construct    | 35,722,840 → 33,405,768 (0.9351×) | 50,397,704 → 48,342,960 (0.9592×) | 29,610,480 → 27,346,816     |
| B    | construct    | 35,757,600 → 33,593,368 (0.9395×) | 50,413,504 → 48,334,416 (0.9588×) | 29,606,840 → 27,343,592     |
| A    | fixtureArray | 733,888 → 731,464 (0.9967×)       | 50,449,400 → 48,374,816 (0.9589×) | 54,168 → 36,608             |
| B    | fixtureArray | 710,904 → 712,680 (1.0025×)       | 50,448,440 → 48,374,200 (0.9589×) | 38,336 → 40,288             |
| A    | frame1       | 16,944,152 → 18,813,144 (1.1103×) | 57,825,312 → 58,195,480 (1.0064×) | 7,375,912 → 9,820,664       |
| B    | frame1       | 16,883,032 → 18,856,144 (1.1169×) | 57,825,160 → 58,184,128 (1.0062×) | 7,372,968 → 9,809,976       |
| A    | ramp         | 8,769,296 → 8,636,480 (0.9849×)   | 54,236,800 → 54,613,024 (1.0069×) | -3,592,808 → -3,590,448     |
| B    | ramp         | 8,674,672 → 8,681,584 (1.0008×)   | 54,232,088 → 54,610,496 (1.0070×) | -3,593,568 → -3,577,496     |
| A    | steadyWarmup | 7,889,928 → 7,897,264 (1.0009×)   | 54,495,008 → 54,879,072 (1.0070×) | 256,760 → 266,048           |
| B    | steadyWarmup | 7,791,128 → 7,773,816 (0.9978×)   | 54,496,160 → 54,867,304 (1.0068×) | 262,920 → 265,016           |
| A    | steady       | 1,912,816 → 1,884,680 (0.9853×)   | 54,425,720 → 54,816,904 (1.0072×) | -70,608 → -62,168           |
| B    | steady       | 1,894,224 → 1,901,656 (1.0039×)   | 54,423,672 → 54,818,584 (1.0073×) | -72,488 → -56,928           |

Raw repeats for the construction/first-frame tradeoff, mature heap, and aggregate sampled traffic:

| Acq. | Cell                        | Baseline repeats                     | Candidate repeats                    |     C/B |
| ---- | --------------------------- | ------------------------------------ | ------------------------------------ | ------: |
| A    | construct/allocBytes        | 35,815,080 / 35,722,840 / 35,705,920 | 33,405,768 / 33,285,784 / 33,561,576 | 0.9351× |
| B    | construct/allocBytes        | 35,820,136 / 35,731,184 / 35,757,600 | 33,593,368 / 33,540,664 / 33,616,944 | 0.9395× |
| A    | construct/retainedBytes     | 29,605,272 / 29,619,368 / 29,610,480 | 27,354,328 / 27,343,664 / 27,346,816 |       — |
| B    | construct/retainedBytes     | 29,605,728 / 29,606,840 / 29,607,048 | 27,343,592 / 27,344,968 / 27,342,000 |       — |
| A    | frame1/allocBytes           | 16,944,152 / 16,998,680 / 16,917,480 | 18,813,144 / 18,804,456 / 18,981,560 | 1.1103× |
| B    | frame1/allocBytes           | 16,883,032 / 16,841,568 / 17,183,376 | 18,856,144 / 18,786,104 / 18,873,304 | 1.1169× |
| A    | frame1/retainedBytes        | 7,375,912 / 7,381,904 / 7,372,040    | 9,809,416 / 9,820,736 / 9,820,664    |       — |
| B    | frame1/retainedBytes        | 7,372,632 / 7,380,056 / 7,372,968    | 9,813,288 / 9,809,928 / 9,809,976    |       — |
| A    | steady/heapAfterBytes       | 54,422,896 / 54,425,720 / 54,429,480 | 54,802,520 / 54,816,904 / 54,826,328 | 1.0072× |
| B    | steady/heapAfterBytes       | 54,423,144 / 54,423,672 / 54,426,072 | 54,809,632 / 54,818,584 / 54,823,552 | 1.0073× |
| A    | summary/bootstrapBytes      | 63,473,808 / 63,502,376 / 63,243,648 | 62,948,664 / 62,739,408 / 63,016,080 | 0.9917× |
| B    | summary/bootstrapBytes      | 63,301,888 / 63,211,616 / 63,610,200 | 63,072,384 / 62,960,504 / 63,166,208 | 0.9964× |
| A    | summary/steadyBytesPerFrame | 19,128.16 / 18,615.6 / 19,236.96     | 18,846.8 / 18,747.2 / 19,033.52      | 0.9853× |
| B    | summary/steadyBytesPerFrame | 18,884.16 / 18,942.24 / 18,962.56    | 18,372.64 / 19,093.52 / 19,016.56    | 1.0039× |

Construction sampled allocation falls by about 2.32 MB in A and 2.16 MB in B, and construction retained-heap delta falls by about **2.26 MB** in both. First-frame sampled allocation rises by about **1.87 MB / 1.97 MB**, and its retained-heap delta rises by about **2.44 MB**. Lazy Bounds Rectangle creation directly moves that work from construction to first materialization; the measured phase shifts are consistent with that mechanism, without claiming exact byte attribution to one callsite.

After steady rendering, heap residency is **54,425,720→54,816,904 bytes in A** and **54,423,672→54,818,584 bytes in B**: approximately **+391 / +395 KB**, or **+0.72% / +0.73%**. The dormant-Sprite reduction is therefore not an 8% reduction in a fully rendered scene. Aggregate bootstrap sampled traffic decreases only 0.83% and 0.36%; steady sampled bytes/frame changes from −1.47% to +0.39%. Both cost shifts and the small total change are reported.

All eight allocation-mode phases retain `heapAfterBytes`, signed `retainedBytes`, sampled `allocBytes`, RSS, heap capacity, and profiler-on duration. `peakHeapBytes` is the existing implementation's `heapTotal` sample at phase end, **not** a continuous peak. Signed heap deltas receive absolute differences rather than interpreted ratios, and profiler-on durations are excluded from clean CPU comparisons. Texture allocation in B increases 7,064→8,352 sampled bytes (+18.2%, only 1,288 bytes), reversing A; fixture-array and ramp sampled changes in B are under 0.3%. These small auxiliary values are retained in the complete memory inventory, with no causal allocation-count claim.

## Adverse timing inventory requiring explicit attention

The following table includes every **valid clean timing median/p95/p99** whose median-of-runs C/B is at least 1.20 in either campaign, plus adverse bootstrap phase durations. The 20% marker is an editorial attention threshold, not a significance test, acceptance gate, or exclusion from the raw evidence. Every smaller adverse ratio, mean, minimum, maximum, and counter remains in the complete CSV/JSON; no favorable counterpart replaces it. Campaign A collection is omitted here only because it is explicitly invalidated above.

| Acq. | Family / cell                                                          | Statistic | Baseline median [range], ms   | Candidate median [range], ms   |     C/B |
| ---- | ---------------------------------------------------------------------- | --------- | ----------------------------- | ------------------------------ | ------: |
| A    | bootstrap-cpu / `construct`                                            | ms        | 65.6 [61.5, 78.8]             | 92 [89.2, 135.5]               | 1.4024× |
| A    | bootstrap-cpu / `ramp`                                                 | ms        | 96 [83.9, 121.7]              | 116.6 [85, 154.7]              | 1.2146× |
| A    | material-keys / `material-keys-16-blend-change-per-read`               | p95Ms     | 1.514762 [1.452749, 1.582295] | 2.097601 [1.782946, 3.785834]  | 1.3848× |
| A    | material-keys / `material-keys-16-blend-change-per-read`               | p99Ms     | 1.743407 [1.635835, 1.801334] | 2.973025 [2.906169, 11.165578] | 1.7053× |
| A    | material-keys / `material-keys-256-blend-change-per-read`              | p95Ms     | 1.708695 [1.704017, 2.135357] | 2.200575 [1.892732, 2.963175]  | 1.2879× |
| A    | material-keys / `material-keys-256-blend-change-per-read`              | p99Ms     | 2.55203 [2.048366, 4.606351]  | 3.344589 [2.284633, 4.189322]  | 1.3106× |
| A    | scene-graph / `affine-shear-bounds-2k`                                 | p99Ms     | 1.812742 [1.78586, 4.510777]  | 2.77425 [1.135231, 3.150096]   | 1.5304× |
| A    | scene-graph / `affine-translation-bounds-2k`                           | p99Ms     | 1.808976 [1.674493, 1.941075] | 2.4825 [1.670057, 3.447504]    | 1.3723× |
| A    | scene-graph / `bounds-cache-1k-nodes`                                  | p99Ms     | 1.202552 [1.057804, 2.188587] | 1.45372 [0.603469, 2.743304]   | 1.2089× |
| A    | scene-graph / `deep-tree-invalidation-11k`                             | p99Ms     | 0.020111 [0.004617, 0.028363] | 0.031787 [0.024677, 0.077046]  | 1.5806× |
| A    | scene-graph / `parent-motion-world-bounds-retained-2k`                 | p99Ms     | 1.93797 [1.863989, 6.407063]  | 3.418281 [3.355285, 3.724652]  | 1.7638× |
| A    | scene-graph / `sprite-construction-destruction-512`                    | p95Ms     | 1.764839 [1.762365, 3.075605] | 3.28498 [1.607613, 4.005555]   | 1.8613× |
| A    | scene-graph / `sprite-construction-destruction-512`                    | p99Ms     | 2.316341 [2.270843, 4.687423] | 5.682983 [2.2165, 12.117868]   | 2.4534× |
| A    | scene-graph / `zindex-churn-1k`                                        | medianMs  | 0.023576 [0.022989, 0.023766] | 0.031913 [0.02378, 0.04012]    | 1.3536× |
| A    | scene-graph / `zindex-churn-1k`                                        | p99Ms     | 0.131318 [0.129786, 0.247743] | 0.206941 [0.166141, 0.3451]    | 1.5759× |
| B    | bootstrap-cpu / `steady`                                               | ms        | 9.6 [3.1, 9.9]                | 13.7 [8.5, 18.9]               | 1.4271× |
| B    | bootstrap-cpu / `steadyWarmup`                                         | ms        | 36.6 [33.6, 42.2]             | 57.4 [22.8, 59.5]              | 1.5683× |
| B    | collect-phase / `collect-1000-mixed-clean-build`                       | p95Ms     | 0.847158 [0.700626, 1.283183] | 1.029903 [0.982892, 1.135571]  | 1.2157× |
| B    | collect-phase / `collect-1000-mixed-clean-transformWrite`              | medianMs  | 0.033034 [0.031371, 0.042842] | 0.040996 [0.036827, 0.042108]  | 1.2410× |
| B    | collect-phase / `collect-1000-mixed-clean-transformWrite`              | p95Ms     | 0.058423 [0.049695, 0.097928] | 0.07442 [0.069516, 0.088856]   | 1.2738× |
| B    | collect-phase / `collect-1000-mixed-clean-transformWrite`              | p99Ms     | 0.084994 [0.073819, 0.208636] | 0.116204 [0.096796, 0.133291]  | 1.3672× |
| B    | collect-phase / `collect-1000-mixed-derived-mutationAndPipelineTotal`  | p95Ms     | 0.981709 [0.788187, 1.366238] | 1.179427 [1.165567, 1.255431]  | 1.2014× |
| B    | collect-phase / `collect-1000-mixed-derived-pipelineTotal`             | p95Ms     | 0.953788 [0.773926, 1.35427]  | 1.158937 [1.146718, 1.238486]  | 1.2151× |
| B    | collect-phase / `collect-1000-mixed-derived-playOther`                 | p95Ms     | 0.053022 [0.048768, 0.083378] | 0.064476 [0.053785, 0.082273]  | 1.2160× |
| B    | collect-phase / `collect-1000-static-clean-build`                      | p95Ms     | 0.040761 [0.037576, 0.054883] | 0.083566 [0.067041, 0.101653]  | 2.0501× |
| B    | collect-phase / `collect-1000-static-clean-build`                      | p99Ms     | 0.063466 [0.058639, 0.08633]  | 0.197047 [0.108724, 0.273132]  | 3.1048× |
| B    | collect-phase / `collect-1000-static-clean-mutate`                     | p99Ms     | 0.000531 [0.00026, 0.001342]  | 0.001532 [0.00027, 0.001643]   | 2.8851× |
| B    | collect-phase / `collect-5000-mixed-clean-optimize`                    | p99Ms     | 0.10623 [0.087001, 0.178529]  | 0.132149 [0.103506, 0.15867]   | 1.2440× |
| B    | collect-phase / `collect-5000-mixed-derived-playOther`                 | p99Ms     | 0.103586 [0.094613, 0.104367] | 0.199381 [0.125408, 0.274544]  | 1.9248× |
| B    | collect-phase / `collect-5000-static-clean-optimize`                   | p95Ms     | 0.037446 [0.033951, 0.055263] | 0.052169 [0.035954, 0.05293]   | 1.3932× |
| B    | collect-phase / `collect-5000-static-clean-optimize`                   | p99Ms     | 0.074062 [0.066721, 0.134443] | 0.147122 [0.111047, 0.508567]  | 1.9865× |
| B    | collect-phase / `collect-5000-static-clean-play`                       | p99Ms     | 0.473203 [0.378351, 0.518091] | 0.634186 [0.522698, 1.375152]  | 1.3402× |
| B    | collect-phase / `collect-5000-static-clean-transformWrite`             | p99Ms     | 0.40458 [0.312352, 0.444168]  | 0.556971 [0.457169, 1.300779]  | 1.3767× |
| B    | collect-phase / `collect-5000-static-derived-mutationAndPipelineTotal` | p99Ms     | 0.597971 [0.506663, 0.634115] | 0.751032 [0.632543, 2.011171]  | 1.2560× |
| B    | collect-phase / `collect-5000-static-derived-pipelineTotal`            | p99Ms     | 0.597841 [0.506583, 0.633975] | 0.750902 [0.632413, 2.011031]  | 1.2560× |
| B    | collect-phase / `collect-5000-static-derived-playOther`                | p95Ms     | 0.083386 [0.074131, 0.107513] | 0.102174 [0.096844, 0.110776]  | 1.2253× |
| B    | material-keys / `material-keys-256-blend-change-per-read`              | p99Ms     | 2.80744 [2.503224, 3.780246]  | 4.852893 [2.674891, 4.966994]  | 1.7286× |
| B    | rendering / `camera-pan`                                               | p95Ms     | 0.587325 [0.531832, 0.711652] | 0.707476 [0.646454, 0.735198]  | 1.2046× |
| B    | scene-graph / `affine-translation-bounds-2k`                           | p99Ms     | 1.649686 [0.956161, 2.814511] | 2.067405 [1.001849, 4.483166]  | 1.2532× |
| B    | scene-graph / `bounds-cache-1k-nodes`                                  | p99Ms     | 1.348852 [1.023252, 1.352458] | 2.275819 [1.223704, 2.465214]  | 1.6872× |
| B    | scene-graph / `deep-tree-invalidation-11k`                             | p95Ms     | 0.000751 [0.000541, 0.001722] | 0.000921 [0.000641, 0.001783]  | 1.2264× |
| B    | scene-graph / `drawable-construction-destruction-512`                  | p99Ms     | 1.135221 [1.008119, 1.223133] | 2.327467 [1.122482, 4.292548]  | 2.0502× |
| B    | scene-graph / `zindex-churn-1k`                                        | p99Ms     | 0.153011 [0.134873, 0.51101]  | 0.206181 [0.20583, 0.227683]   | 1.3475× |

These rows fall into four qualified interpretations. Material-mutation median costs have a direct cache-miss mechanism, while their tails additionally vary. Sprite construction/destruction has persistent adverse medians but variable tails and additional correctness/lifecycle work; the independent profile does not assign a precise cost. Collection's 1k mixed subwindows and static 1k/5k tails are real measured adverse observations after the repair, without an isolated source hotspot. Other bounds, affine, retained-parent, z-index and renderer tails vary across repeats/acquisitions; their magnitude is retained, but they are not converted into a claim of changed matrix complexity or a proven host-only explanation. The tiny static mutation and deep-invalidation windows approach clock/JIT overhead and must be read with their absolute values.

## Native structural work and package isolation

The separate [camera/presentation report](views.md#canonical-composite-counter-attribution) attributes the canonical composite/200 WebGL2 counter change using actual native calls and identical final pixels. Steady work remains six draws. Texture binds change **31→33**, upload calls **5→3**, and uploaded buffer bytes **2,688→1,088**. Per-target promotion history avoids two 800-byte index-order uploads while retained transform/tint products add two bindings. This is a measured exchange of work, not an asserted latency win. The full RGBA framebuffer SHA-256 is identical in both arms. The diagnostic used SwiftShader and has its own intermediate runtime identity; it is not silently attributed to the later CPU head.

The same report records four stationary disjoint-view fixtures at 1k/10k sprites with identical draw/instance counts and fewer source selections/uploads. Four bounded captures trade initial capture work and memory for repeated reuse. The fixture does not establish a moving-camera speedup or measure its heap cost. Logical phases, backend invocations, encoder passes, submissions, and upload bytes are documented separately in the [renderer report](rendering.md); instrumentation repairs must not retroactively relabel historical incomplete counters.

The canonical `pnpm size --json` measurement at runtime `08eb9e9a7471c01d64dc4d581ba0a29d3fe4aa78` passed all seven **unchanged** minified-gzip budgets. The table also compares the independently built baseline; the budgets are fixed gates, not relative baseline limits:

| Package surface                  | Baseline bytes | Candidate bytes | Change | Unchanged budget |
| -------------------------------- | -------------: | --------------: | -----: | ---------------: |
| Full runtime                     |        491,154 |         498,374 | +7,220 |          700,000 |
| Skeleton                         |         12,554 |          12,555 |     +1 |           12,600 |
| Spine                            |          6,466 |           6,466 |      0 |            6,500 |
| Lighting                         |         44,155 |          44,155 |      0 |           44,200 |
| Lightmap without cascades        |         22,089 |          22,083 |     −6 |           22,090 |
| Forward lighting without tracing |          5,594 |           5,588 |     −6 |            5,600 |
| Debug                            |          4,875 |           4,892 |    +17 |            5,000 |

The full-runtime increase is **1.47%**, a real foundation cost. A few compressed bytes in optional subsets do not establish an architectural optimization. The narrow lighting budgets remain narrow; none was raised. The [source architecture audit](architecture.md) records that no production spatial math, renderer, or advanced spatial material was inserted into ordinary 2D consumers; bundle size alone cannot establish that dependency property. Installed-consumer and package-surface checks are separate from these size numbers and are recorded in the qualification evidence.

## Reproduction and evidence retention

Use the existing canonical commands in independently installed/built worktrees. Copy the exact benchmark harness closure to the baseline without transplanting production files; retain each file hash, source/build stamp, command, status and raw output. Run serially, in the recorded alternating arm order, three repeats. These commands state the selected workloads rather than creating a separate measurement framework:

```bash
pnpm perf scene-graph
pnpm perf rendering
pnpm perf collect-phase

for type in Bounds Bounds:materialized SceneNode Container Sprite; do
  pnpm perf renderers:instance-cost --type "$type" --n 20000
done

for cell in 'sprite/1000 static' 'sprite/1000 moving' 'deep-hierarchy/1000 d16 1%' 'mesh/1000' 'filter/container-cached 1000'; do
  pnpm perf renderers:alloc:cell --id "$cell" --windows 1 --frames 200
done

pnpm perf renderers:bootstrap:cell --count 10000 --cpu
pnpm perf renderers:bootstrap:cell --count 10000

# Candidate only; do not substitute another baseline workload.
pnpm perf renderers:instance-cost --type Sprite:transform --n 20000
```

The actual orchestration expands these through `node --import tsx scripts/perf.ts`; its manifest records the exact arguments. It checkpoints the full plan before execution, records pending/timeout/error attempts, stops on failure, and never overwrites an existing acquisition directory. POSIX failure cleanup tracks the entire owned process group independently of leader exit; any incomplete cleanup remains explicit. The parser verifies exact workload/sample inventories, all file hashes, every required metric, and unchanged identities. Missing/incomplete evidence suppresses all ratios rather than dropping cells. Its source-only cleanup review and synthetic parser tests are not a physical process-lifetime or hardware qualification claim.

The accompanying review archive preserves these entries by name; publication/download links belong to the final qualification record once the archive is attached:

| Archive entry                              | Required contents                                                                                                                           |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `matched-cpu-final/`                       | Campaign A manifest, every run's stdout/stderr/raw JSON/Markdown, original analysis JSON/CSV/summary, including invalidated collection rows |
| `matched-cpu-corrected/`                   | Campaign B's complete independent 93-run evidence and 689-cell analysis                                                                     |
| `perf-regression/`                         | Exact-source instrumentation probes and baseline/candidate restoration evidence; original acquisition/analyzer scripts under `old-harness/` |
| `final-review/bootstrap-profile/`          | Preserved loader-only first attribution attempt, outputs, manifest and validity note                                                        |
| `final-review/bootstrap-profile-threaded/` | Corrected main/worker profiles, identity manifest, `sample-analysis.json`, independent `REVIEW.md`                                          |
| `qualification/`                           | Exact-runtime size results, matched-size record, installed/public-surface qualification and handoff records                                 |

The full analysis JSON contains original parsed payloads and references to every raw array; CSV retains all repeats, medians, ranges, adverse ratios and comparison exclusions. The two campaign analyzers report 689 cells each, not a filtered favorable subset. Their original identities are:

| SHA-256 fingerprint        | Campaign A                                                         | Campaign B                                                         |
| -------------------------- | ------------------------------------------------------------------ | ------------------------------------------------------------------ |
| Collection benchmark       | `7de36d4d9ca4761ecf466aec8ba27e9c90cdb1850f3aa1df1dcc051302d3718a` | `e6a9d58afeee0ffd91430d9fb56ac1af54763098ea8acea13aa8c1b1ee1de8fa` |
| Collection profiler helper | Absent                                                             | `12a662fece3da67c5448db5ea81dc178062c9615358ffc5753f0e56ff81cbbcd` |
| Acquisition script         | `fa4b28692c338ec3074aedbd5ca8c1a79d61cdb4b39a822cece02136119a439c` | `8e198eccc08feb7dff3e50d82952577ff66b69aac2142fb182a3d8ae5caec0a1` |
| Analyzer                   | `edd229583532e27d41e5630dea23dcce560ea06c6e8af193c5e8d3109da79617` | `a8ab1b6c6918033fef59c3ca4dcbeda74ec553b64e2b39061bfc87b31744146b` |

Remaining qualification includes representative physical browser/GPU performance, broader large-population workloads, GC/event-loop distributions, real allocation callsites for the small steady differences, and maintainer acceptance of the measured API/memory/latency tradeoffs. The canonical hardware campaign supplies those next steps without treating these software CPU measurements or native screenshots as physical qualification.
