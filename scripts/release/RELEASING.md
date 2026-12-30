# Releasing ExoJS

## Start a release

From a reviewed candidate on `main` with green CI, run once.

```sh
gh workflow run release.yml --ref main -f publish=true
```

Omit `-f publish=true` for a read-only rehearsal through package and site verification. Only the protected **release** job reads private draft receipts during CI, creates the release tag or publishes. Never use artifacts from the public repository's ordinary CI as private evidence storage. For an independently versioned package add `-f independent_package=@codexo/exojs-cli` with its exact [matrix name](lockstep-packages.ts). That path uses its own version and never publishes the lockstep set or site.

## Getting a candidate ready

1. **Ordinary fixes and docs** follow normal branch review. CI selects the affected lanes, verifies reusable outputs and runs remaining checks. Use `pnpm bench` for optional research. Neither a release dispatch nor a hardware run is part of an ordinary change.
2. **Version cut**. Review and commit `pnpm release:changelog --write`, then `pnpm release candidate X.Y.Z`. Resolve peer blockers. Review the version changes and bring the candidate to `next`. Wait for green CI. Use full **CI** on the candidate if a necessary build has expired.
3. **Hardware**. For a new version, changed production executable or changed measurement inputs, use a clean full checkout of the qualified candidate on the [measurement host](../../packages/exojs-bench/docs/release-benchmark.md). Install with `pnpm install --frozen-lockfile --ignore-scripts`. In an authorized hardware window run `pnpm release measure --acquire`. Only add `--stage` with explicit permission for raw receipts to be uploaded to a repository-writer-visible draft. It selects the CI build, resumes compatible cells, stages verified raw files in the separate `benchmark-evidence-vX.Y.Z` draft (visible only to repository writers; never publish that draft) and writes the compact result. Review and commit only `packages/exojs-bench/results/release.json`. Keep the local receipts until publication. Promote through normal branch review. Compatible docs, tests and site changes can retain the measurement. No CI ID, hash or ZIP transfer is needed.
4. **Approval**. Start the workflow above. Inspect the prepared manifest, package checks, Stable gallery and draft evidence. Approve the single **release** environment request. The job checks the reviewed manifest digest, private draft identity, raw receipts, committed result, harness and packed Core before tagging. Before tagging and npm publication it refuses any existing public-release draft with an unapproved attachment. It publishes the same tarballs in order, verifies npm integrity and completes the GitHub Release only when its assets exactly match the public allowlist and verified digests. It never publishes or downloads raw receipts from the public release draft. The separate evidence draft remains available for retries; the train cannot publish it. After successful registry and GitHub release verification, retain the original local receipts and have the maintainer remove the separate draft if no further retry is needed. Draft state, identity and receipts are checked around transfers; GitHub does not provide an atomic transfer-and-visibility check. A privileged writer could manually alter or publish a draft between checks, so restrict writer access and never use this storage if writer visibility is not acceptable. Pages automatically combines published Stable and qualifying Next, checks size and compares live routes with the upload.

## Recovery and setup

- Use **Re-run failed jobs** on the original run. Retry the same measurement command after interruption. Never regenerate artifacts under an existing tag. Identical registry versions and assets are skipped. Conflicts require the original bytes or a new patch release. A new protected attempt can require a fresh approval.
- A failed composition leaves the live site alone. A route mismatch after deployment needs investigation and a retry of the Pages job. Retain the last verified Pages snapshot for recovery. Keep `VERSIONED_PAGES_ENABLED=true` for history from v0.23.0. Earlier releases remain on GitHub.
- Configure **release** for `main`, one required maintainer reviewer, no administrator bypass and no wait timer. A sole maintainer must be able to approve their own dispatch. Keep **github-pages** restricted to the publisher without a separate human review. Register each [npm trusted publisher](https://docs.npmjs.com/trusted-publishers/) for `Exoridus/ExoJS`, `release.yml`, environment `release`, direct publish. Verify with `npm trust list <name>`. New npm names need initial registration. No npm token or dist-tag permission is required.
