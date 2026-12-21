# Independent ExoPack production review

Review date: 2026-12-15. Reviewed implementation commit: `e2e5772788b1fbed6a534b582ec148edd9c84620`, tree `24a6deed213992dd6284b6b22087bbc9ce4fd3e9`, based on `647838f4ade3628ca14c1d5e41c55bd73b2aed2b`.

**Result: no unresolved finding in the reviewed scope.** Three independently reproduced correctness defects were corrected by the implementation owners, reviewed again, and exercised through freshly built ESM artifacts. The reviewer did not author the production corrections. This review permits continuing the required qualification; it is not merge authorization or a release qualification claim.

The [machine-readable review](../../scripts/qualification/results/exopack/review.json) records the before/after observations, reviewed source hashes, artifact identities, environment and limitations. The [overall qualification report](exopack-qualification.md) owns installed consumers, browser results, performance and remaining integration gates.

## Scope and findings

The review traced the format and allocation boundaries, index authentication, block verification and decryption, nonce reservations, incremental reuse, Loader resolution and ownership, HTTP range/version binding, cooking-cache publication, reconstruction and extraction. It also inspected the associated adversarial and regression fixtures. This was a bounded risk-based review, not an exhaustive audit of every repository module.

| Finding                                  | Independent observation before correction                                                                                                                                             | Correction and repeated result                                                                                                                                                                                                                                                                                                             |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| P2: key acquisition cancellation         | With one scheduler slot, cancelling a protected read while its key provider remained unresolved rejected the caller but left `activeReads` at 1. A later public read could not start. | [AssetPack](../../src/assets/pack/AssetPack.ts) now races the provider through its existing cancellation-aware waiter. The fresh artifact reports zero active/pending reads after cancellation, loads the public 16-byte asset, and handles a subsequent provider rejection without an unhandled rejection.                                |
| P2: cancelled mount blocked later mounts | Unmounting a pack with stalled metadata returned `true`, but the cancelled mount and a subsequent available pack remained pending until the original metadata arrived.                | [Mount registration](../../src/assets/assetPackMounts.ts) now cancels its own open waiter through a private controller. The next pack mounts before stalled metadata is released. Another Loader can still complete its mount using the borrowed pack; the source signal is not aborted.                                                   |
| P2: JSON cooking changed numeric values  | The optional processor changed `{"negativeZero":-0,"large":1e400}` into `{"negativeZero":0,"large":null}`.                                                                            | [JSON processor version 2](../../packages/exojs-build/src/assetProcessors.ts) validates syntax and UTF-8, then removes only insignificant whitespace outside quoted strings. Original numeric/string tokens and source bytes remain intact; malformed syntax and invalid UTF-8 reject. The version change invalidates old cooking recipes. |

The repeated probes imported the actual freshly built `dist/esm` and build-package ESM modules. They did not import production TypeScript sources. They use 1000 ms completion deadlines; the earlier failing observations used 100 ms deadlines. Those bounds detect stalled promises and are not latency measurements. All three repeated probes passed.

The corrective regression tests additionally cover a retained shared key waiter, late provider failure, another Loader borrowing a pending pack and Loader destruction during opening. The separate named suites are [acquisition lifecycle](../../test/assets/exopack-acquisition.test.ts), [Loader integration](../../test/assets/exopack-loader.test.ts) and [cooking/publication](../../packages/exojs-build/test/asset-pipeline.test.ts).

## Boundaries verified by inspection

The header and both index readers bound lengths and safe integer conversion before interpreting tables. Index authenticity comes from caller-provisioned trusted keys. Received or cached blocks are checked against their stored hash, then authenticated before decompression and delivery. The decoded hash is also checked; full asset reads and tooling verification check the composed asset hash.

Incremental reuse authenticates previous blocks and complete reused asset compositions. Key, domain and compression compatibility govern reuse; relocation does not remove authenticated context. Reconstruction verifies staged content before activation. Extraction exposes the actual cooked representation, stages output and rejects traversal, portable-name collisions and symlink ancestors.

Loader resource identities remain separate from the physical provider. Already owned resources survive unmounting, while explicitly captured acquisition providers do not silently become loose-file requests after an authentication failure. Mount cancellation now preserves the borrowed source's independent lifetime.

The [source contract](../../src/assets/pack/AssetPackSource.ts) explicitly requires prompt rejection on `AbortSignal` and cancellation of underlying I/O. A native adapter must satisfy that contract to preserve physical concurrency bounds. The runtime cannot stop work performed by an adapter that ignores cancellation. Key providers may independently share entitlement work; cancellation of the pack's waiter does not require that shared provider promise to finish.

The cooking-cache guide correctly identifies the local cache as trusted build infrastructure. Rehashing a blob detects damage; it does not authenticate an adversary who can replace both the recipe and blob. The review does not extend that trust model to unauthenticated remote compiler caches.

## Source and artifact identity

The 24 reviewed production-source files have aggregate SHA-256:

```text
5cb2e9221d44c2571768f2926672629903e198bc877be3b3d34c666669a0044f
```

The JSON report contains every path and its individual digest. The aggregate hashes sorted repository-relative UTF-8 paths, a NUL separator, exact file bytes and another NUL for each file. Artifact aggregates use the same repository-relative convention, including the `dist/esm` or build-package prefix; other benchmark reports may instead use paths relative to each artifact directory.

| Artifact set   | JavaScript files | SHA-256                                                            |
| -------------- | ---------------: | ------------------------------------------------------------------ |
| Runtime ESM    |            1,270 | `c4f39fa471c5ab69e9d4e17624f7a6268c72b40d4fb564b3fff8a9966366ad07` |
| Build-tool ESM |               34 | `e7078a7410bc8ab6e15dcfd52ef04c1f2f7ce6fbb426445acf21c23b6a201a4f` |

The core build source stamp, `844e2ca900e67784a3f52a6fcf6c72f85f9e6694`, matched the repository's source-hash calculation. Source and artifact digests were checked before and after the probes. The complete artifact hashes of the earlier failing probes were not captured; they must not be inferred from the passing candidate.

## Reproduction and limits

The production regressions can be rerun after ordinary dependency installation:

```sh
pnpm build:all
pnpm exec vitest run --project=exojs --project=exojs-build \
  test/assets/exopack-acquisition.test.ts \
  test/assets/exopack-loader.test.ts \
  packages/exojs-build/test/asset-pipeline.test.ts
```

The independent repeated probes ran on Node 24.24.0, Linux x64. The reviewer performed no broad test suite, browser or GPU campaign, publication, merge or release. This is not formal verification or cryptographic certification. Required CI on the final PR head, installed/browser qualification, human visual acceptance and reconciliation with the actual released v0.22 baseline remain separate gates.

## Qualification-only delta review

A subsequent read-only review covered the [installed-workflow CI job](../../.github/workflows/native-exopack.yml), [installed consumer harness](../../scripts/qualification/exopack-installed.ts), its browser fixture, fixture README and cooked KTX2. The observed head was `72e46ebf0e18b99c6608eba5b38c81fbf7e3c654`, including the bounded fixture-server change in the working tree. The five exact file hashes are recorded under `qualificationDeltaReview` in the JSON report. Their aggregate is `edae55e43cc8d7b7fe6f993f4a6bc8c3f986f25c7d8dd234a7d7e03a92ad407f`; the original 24 production-source identities remain unchanged.

No additional finding was identified. A content/API success now also requires actual screenshot evidence: each required production/cooked canvas region must contain at least 500 colored pixels. Missing regions, blank canvases, page errors or content failure produce a failed report and nonzero exit. This catches absent rendering; it is not a complete perceptual or quadrant-accuracy oracle.

The new workflow grants only `contents: read`, does not persist checkout credentials, checks out and verifies the PR head SHA, and uses the existing setup action to install the lockfile-selected Playwright Chromium. It runs both backends under Xvfb with `--headed` and the cooked fixture. There is no `continue-on-error` or replacement of existing gates. The always-run artifact upload preserves failures without changing the qualification step's result. Generated test keys and nonce state remain in the separate temporary consumer, outside the uploaded qualification directory.

The fixture server calculates its first ETag in 256 KiB streaming chunks and streams range responses. Its build output is immutable during the run; it is not the general production server. The 720-byte KTX2 fixture matches the `uastc-mips` hash in the existing independently validated KTX 4.4.2 result, and its source attribution matches the repository-authored four-quadrant PNG documentation.

This delta review executes no browser workflow and does not establish a CI pass or physical-GPU qualification. Those results remain separate final-head gates.

## Clean-checkout test configuration review

The first complete CI run exposed an absent test-only mapping for the public ExoPack subpath. CI bootstrap builds tooling but not Core. Independent read-only review confirms that the added `@codexo/exojs/exopack` mapping in the CLI test configuration matches the existing Vitest source alias and does not enter the production build or installed-consumer configurations. No strictness, diagnostics, inputs or tests are removed. The reviewed file digest is recorded separately in the machine-readable report; the previously reviewed production and harness hashes remain unchanged.

Root verification passes all nine typecheck commands, using the equivalent `node --import tsx` invocation where this host rejects the tsx CLI Unix socket. The CLI compiler program also passes while Core dist files are unavailable. These local results do not replace the main required verdict on the final published correction.

## Unsupported-host guard test review

A separate read-only review covers two test-only corrections over `f0afdd424c9e1058aa534d999cd9f7f07013aad4`. The previously conditional unsupported-host cases in [nonce allocation tests](../../packages/exojs-build/test/pack-nonce.test.ts) and [CLI project tests](../../packages/exojs-cli/test/assets-project.test.ts) now execute the real rejection paths on the Linux CI host. No unresolved finding was identified.

Each test temporarily sets `process.platform` to `win32` within a synchronous `try/finally`. The real `FileNonceSequence` constructor rejects before ledger initialization; `runAssetsKeygen` reaches that constructor before its first `await` and returns a rejected promise. Both tests restore the complete original property descriptor and assert equality before any asynchronous continuation. No concurrent test marker or changed worker configuration introduces overlapping execution while the spoofed value is installed.

The nonce test asserts that its working directory remains empty. The CLI test asserts that neither the key nor the ledger exists and that the directory remains empty. Existing Linux durability and protected-content tests remain intact. No skip budget, baseline or CI gate changes. This simulation qualifies the early unsupported-host guard, not Windows filesystem durability.

The implementation owner ran both named files: 27 passed, zero skipped, zero failures and zero errors (15 nonce tests and 12 CLI tests). The reviewer inspected the matching JUnit report, including both executed guard cases; its SHA-256 is `4d85a72bf0bf2891069e14d46bbb7441ecc4b3252968b33811aa3ef42b0dd85c`. The owner also reports passing test typechecks for both affected packages, scoped ESLint and a diff check. The reviewer did not rerun tests or builds.

The two reviewed test files have aggregate SHA-256 `3abd70083e54535b68cca34102351ce37463b80b243117e5dd346fcd602ef54e`. Individual before/after hashes and checks are recorded under `unsupportedHostGuardReview` in the machine-readable report. Independently recomputed hashes confirm all 24 reviewed production files retain aggregate `5cb2e9221d44c2571768f2926672629903e198bc877be3b3d34c666669a0044f`, and all five qualification harness files retain aggregate `edae55e43cc8d7b7fe6f993f4a6bc8c3f986f25c7d8dd234a7d7e03a92ad407f`. Required CI and verdict on the published correction remain separate gates.
