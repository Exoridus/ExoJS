# Releasing ExoJS

Use `pnpm release` to prepare a candidate and record measurements. Use the **Release** workflow on `main` to assemble and publish it.

## Prepare and measure

1. Generate release notes with `pnpm release:changelog --write`, review and commit them, then run `pnpm release candidate X.Y.Z`. Resolve any independent-package peer blockers before applying the candidate. Review the version, peer-range and changelog changes and commit them. Bring the candidate to `next` through the usual reviewed PR.
2. Keep the ID of the green CI run on `next` that uploaded `dist`. For an explicit full check, dispatch **CI** on the candidate with `full_qualification=true`. Inspect the lane plan and use **Re-run failed jobs** for isolated failures. CI keeps the same build and evidence between attempts. Start a new run to reset qualification after changing inputs or when artifacts expire.
3. Download that run's `dist` into a clean checkout of its build revision on the measurement host. Use the [benchmark procedure](../../packages/exojs-bench/docs/release-benchmark.md). Run acquisition only in an authorized hardware window. Use `pnpm release record <bundle>/benchmark.json` to generate `packages/exojs-bench/results/release.json`. Review and commit the replacement. Preserve the raw bundle for verification.
4. Create an empty public-target draft for `vX.Y.Z` and a separate writer-only draft for `benchmark-evidence-vX.Y.Z`. Attach **only to the evidence draft** the qualified bundle as `benchmark-evidence-vX.Y.Z.tar.gz`, with `benchmark.json` at its root, and a `benchmark-evidence-vX.Y.Z.sha256` sidecar in `sha256sum` format. Never publish the evidence draft. The workflow verifies the five public assets, deletes both qualified evidence IDs, checks both inventories again and publishes only the public target. Bring the reviewed candidate with its result commit to `main`.

A candidate can reuse a green build if its tree differs only in the canonical result file or documentation. The build remains tied to its source revision and exact output hashes. Release qualification validates the raw receipt, checks the harness and lockfile, reproduces the committed summary and compares the executable fingerprint with the ESM modules in the prepared Core tarball. The website reads the canonical file from each release's source. Build provenance and the final tag identify their respective revisions.

## Publish and resume

Dispatch **Release** on `main` with `ci_run` set to the qualified production run ID. Leave `publish` off for a package and site dry run. For publication, set `publish=true` to request approval after the tarballs, site and ZIP qualify. Review those artifacts and the raw benchmark evidence before approving the `release` environment. To check equivalence before approval, extract the `release-artifacts` workflow artifact to `.release/` in the exact release checkout and run `pnpm release qualify <bundle>/benchmark.json`.

- Packaging and the site consume the CI production artifact. After approval, the publish job reads the draft release evidence using its protected GitHub credential and verifies it against the committed data and the packed Core tarball before creating the tag. A failed operation can be retried with `gh run rerun <release-run-id> --failed`. Earlier successful jobs and their artifacts stay available. Before retrying, restore any missing evidence files from the same private bundle to the evidence draft only. Inspect conflicts manually. Even after publication, retries requalify both files and verify the complete public inventory without editing a published release.
- Approval unlocks the job that creates the tag. Its annotation pins the prepared manifest hash. Publication retries verify the tag and manifest, skip byte-identical npm versions and GitHub assets, and continue the remaining steps. A conflict requires recovery with the original artifacts or a new release version.
- Inspect the workflow summary, npm integrity, GitHub Release assets and the Pages deployment. A completed publication exposes its verified site artifact to the Pages publisher. Advance `next` through the normal branch workflow once the release is available.

## Publisher configuration

Configure the GitHub `release` environment for the `main` branch with a required maintainer reviewer, administrator bypass disabled and no wait timer. A sole maintainer must be able to approve a run they dispatched. The publish job requires a recorded approval for the environment.

In each affected package's npm settings, add a GitHub Actions Trusted Publisher for owner `Exoridus`, repository `ExoJS`, workflow filename `release.yml` and environment `release`. Allow direct `npm publish`. This workflow requires no `npm dist-tag` permission. From an authenticated npm session, use `npm trust list <name>` to verify each relationship. Initial registration for a new npm name is a separate maintainer operation. See the [npm trusted publishing fields](https://docs.npmjs.com/trusted-publishers/).

- Lockstep release: `@codexo/exojs`, `@codexo/exojs-tiled`, `@codexo/exojs-aseprite`, `@codexo/exojs-ldtk`, `@codexo/exojs-react`, `create-exo-app`.
- Independent releases via `independent_package`: `@codexo/exojs-build`, `@codexo/exojs-cli`, `@codexo/eslint-plugin-exojs`.
- Legacy forwarding packages require the same settings only when preparing a release on their supported version line. The package names and roles live in [lockstep-packages.ts](lockstep-packages.ts).
