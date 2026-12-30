# Release benchmark evidence

Use a clean full checkout at the qualified candidate with the pinned Node and pnpm versions. Install with `pnpm install --frozen-lockfile --ignore-scripts`. Keep generated outputs out of this checkout. Authenticate `gh` for CI artifact reads and, when staging, draft asset writes. Use the supported physical NVIDIA host, load monitor and identified Chromium build.

- `pnpm release measure` finds successful integration CI, verifies the production archive and previews the plan. It never authorizes hardware acquisition.
- `pnpm release measure --acquire --stage` starts or resumes monitored acquisition during an authorized hardware window. It validates the receipts, uploads the bounded evidence archive and checksum to an unpublished draft and writes the compact result. The host retains the session under `.release/measurements/`. Retry the same command after interruption. Use `--stage` alone for an already qualified local session.
- The release plan uses `RELEASE_SCENARIOS` at primary loads and three independent repetitions, with both physical rendering backends where supported. Incompatible, missing or unqualified observations cannot stand in for required cells. Keep optional profiling, stress and calibration separate.

For diagnosis use `pnpm bench --qualify=<bundle>/benchmark.json` or `pnpm bench --complete=<bundle>/benchmark.json --dry-run`. Never edit receipts, replace conflicting draft assets or commit the raw bundle. Follow the [release procedure](../../../scripts/release/RELEASING.md) to review the compact result and publish.
