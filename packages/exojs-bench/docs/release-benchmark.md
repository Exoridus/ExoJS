# Release benchmark evidence

Check the downloaded ZIP's SHA-256 against the qualified run, extract it at the root of a clean checkout of the exact build revision, then run `node scripts/ci/build-artifact.ts verify-ci`. This checks the Linux x64 build provenance, Node version, package manager, lockfile, Git identity and complete file inventory on the measurement host. Use `verify` for builds produced on the local platform and architecture.

Measure the production ESM tree downloaded from qualified CI in a clean checkout of its build revision. The release contract uses the representative rendering and physics workloads listed in `RELEASE_SCENARIOS` in the planner, at primary loads and three independent repetitions. Rendering covers both physical backends where supported. Extended stress, feature tests, calibration arms, capture and profiling are separate runs.

Inspect existing coverage with `pnpm bench --qualify=<bundle>/benchmark.json`. Use `pnpm bench --complete=<bundle>/benchmark.json --dry-run` to see the outstanding cells. Remove `--dry-run` only during an authorized hardware window. Compatible observations are reused by the existing cell identity and validated receipts. Unfavorable budget results and unsupported combinations remain visible. Release timing requires a supported, monitored physical NVIDIA GPU and identified Chromium build.

Use `pnpm release record <bundle>/benchmark.json` to regenerate the compact versioned result. The raw bundle retains per-run samples, load telemetry, logs and receipts. See the [release procedure](../../../scripts/release/RELEASING.md) for review and publication.
