# Releasing ExoJS

The coordinated release publishes the lockstep packages at one shared version via the two-stage, build-once pipeline (`scripts/release/`). The package set is defined once in `scripts/release/lockstep-packages.ts`, which every release script derives from, and is deliberately not repeated here: a second list in prose falls behind the first package added to the first one.

## Normal release

`main` always reflects the last released version; `next` is where feature and fix PRs land between releases (see `CONTRIBUTING.md`). The version bump and git tag are created atomically by `release:cut`. This prevents the failure mode where a bump PR lands but the tag is never pushed (leaving an untagged version in the tree indefinitely).

1. **Land everything on `next`.** Feature PRs merge without version bumps — the packages stay at the previous version throughout development.

2. **Let the cut write the CHANGELOG.** Pull requests do not touch `CHANGELOG.md` (`lint:changelog` refuses a branch that does). `release:cut` assembles the `## [Unreleased]` section from the squash commits since the last tag - the Conventional Commits type files the entry under a heading and the subject becomes the line, linked to its pull request - writes it, and stops so you can review the wording; the pull request description is deliberately not copied in, because the changelog is the quick read and the pull request is where the detail lives; commit the result and run the cut again, which then dates the section and opens a fresh empty one. `pnpm release:changelog` previews the entries at any time; a hand-written entry that already names a pull request is kept and never duplicated.

3. **Merge `next` into `main`.** Fast-forward if `main` has taken no patch commits since the last release; otherwise a regular merge commit:

   ```sh
   git switch main && git pull
   git merge --ff-only next || git merge next   # ff-only first, merge commit if that fails
   ```

4. **Run `release:cut` locally, on `main`.** This bumps every lockstep `package.json` file and peer ranges, runs the lockstep and release-matrix gates, commits, and creates the annotated tag — all in one step:

   ```bash
   pnpm release:cut --version x.y.z
   ```

   The script verifies the CHANGELOG section exists, the tree is clean, and the tag does not yet exist before touching anything.

5. **Run the local dry-run** to catch pack/attw/consumer regressions before pushing:

   ```bash
   pnpm release:prepare --build --skip-zip
   ```

   For hardware qualification, use [`pnpm bench:release`](../../packages/exojs-bench/docs/release-benchmark.md) on the finished local tag after all selected candidates have landed. Keep the raw evidence and promote the reviewed profile separately; including the profile in the measured commit would change its identity. The release and Pages workflows do not run or promote hardware measurements on shared CI hosts.

6. **Push both the commit and the tag:**

   ```bash
   git push && git push origin refs/tags/vx.y.z
   ```

7. **Watch the CI.** The pre-push hook already ran `scripts/ci/trust.ts` on the tag: the tagged commit carries the package.json version, sits on `main` and has a green `verdict` check. The `Release` workflow repeats that check in its `trust` job instead of re-running CI, then checks out the **tag commit**, builds once, packs/hashes/attw/consumer-tests the tarballs, and publishes them directly to the `latest` dist-tag via OIDC in lockstep order (Core first, then the extensions). Every tarball is `attw`-checked; the offline consumer smoke covers all packages **except `@codexo/exojs-react`** (its `react`/`react-dom` peers are not resolvable in the offline throwaway project — it is still bumped and published). A GitHub release with the Full ZIP is created automatically.

8. **Confirm the release.** After CI completes, verify:

   ```bash
   npm view @codexo/exojs version           # should show x.y.z
   npm view @codexo/exojs-physics version   # should show x.y.z
   # repeat for every lockstep package
   ```

9. **Fast-forward `next` past the release commit**, so the version bump and parity-claim commits are on both lines and `next`'s next feature PR diffs against the released state, not against it plus an unmerged bump:

   ```sh
   git switch next && git pull
   git merge --ff-only main
   git push
   ```

The workflow builds and attests the **tag commit**. For a retry, dispatch the Release workflow with both `--ref` and `tag` set to the release tag. Fixes to release scripts or the workflow must be part of the qualified commit before its first publication.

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
