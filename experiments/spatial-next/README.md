# Spatial rendering research: corrected engineering handoff

This directory contains experimental native WebGL2/WebGPU spatial rendering and its reproducible diagnostics. It is not the production `/spatial` module.

Read [the reconciled engineering handoff](docs/REPORT.md) for the current conclusions, exact review corrections, source reuse boundaries and qualification procedure. The [original report](docs/archive/REPORT-2026-12-10.md) and [original overview](docs/archive/README-2026-12-10.md) are preserved as historical records. Their broad parity, zero-regression and Three.js speedup claims are superseded.

The corrected implementation includes a two-pass WebGL2 WBOIT fallback, complete instance-texture row padding, matched transparent geometry scale and qualification exit codes that fail after saving diagnostics. WBOIT remains an approximation. The original Core depth-clear defect now produces a failed diagnostic instead of a passing status.

```sh
pnpm install --frozen-lockfile
pnpm build:tooling
pnpm exec tsc --noEmit -p experiments/spatial-next/tsconfig.json
node --import tsx experiments/spatial-next/bench/math3d.test.ts
node --import tsx experiments/spatial-next/bench/qualificationStatus.test.ts
node --import tsx experiments/spatial-next/bench/run-suite.ts --mode correctness --software
```

Omit `--software` for physical GPU qualification. Use `--out-dir` to retain each acquisition separately. The runner records source hashes and actual adapter/browser information. See the handoff for benchmark and local RTX qualification commands and their remaining comparison limits.
