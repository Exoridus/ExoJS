# Versioned web platform

## Boundaries and rollout

The existing Astro and React application remains the authoritative website. Stable and Next continue to be assembled from independently verified site artifacts. Application assets, runtime code and browser storage must not be treated as interchangeable merely because their filenames match. Ordinary production Pages and release workflows are unchanged.

The version store is a separate, static content contract. The first migration exposes an explicitly read-only release reader, not a historically executable second Playground. It is intentionally opt-in through a dry-run composer. A historical application archive is accepted only with its original verified build manifest and original application base. Moving a build made for `/ExoJS/` into a version directory does not make its embedded links or runtime base correct. Rebuild historical applications at their exact version base or recover a trusted version-base artifact before enabling historical execution.

| Route                   | Contract                                                           |
| ----------------------- | ------------------------------------------------------------------ |
| `/ExoJS/`               | Existing stable application, unchanged                             |
| `/ExoJS/latest/`        | Static aliases to known stable pages; query and fragment retained  |
| `/ExoJS/vX.Y.Z/`        | Immutable release source identity; read-only reader in the dry run |
| `/ExoJS/next/`          | Independently built development application                        |
| `/ExoJS/pr/NUMBER/SHA/` | Reserved immutable preview build base; not published               |

There is no server rewrite or npm runtime fetch. Unknown versions and missing content do not resolve to a different engine. Existing static pages keep their metadata, member anchors and native browser navigation. Release reader routes have a noindex policy until complete rendered guides and runtime compatibility are qualified.

## Content contract

`site/src/lib/version-content.ts` defines the validated schema. A schema-versioned registry records the stable and development aliases and the exact source SHA of each version. Every manifest independently enumerates logical paths, kinds, full SHA-256 digests and byte lengths. The store writes immutable `blobs/<sha256>` and verifies the bytes before consumption. Exact version identity and artifact integrity are distinct; a SHA-256 proves content integrity, not the authenticity of a release. The reader uses the Web Crypto digest on fetched resources. A release manifest cannot be replaced with a different revision. Retention and garbage collection use the complete live manifest set, with dry-run garbage collection by default.

Profiles differentiate complete authoring `source` snapshots, lightweight online `reader` snapshots, and verified `application` snapshots. Reader projection excludes large media/assets and never executes source modules. Content equality is byte equality, not name equality. There are no incremental patch chains. Logical path and stable catalog IDs are used for changed, removed and added resources; renames require an explicit catalog identity migration if a path changes. Source and reader manifests must be generated and retained separately.

### Examples, guides, API and search

- The source snapshot takes tracked content directly from the selected Git tree, including `examples/examples.json`, source modules, assets and media. Example keys use the original catalog source paths, and no new identifier is inferred for historical renames. The production Playground stays on its qualified runtime. Runtime compatibility policy requires package version and source identity, or a legacy verified stable tag alias. It does not silently upgrade existing projects.
- Existing source-region extraction remains authoritative. The snapshot separately records each guide's source-region bindings, extracts from the exact selected Git tree, and fails on missing source or malformed region. Unchanged prose and snippet bytes deduplicate independently. The release reader currently presents the original guide source and extracted snippets, not rendered MDX. Existing Astro guide validation continues to run.
- The current application retains every generated static TypeDoc symbol page for SEO, accessibility and deep linking. A subsystem JSON index is generated once for both locales; each page loads navigation data on demand with a server-rendered current-symbol fallback. Signature styling is scoped to the signature component without repeated per-token attributes. Member anchors support overloads. The archive index separately references the lossless generated symbol records and renders the selected record on demand. No browser TypeScript compiler or TypeDoc analysis is needed.
- The source search index links logical content identities to versioned routes. Search scopes selected release, latest stable and all archived versions. Revision grouping and availability are explicit. The existing production Pagefind search stays version-local; connecting its global search UI to the archive scope is a future activation requirement. Search index files are deduplicated as whole resources, not individual records.

## Reproducible migration

From the repository root with the historical tags available:

```sh
node scripts/pages/versioned/source-snapshot.ts /path/to/empty-source-store v0.21.0 $(git rev-parse HEAD) v0.20.0
node scripts/pages/versioned/measure.ts /path/to/stable /path/to/next /path/to/artifact.zip
node scripts/pages/versioned/static-platform.ts /path/to/verified-composed-channels /path/to/source-store /path/to/empty-output
node --import tsx site/scripts/version-platform-e2e.ts /path/to/output /path/to/evidence chromium /usr/bin/chromium
```

Use the actual latest verified release tag in place of `v0.21.0` once the next release has landed. Source migration must fail rather than synthesize missing source contracts. Recover the exact generated source/artifacts from the corresponding release workflow, verify release provenance and hashes, and rebuild with its locked dependencies when required. Never substitute modern data for a historical tag.

The composer preserves verified Stable and Next tree bytes, creates the reader and aliases separately, refuses unsafe input and refuses output above the existing Pages budget. It is a dry-run tool, not a publishing command. Preserve the existing publishing manifest and rollback mechanism. Activation requires complete version-base artifacts, a first-class release catalog, linked versioned global search, storage/SEO review, deployment integration and exact-head qualification. Do not copy a partial output from a failed dry run into a deployment.

## Preview lifecycle

`preview-deploy.yml` is an intentionally non-publishing manual workflow. GitHub must register it on the default branch before dispatch is available. The trusted default-branch workflow checks actual repository administrator/maintainer permissions for both triggering and original actors, restricts the target to an open same-repository PR and freezes its SHA. Build jobs check out that SHA with read-only permissions and without persisted credentials. The preview build has an explicit local-test manifest and a commit-specific base. The existing privileged publisher rejects local-test artifacts. A separate trusted verification job rechecks eligibility and workflow/artifact identity, archive digest, manifest, exact source and base, expiration and tree safety without executing the artifact. The ledger model provides bounded retention, explicit removal, stale-request rejection and immutable commit paths. It is not connected to a privileged publisher.

The workflow never deploys even on success. A successful dry run is a build-verified artifact, not proof of full PR qualification. Before activation, require a trusted exact-head verdict, a separate publishing workflow/environment with approved credentials, serialized compare-and-swap composition and rollback, and a separate preview origin for executable applications. Same-origin executable PR previews can access origin storage and register service workers; a URL prefix is not an origin security boundary. Do not publish untrusted PR/fork code on the production origin. No comment-triggered workflow is installed.

## Distribution

`projectCompactDistribution` is a local experimental projection of a verified full-release tree into an SDK containing the original npm archive bytes, runtime vendor files, examples, licensing, release manifest and checksums. It excludes the built website and writes a projection manifest. It is not an activated release artifact and must be qualified with installed consumers and license/provenance checks before proposing a public name or compatibility change. Existing release ZIP and packages are retained. Offline docs can separately ship an immutable version content store; ExoPack/desktop/CLI remain independent assignments.

## Measured baseline

Tracked baseline files: `site/` 49,213,304 bytes (2,942 files), generated API JSON 23,492,849 bytes (1,865 files), guides 1,078,399 bytes (75 files), and `examples/` 52,197,281 bytes (670 files, including 1,832,953 bytes of JS/TS). The deployed Pagefind index measured 7,137,895 bytes, example modules 3,113,150 bytes, media 22,297,735 bytes, runtime vendor `exojs` 39,626,175 bytes, runtime package archives 45,257,700 bytes and demo assets 35,093,784 bytes.

The reproducible baseline used the qualified integration tree (source SHA `647838f4ade3628ca14c1d5e41c55bd73b2aed2b`), stable configuration and fixed build timestamp. Uncompressed site tree was 467,256,106 bytes including the build manifest, 13,403 files; 4,411 HTML pages. English and German API directories accounted for roughly 265 MB. The initial navigation optimization alone reduced the stable tree to 387,152,646 bytes, 13,426 files, retaining the 4,411 HTML pages and Pagefind's 2,180 indexed pages. The extra subsystem JSON indexes totaled 101,095 bytes. Build wall time was about 95 seconds before and 89 seconds after in the same cloud environment; these are single runs, not statistically significant performance claims.

Real source tags `v0.20.0`, `v0.21.0` and the development baseline gave 245,371,123 logical resource bytes and 105,588,465 unique payload bytes across 4,248 blobs, before manifest overhead (57.0% deduplication). This is not a reduction in browser transfer or compressed release ZIP size. The verified v0.21.0 stable site artifact measured 462,693,554 payload bytes and its compressed artifact was 171,708,433 bytes. The exact historical runtime build was not reproduced in the offline package cache; the source contract is not an executable runtime claim.
