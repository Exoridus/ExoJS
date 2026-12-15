# Releasing ExoJS

Use `pnpm release` to prepare a candidate and record measurements. Use the **Release** workflow on `main` to assemble and publish it.

## Prepare and measure

1. Generate release notes with `pnpm release:changelog --write`, review and commit them, then run `pnpm release candidate X.Y.Z`. Resolve any independent-package peer blockers before applying the candidate. Review the version, peer-range and changelog changes and commit them. Bring the candidate to `next` through the usual reviewed PR.
2. Keep the ID of the green CI run on `next` that uploaded `dist`. For an explicit full check, dispatch **CI** on the candidate with `full_qualification=true`. Inspect the lane plan and use **Re-run failed jobs** for isolated failures. CI keeps the same build and evidence between attempts. Start a new run to reset qualification after changing inputs or when artifacts expire.
3. Download that run's `dist` into a clean checkout of its build revision on the measurement host. Use the [benchmark procedure](../../packages/exojs-bench/docs/release-benchmark.md). Run acquisition only in an authorized hardware window. Use `pnpm release record <bundle>/benchmark.json` to generate `packages/exojs-bench/results/release.json`. Review and commit the replacement. Preserve the raw bundle for verification.
4. Create a GitHub Release draft for the proposed `vX.Y.Z` and attach the qualified bundle as `benchmark-evidence-vX.Y.Z.tar.gz`, with `benchmark.json` at its root, and a `benchmark-evidence-vX.Y.Z.sha256` sidecar in `sha256sum` format. Keep the draft until the workflow publishes it. Bring the reviewed candidate with its result commit to `main`.

A candidate can reuse a green build if its tree differs only in the canonical result file or documentation. The build remains tied to its source revision and exact output hashes. Release qualification validates the raw receipt, checks the harness and lockfile, reproduces the committed summary and compares the executable fingerprint with the ESM modules in the prepared Core tarball. The website reads the canonical file from each release's source. Build provenance and the final tag identify their respective revisions.

## Publish and resume

Dispatch **Release** on `main` with `ci_run` set to the qualified production run ID. Leave `publish` off for a package and site dry run. For publication, set `publish=true` to request approval after the tarballs, benchmark, site and ZIP qualify. Review those artifacts before approving the `release` environment.

- Packaging and the site consume the CI production artifact. Benchmark qualification uses the packed Core tarball. A failed operation can be retried with `gh run rerun <release-run-id> --failed`. Earlier successful jobs and their artifacts stay available.
- Approval unlocks the job that creates the tag. Its annotation pins the prepared manifest hash. Publication retries verify the tag and manifest, skip byte-identical npm versions and GitHub assets, and continue the remaining steps. A conflict requires recovery with the original artifacts or a new release version.
- Inspect the workflow summary, npm integrity, GitHub Release assets and the Pages deployment. A completed publication exposes its verified site artifact to the Pages publisher. Advance `next` through the normal branch workflow once the release is available.

Configure the GitHub `release` environment for `main` with required maintainer reviewers and administrator bypass disabled. The publish job requires a recorded approval for that environment. Keep the npm Trusted Publisher workflow at `release.yml` and configure its environment as `release`. Initial publisher registration for a new npm name remains a separate maintainer operation. For packages on their own version lines, use the same release workflow and its `independent_package` input. The package matrix lives in [lockstep-packages.ts](lockstep-packages.ts).
