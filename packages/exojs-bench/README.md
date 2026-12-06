# @codexo/exojs-bench

The repository's rendering and physics comparison harness. This is development tooling, not a game-runtime dependency. It produces versioned measurements and provenance for the [benchmark site](https://exoridus.github.io/ExoJS/en/benchmarks/).

## What the results mean

Rendering scenarios measure CPU-side frame work in the harness's declared region. Structural counters describe submissions and resource operations where an adapter can observe them. Physics scenarios measure CPU time per simulation step. These instruments are not interchangeable with GPU execution time, display latency, memory use, or complete-game frame rate.

A scenario compares supported, equivalent work at its declared load. Unsupported cells are absent, not zero. The headline scenario order is fixed independently of the result. There is no overall score or engine winner.

## Set up and reproduce

Use [`pnpm bench:release`](docs/release-benchmark.md) for release qualification. It runs the existing reference and competitive plans against the production ESM build, records hardware and load evidence, and stages a release-specific profile for review. `--dry-run` prints the stages; `--smoke` checks the workflow without producing hardware evidence.

From the repository root:

```sh
pnpm bootstrap:dev
pnpm bench:reference --out run-1
pnpm bench:reference --out run-2
pnpm bench:reference --out run-3
```

Use the platform declaration required by your host, as described in the [results instructions](results/README.md). Each invocation is independent; three repetitions inside one warmed process are not the same acquisition procedure. Competitor libraries are devDependencies of the benchmark package and never reach the public runtime packages.

[Publish a machine profile](results/README.md) only after the required runs pass compatibility and provenance checks. Diagnostic runs with a narrowed workload are useful locally but do not become an unrestricted published profile merely by changing their filename.

## Results and the colour pipeline

Every profile in `results/` and both baselines were measured before the linear-light colour pipeline became the engine default, and they remain labelled by the engine version and timestamp in their provenance. They are preserved as evidence of the earlier pipeline and are not regenerated to reflect the current one. A colour-pipeline run is written to its own output directory and stays a diagnostic run until it has passed the same three-run acquisition as any profile. How its cost is split into deterministic counts, steady-state timing and estimated owned GPU bytes is described in [Measuring colour-pipeline cost](docs/harness.md#measuring-colour-pipeline-cost).

## Read before changing a comparison

The ExoJS competitive adapter now measures the working-target render **and** the real output transform (including final sRGB encoding) in each `renderFrame()`; older runs captured a direct-to-canvas path that omitted presentation. Their CPU/GPU timing and draw counters are **not comparable** to color-correct runs. Keep historical profiles and structural baselines as evidence, and requalify new runs with their engine commit, visual evidence, and measurement boundary rather than rewriting earlier results.

The additive `pnpm bench:competitive` command provides repeated raw-sample acquisitions, a seven-rate dirty-scene experiment, optional GPU/API profiling, long-run scene cycles and local JSON/CSV/Markdown/HTML reports. Read the [competitive methodology](docs/competitive-methodology.md) for commands, measurement boundaries and qualification limits, and the [architecture and historical review](docs/competitive-review.md) for existing work, open integration dependencies and past claims. These outputs remain diagnostic; the command does not publish a machine profile.

The [harness methodology](docs/harness.md) owns measurement regions, pooling, workload selection, fairness, and publication rules. The [adapter contract](src/rendering/adapters/README.md) owns how another rendering library joins the harness. The [results README](results/README.md) owns acquisition and profile provenance. The site reads their generated results; do not copy volatile ratios into unrelated documentation.

Counters can explain a plausible mechanism, but a draw-count difference alone does not prove the cause of a timing difference. Measure the proposed mechanism or identify it as an interpretation. A content hash detects inconsistent profile content; it is not an external attestation that a benchmark was run on the claimed hardware.

## Contributing

Typecheck and test a changed adapter or measurement rule before acquiring new results. CI validates the harness and its policies; shared CI timing is not substituted for the controlled reference measurements. Do not alter measured result data to make a prose claim or a regression gate pass.
