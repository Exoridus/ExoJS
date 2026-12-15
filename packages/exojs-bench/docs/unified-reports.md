# Reading unified benchmark evidence

`pnpm bench` writes `benchmark.json`, the versioned acquisition document, and derives `report.html`, `summary.md`, `observations.csv` and `analysis.json` from it. The HTML report is self-contained and works offline. Domain, engine, backend, instrumentation and text filters change the view; they never delete observations. A failed, contaminated or interrupted attempt stays visible alongside subsequent valid measurements.

Use `pnpm bench --report=<bundle>/benchmark.json` to regenerate the derived views. Adding `--baseline=<previous-bundle>/benchmark.json` produces `regression.json` and a version-comparison section in the HTML report. These paths consume existing evidence; they do not start acquisition. Keep the original result and load files beside `benchmark.json`: validation checks their recorded digests before treating the document as accepted evidence.

## Measurement boundaries

Each row describes one scenario, load, engine configuration, backend, instrumentation setting, lifecycle cycle and independent repetition. A scenario measured at several loads remains several rows. The scaling plot uses numeric load positions and only measured points. Missing observations break the curve. Lines do not predict unmeasured loads.

CPU distributions come from the original per-frame or per-step samples. A group summary takes the median of independent run medians and, separately, the median of run p95 and p99 values. It never concatenates the samples and calls the resulting percentile an independent-run estimate. Repeating a lifecycle cycle does not create another independent experiment. A tail percentile based on a short window is a coarse order statistic.

A summary requires one completed observation per planned repetition with compatible executable, host, browser, device, dependency and sampling identities. Conflicting or duplicated completed observations leave the pooled summary unavailable; every original row stays visible. Failed attempts remain in the evidence but do not invalidate an otherwise compatible successful replacement. Physics reports disclose steps per timing sample: those distributions describe batch-averaged step costs when more than one step was timed together.

Rendering update and submission timing appear only when that instrumentation recorded them. GPU execution requires the recorded hardware-timer source: WebGL2 elapsed command-stream queries and WebGPU render-pass timestamps have different boundaries. rAF cadence and queue-completion observations never populate the GPU column. Physics has no GPU metric.

The evidence panel retains API counters, structural-counter units and JavaScript heap observations. GPU upload traffic means the observed API bytes; heap observations are estimates of JavaScript memory. Neither is a measurement of physical VRAM, and heap growth alone is not a leak verdict. Unsupported metrics say unavailable rather than showing zero.

## Comparison limits

Cross-engine and backend views require matching workload and sampling settings, compatible browser identity, successful observations and their numerical equivalence evidence. Rendering comparisons check the recorded viewport and mutation signature. Physics comparisons retain the fixed simulation timestep. Clock-limited or software-rendered observations remain diagnostic and do not receive a physical-hardware ratio. ExoJS-only workloads remain visible without an invented competitor.

The exploratory paired-run ratio is candidate CPU time divided by reference CPU time. The existing independent-run bootstrap and sign-test policy stays explicit; three runs alone do not establish a statistically directional result. No score averages heterogeneous scenarios or declares an overall winner.

Two separately acquired version campaigns are unpaired. Their comparison reports descriptive current/baseline ratios only when host, browser, actual device, runtime kind, harness, dependencies and observed workload semantics are compatible. Runtime executable differences are expected between engine revisions; different executable fingerprints under the same measured runtime revision and tree are rejected, independently of the harness commit. The comparison retains both campaigns' provenance and the attempt IDs selected for each cell. No paired significance or automatic regression gate is inferred from matching repetition indices.

Report generation recalculates evidence policy rather than trusting a stored qualification label. Policy validation of the document remains separate from verification of the original result, supervisor-receipt and load-log files. The GPU column discloses query coverage, including unresolved or invalid query frames.

## Website and historical evidence

The benchmark page consumes unified review documents from `results/unified/*.json`. It validates the schema and recomputes qualification policy rather than trusting a stored `qualified` string. A summary JSON alone cannot verify the referenced acquisition bundle, so the website explicitly keeps original-bundle integrity verification separate from the policy result.

Historical signed profiles remain under `results/*.json` and retain their original reader, signature rules, workloads and provenance. The unified reader does not convert an old profile into a current measurement. Publishing new evidence still requires review; generating a report never publishes a profile or changes a release tag.
