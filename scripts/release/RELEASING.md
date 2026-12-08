# Releasing ExoJS

The coordinated release publishes the lockstep packages at one shared version via the two-stage, build-once pipeline (`scripts/release/`). The package set is defined once in `scripts/release/lockstep-packages.ts`, which every release script derives from, and is deliberately not repeated here: a second list in prose falls behind the first package added to the first one.

## Normal release

`main` always reflects the last released version; `next` is where feature and fix PRs land between releases (see `CONTRIBUTING.md`). Feature PRs merge without version bumps and never touch `CHANGELOG.md` (`lint:changelog` refuses a branch that does).

Three commands carry the release; everything else is a push or a wait:

| Command                              | Changes                                                           | Role                                                                                         |
| ------------------------------------ | ----------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `pnpm release:plan [--version X]`    | nothing                                                           | What the release of X writes, publishes and still needs, and where a started release stands. |
| `pnpm release:preflight --version X` | nothing outside a disposable worktree                             | Qualifies the projected release before the cut.                                              |
| `pnpm release:cut --version X`       | the manifests, changelog and parity claim; one commit and one tag | Writes exactly the qualified projection and tags it.                                         |

1. **Plan.** On `next` (or `main` after the merge), `pnpm release:plan --version x.y.z` lists the packages and peer ranges the cut will write, the legacy shims it keeps or publishes, the publish order, the registry state of every package, the evidence that exists and the blockers. An independent package whose engine peer excludes the new version, a name that needs `release:bootstrap`, stale parity evidence and a missing preflight all show up here, before any version changes. Resolve the blockers it names; it exits non-zero while any remain.

2. **Fill the changelog.** `pnpm release:changelog --write` assembles the `## [Unreleased]` section from the squash commits since the last tag - the Conventional Commits type files the entry under a heading and the subject becomes the line, linked to its pull request. Review the wording and commit it on `main`. (`release:cut` does this itself when entries are missing, and then stops for the review.) A hand-written entry that already names a pull request is kept and never duplicated.

3. **Merge `next` into `main`.** Fast-forward if `main` has taken no patch commits since the last release; otherwise a regular merge commit:

   ```sh
   git switch main && git pull
   git merge --ff-only next || git merge next   # ff-only first, merge commit if that fails
   ```

4. **Preflight.** `pnpm release:preflight --version x.y.z` checks the claim head out into a disposable worktree below the system temporary directory, installs from the lockfile, writes and commits the cut's projection there, and runs the release qualification against the projected tree: lockstep, matrix and shim gates; the release build; pack, attw and consumer smoke; the publish stage as a dry run; the external consumers with the legacy shims; the `release-dist` suites; export and declaration checks; publint; the scaffolder; and the single-package path of every independent package as a dry run. Every tarball a release would hand to npm is inspected for `workspace:` and similar specifiers and for engine peers that exclude the new Core. `--site` adds the production site build and the Full ZIP. Failed steps print their last output and keep a full log; the worktree is removed afterwards (`--keep` keeps it for diagnosis). The report is written below the Git common directory, so a preflight from any linked worktree serves the cut on `main`. Nothing in the original working tree, its branches, its tags or the registry changes. Projected builds clear inherited CI revision variables and resolve their own detached projection commit. Installs disable lifecycle scripts; the normal build provides tooling without changing shared Git hooks. An unchanged, clean claim head with the same projection, host and Node version reuses a complete passing report; `--fresh` requests a new qualification. A package-only report never substitutes for `--site`. Every attempt is retained next to the atomically replaced current report; missing, duplicated, failed or skipped required steps cannot qualify a cut. Independent packages are already built by the shared build step and their package dry runs reuse those outputs.

5. **Record parity** if the plan calls it stale: `pnpm test:parity && pnpm test:parity:firefox`, then commit `test/rendering/parity/evidence.json`. Commits that touch only `CHANGELOG.md` or the parity evidence do not invalidate a preflight or a parity measurement, so steps 2, 4 and 5 can happen in any order.

6. **Cut, locally on `main`:**

   ```bash
   pnpm release:cut --version x.y.z
   ```

   The cut refuses a dirty tree, an existing tag, a missing changelog section, stale parity evidence, any blocking finding of the projection, and a missing or failed preflight - or one that qualified another commit or other manifests than the ones it is about to write. It then dates the changelog, writes the projection (lockstep versions, extension peers, the shims `planShimCut` sets), runs `verify:lockstep` and `verify:release-matrix`, commits and creates the annotated tag.

   For v0.22 and later, use [`pnpm bench`](../../packages/exojs-bench/README.md) on the finished local tag after all selected candidates have landed. Only this final executable campaign is mandatory. Optional candidate measurements before the cut cannot qualify the version bump or a rebuilt artifact. Keep the raw evidence and promote the reviewed profile separately; including the profile in the measured commit would change its identity. The release and Pages workflows do not run or promote hardware measurements on shared CI hosts.

7. **Push, then wait for the verdict, then push the tag:**

   ```bash
   pnpm build                                   # dist must carry the new version for the pre-push hook
   git push origin main
   git push origin refs/tags/vx.y.z             # once CI's verdict on the bump commit is green
   ```

   The pre-push hook runs `scripts/ci/trust.ts` on the tag: the tagged commit carries the package.json version, sits on `main` and has a green `verdict` check. The `Release` workflow requires the exact repository CI workflow, a successful push to `main` at the tag SHA and a successful `verdict` job from that same run attempt, instead of re-running CI, then builds the **tag commit** once, packs, hashes, attw- and consumer-checks the tarballs. For v0.22+, publication stops before any npm write until the approved final-runtime benchmark assets are available as described below. Once those assets qualify, the workflow publishes to `latest` via OIDC in publish order and publishes the GitHub release with the Full ZIP, retaining the benchmark assets. Its run summary lists every package's publish result.

8. **Follow it with `pnpm release:plan`.** After the cut the command reports the release of the current version: whether the tag is on origin, the Release run, which packages are on the registry with which integrity, the GitHub release and its assets, the Pages deployment, and whether `next` contains the release. It names the next action - a re-run, the fast-forward of `next`, the independent packages to publish - and nothing else.

9. **Fast-forward `next` past the release commit**, so `next`'s next feature PR diffs against the released state:

   ```sh
   git switch next && git pull
   git merge --ff-only main
   git push
   ```

The workflow builds and attests the **tag commit**. For a retry, dispatch the Release workflow with both `--ref` and `tag` set to the release tag. Fixes to release scripts or the workflow must be part of the qualified commit before its first publication.

### Pull requests

A pull request that changes the release tooling or a manifest it packs runs the `release` lane, which packs the build job's `dist` with `release:prepare --skip-zip` and prints `release:plan --check`: the projections of the next patch and minor cut. The check fails only on errors that are wrong whatever happens before the cut; what a future cut will require is reported, not failed. The full projected qualification stays with `release:preflight`, once per release candidate rather than once per pull request.

## Recovering an interrupted release

npm publishes one package at a time; a coordinated release is never atomic. `release:publish` therefore resumes rather than restarts: it re-hashes the prepared tarballs against the manifest and reads every required version and integrity before the first write. A known conflict or unreadable later package stops the invocation before an earlier missing package is published. A version already on the registry is skipped only when its `dist.integrity` equals the prepared tarball's. Registry checks cannot be disabled for real publication. A race or registry failure after this precheck still stops the ordered publication and preserves the original error for an explicit retry. `pnpm release:plan` shows which state a release is in and the command that continues it.

| Failure                                                  | State                                              | Recovery                                                                                                                                                                                                                                                                               |
| -------------------------------------------------------- | -------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `trust` fails (no green verdict yet)                     | nothing built or published                         | Wait for CI on `main`, then `gh run rerun <id> --failed`.                                                                                                                                                                                                                              |
| final benchmark assets are missing or invalid            | prepared npm tarballs retained; nothing published  | Complete and review the final executable evidence, upload the approved assets to the draft release, and re-run only the failed publish job. The same prepared npm artifacts are re-hashed and reused. No acquisition runs in the workflow.                                             |
| `prepare` fails, or the run fails to start               | nothing published                                  | Fix the cause on `main`. The workflow builds and attests the tag commit, so the fix needs a new cut: delete the unpublished tag (`git tag -d vx.y.z`, `git push origin :refs/tags/vx.y.z`) only after `release:plan` confirms no package is published, then preflight and cut again.   |
| `publish` fails part-way (network, registry, permission) | a prefix of the publish order is on npm            | `gh run rerun <id> --failed`. The re-run reuses the prepared artifact of the same run, verifies the published versions byte for byte and publishes the rest. A permission or authentication failure names the Trusted Publisher setting to check; never substitute a long-lived token. |
| `publish` reports `conflict`                             | the registry holds different bytes under a version | Do not prepare new artifacts for that version. Publish the remaining packages from the artifacts of the run that published it, or release the next patch version.                                                                                                                      |
| GitHub release creation fails                            | every package is on npm                            | `gh run rerun <id> --failed`; the publish step skips the identical versions and the release step runs again.                                                                                                                                                                           |
| Deploy Pages fails                                       | the release is complete on npm and GitHub          | Re-run the Deploy Pages run; it ships the Stable site artifact the Release run uploaded.                                                                                                                                                                                               |
| A second dispatch for the same tag                       | -                                                  | Runs are serialised per tag; the second waits for the first and then finds every identical version already published.                                                                                                                                                                  |

To retry by hand, dispatch the Release workflow from the tag itself so npm attests the built commit: `gh workflow run release.yml --ref vx.y.z -f tag=vx.y.z`.

## Adding a NEW package to the lockstep set (do this BEFORE its first release)

npm Trusted Publishing (OIDC) **cannot publish a package that does not yet exist** on the registry ([npm/cli#8544](https://github.com/npm/cli/issues/8544)). If a new extension package is part of a release, the coordinated publish will abort the first time it reaches that package. Bootstrap it ahead of time instead:

1. As soon as `@codexo/exojs-<new>` exists in the monorepo, publish it once with the bootstrap command. It builds, packs and publishes that one package **without** `--provenance` (there is no trusted publisher to attest against yet), refuses a name that is already on the registry, and is a dry-run until `--execute`:

   ```bash
   npm login                                                    # granular token, publish scope
   pnpm release:bootstrap @codexo/exojs-<new>                   # dry-run
   pnpm release:bootstrap @codexo/exojs-<new> --execute
   ```

2. **Immediately** create its Trusted Publisher config on npmjs.com:
   - Repository `Exoridus/ExoJS`, workflow `release.yml`, no environment.
   - Enable the **publish** action (OIDC publishes directly to `latest` — no dist-tag promotion step).
3. Ensure its `package.json` has a `repository` field with the monorepo `directory` subpath — `npm publish --provenance` refuses to build the SLSA attestation without it. `verify:release-matrix` enforces this.
4. Add the new package as a **single entry** in `scripts/release/lockstep-packages.ts` — the source of truth that `cut.ts`, `manifest.ts`, `prepare.ts`, `run.ts`, the `verify-*` gates and the external-consumer smoke all derive from. Then mirror it in the two places that cannot import that TS module: add its directory to `RUNTIME_PACKAGES` in `scripts/ci/select-lanes.ts`, and add its `--filter` to the build step in `.github/workflows/ci.yml`, the `package` lane in `scripts/ci/lanes.ts` and the build step in `release.yml` (`verify:release-matrix` enforces the `release.yml` build lines, so a forgotten one fails CI rather than silently skipping the package).

From then on every publish (including the new package's first real release) flows through OIDC with provenance, with no manual step during the release itself.

## Packages off the lockstep line

Packages listed in `INDEPENDENT_PACKAGES` in `scripts/release/lockstep-packages.ts` are published on their own version lines. They are build, lint, CLI, or content packages whose versions do not describe compatibility with one engine release. Publish each bumped version using the Release workflow with the qualified `tag` and its npm name as `independent_package`. For example:

```bash
pnpm release:publish-independent @codexo/exojs-build
gh workflow run release.yml --ref v0.21.0 -f tag=v0.21.0 -f independent_package=@codexo/exojs-build
```

The first command is a local dry run. The workflow publishes through npm Trusted Publishing with provenance. The helper accepts existing independent packages and skips already published versions. For a new name, use `release:bootstrap` and then configure its Trusted Publisher on npm. Wait for the coordinated release to finish, then dispatch and verify one independent package at a time. Publish `@codexo/exojs-cli` after both `@codexo/exojs-build` and `create-exo-app` are available at the versions referenced by the CLI tarball.

## Legacy shims

The seven runtime packages that moved into Core as subpaths in v0.20 (`@codexo/exojs-tilemap`, `-particles`, `-audio-fx`, `-physics`, `-tilemap-physics`, `-lighting`, `-pathfinding`) keep their npm names as forwarders under `packages/legacy/`. Each file of those packages is generated from `LEGACY_SHIMS` in `scripts/release/lockstep-packages.ts` by `pnpm legacy-shims:generate`, and `pnpm legacy-shims:check` (in the `sync` gate group) fails when one drifts. Every binding a shim exports is the object its Core subpath exports, and its only peer is `@codexo/exojs` on the 0.20 line.

A shim is not republished on every release. `release:cut` sets a shim to the release version only when the cut opens the 0.20 line or the shim's forwarders differ from the ones tagged under its current version; otherwise the shim keeps its version, and `release:prepare` neither packs nor publishes it. No cut moves a shim onto another line.

The registry steps of a release, including the deprecation of exactly the shim versions it publishes, are printed by a dry run that never touches the registry:

```bash
pnpm release:registry-plan --version 0.20.0   # writes .release/registry-plan.{json,txt}
```

The plan refuses ranges, wildcards, tags, releases before the 0.20 line and shim versions off it, and it has no unpublish action. `release:publish` does not deprecate anything; the deprecations in the plan are a separate, explicitly authorised step after the published versions passed their consumer checks.

## Independent package recovery and diagnostics

`release:publish-independent` has the same integrity rule as the coordinated publisher: an existing version is accepted only when its registry `dist.integrity` matches the packed tarball. Different bytes are a conflict; unavailable registry metadata is unknown and stops publication. The command reports npm's actual error and recovery category. A dry run is labelled as a dry run and never claims a completed registry publication. The internal preflight package check may skip the existing-version comparison only with a dry run, because an engine cut does not advance independent version lines. Real publication cannot use that shortcut.

Failed publish jobs preserve the command logs as a diagnostic artifact for 14 days. The job summary names the package, stage and recovery. Only the release command logs are uploaded; npm configuration and authentication files are excluded. If an older failure retained only a debug-log filename and no artifact, its npm error cannot be reconstructed; collect a new authorized attempt before changing external publisher settings.

## Pages capacity and recovery

The Pages composer verifies the Stable and Next manifests and forecasts their exact combined unpacked size before copying the tree. The 750 MB warning and 900 MB refusal budgets remain unchanged. The forecast includes both manifests and `channels.json`; its size must equal the composed tree's measured size. `pages-size` artifacts retain per-channel totals, the largest sections and identical cross-channel bytes for 14 days, including budget failures. Identical content is measured as an optimization opportunity and remains accessible in both channels. A rejected candidate never uploads or replaces the last successful deployment.

Treat compressed artifact size and unpacked publication size separately. Both supported documentation channels, their source identities, previews and assets remain intact. Fix excessive generated markup or asset duplication in a new qualified candidate and let the existing channel selector retry composition; do not raise the budget or discard a supported channel to recover a deployment.

## Reusing benchmark evidence

`release:plan` discovers compatible canonical `benchmark.json` sessions under `packages/exojs-bench/.runs/`. `--benchmark-evidence PATH` selects a particular bundle and makes a failed qualification a blocking finding. The plan calls the benchmark system's existing reader and validator, checks the selected release version, executable revision and Git tree, and reports missing mandatory cells. A separate harness revision is shown explicitly. Report validation never launches a browser or acquires new measurements. Use `pnpm bench --qualify=PATH` to inspect coverage and `pnpm bench --complete=PATH` only when explicitly choosing to acquire the missing mandatory cells.

A preflight may also receive `--benchmark-evidence PATH` to validate the existing candidate-source executable. Its report records the evidence digest, and the cut revalidates that exact evidence if supplied. Candidate evidence is optional; the existing parity and package-preflight cut gates remain mandatory. A version bump creates a new executable identity, so candidate-source measurements are never relabelled as measurements of the final release tag. Requiring both identities would force two incompatible mandatory campaigns. The one mandatory campaign for v0.22+ measures the final tagged production ESM; the post-cut plan checks that exact revision and version.

Package preflight and its dry publication remain runnable without physical hardware. Their report explicitly says that the projected package build is not qualified for real publication. `release:publish --execute` revalidates the final session with the canonical benchmark reader, requires the real tag to identify the prepared revision, verifies every prepared npm tarball's manifest digest, and compares the measured executable fingerprint with the actual production modules unpacked from the Core tarball. Matching source labels alone are insufficient. This requires the unified benchmark implementation; an unavailable validator blocks publication. The v0.21 release policy and published tags are unchanged.

`release:prepare` already tests the current packages as external consumers. The later preflight consumer step reuses its exact hashed Core tarball for the additional legacy-shim checks, including rejection of an incompatible current Core and successful installation against the shim's published peer line. It does not repeat the current-package suite. The standalone `pnpm verify:external-consumers` still performs its complete coverage.

### Approving final-runtime evidence for publication

The existing GitHub release asset mechanism carries reviewed evidence. It does not require another acquisition command or storage service. The approved portable session directory must contain `benchmark.json` at its root and all referenced raw result and load files below it. Validate it with `pnpm bench --qualify=PATH`. If coverage is incomplete, only an explicit `pnpm bench --complete=PATH` acquires missing cells; release commands never do so.

After the physical measurement and maintainer review, create the two fixed assets outside the session directory. This example uses a POSIX shell and a `tar` implementation supporting ustar:

```sh
mkdir -p .release/approved-benchmark
tar --format=ustar -czf .release/approved-benchmark/benchmark-evidence-v0.22.0.tar.gz -C /path/to/final-session .
(cd .release/approved-benchmark && sha256sum benchmark-evidence-v0.22.0.tar.gz > benchmark-evidence-v0.22.0.sha256)
```

The archive must contain only regular files and directories: no links, devices, duplicate paths or traversal. Extraction is bounded to 256 MiB compressed, 1 GiB unpacked and 50,000 entries. The original measurements remain in their session directory and in the reviewed assets; failed or contaminated attempts must remain part of the evidence. A larger bundle requires a reviewed capacity adjustment, never dropping raw evidence to evade the bound.

Uploading these two assets is an explicit maintainer approval step. If the tag has no GitHub release yet, create a **draft** after approval. Upload to that draft and retry the original failed publish job while its seven-day prepared artifact is still available:

```sh
gh release create v0.22.0 --draft --verify-tag --title 'ExoJS v0.22.0' --notes 'Approved final-runtime benchmark evidence; publication pending.'
gh release upload v0.22.0 .release/approved-benchmark/benchmark-evidence-v0.22.0.tar.gz .release/approved-benchmark/benchmark-evidence-v0.22.0.sha256
gh run rerun <original-release-run-id> --failed
```

Use the existing draft instead of creating another when one already exists. Do not overwrite approved assets or rewrite a published tag. A missing asset, partial download, digest mismatch, malformed archive, unqualified session or mismatching prepared executable stops before npm writes. Downloads use the current repository's GitHub authorization, never an arbitrary URL. The workflow retains approved assets when it publishes the draft and can resume partial npm publication using the same prepared tarballs and integrity checks.

For a locally reviewed bundle, the existing command also accepts `pnpm release:publish --benchmark-evidence /path/to/final-session/benchmark.json`; it is a dry run unless `--execute` is explicitly added. Real publication retains the existing maintainer approval and npm Trusted Publisher authorization requirements. No workflow in this repository acquires physical GPU evidence, and no approved final-runtime bundle is supplied by a package rehearsal.
