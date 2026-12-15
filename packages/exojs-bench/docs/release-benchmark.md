# Release benchmark evidence

Release qualification validates existing unified evidence. It does not start a parallel acquisition campaign.

```sh
pnpm bench --qualify=/absolute/path/benchmark.json
pnpm bench --complete=/absolute/path/benchmark.json --dry-run
pnpm bench --complete=/absolute/path/benchmark.json
```

The first command is read-only. The second reports missing mandatory work. The third is the explicit request to acquire it through the ordinary planner and runner. The regular production campaign's cells use the same 300-frame/90-frame rendering protocol, so compatible primary-load observations can contribute directly. The remaining independent repetitions, configurations and mandatory loads are additional cells, not repetitions triggered by historical command names.

The required plan covers the former reference and competitive workload union plus existing native probes. It requires three independent repetitions, both physical rendering backends, unchanged existing physics budgets, raw samples, successful required arms, identified dependency versions, correct renderer/clock/equivalence evidence and monitored production execution. Unfavorable budget exits remain recorded, but a completely failing engine/backend/repetition cannot qualify. Thin smoke runs, software renderers, source execution, capture and profiling passes cannot substitute for ordinary qualified timing.

Only one identifiable NVIDIA GPU currently has the required load-monitoring implementation. Other hardware can produce diagnostic evidence; its absence of supported monitoring is explicit. Idle thresholds and continuity checks are not weakened. Monitoring verifies coverage and device identity, not the absence of every competing external workload.

Preserve the complete bundle. The validator checks worker and supervisor envelope identities, result/receipt/load hashes, idle thresholds, telemetry continuity, worker coverage and GPU/driver consistency. The harness revision and measured executable revision/tree remain distinct. A corrected harness can measure an unchanged production executable when the source-content and executable checks agree; the published tag remains untouched.

A clean harness commit and a production build are required for monitored runs. Build once after selecting the runtime/harness, then keep the tree unchanged during acquisition. Release planning can consume an explicitly supplied evidence path. It must compare the measured executable against its selected release candidate and preserve the existing parity, preflight, review and publication boundaries.

The retired `bench:release` wrapper and its promotion command no longer exist. Validated unified data is staged for review through the ordinary repository workflow under `results/unified/`; raw bundles remain available to reviewers. Historical profiles retain their original schema and provenance. Nothing here automatically publishes a report or qualifies the original v0.21.0 harness using a later corrected harness identity.
