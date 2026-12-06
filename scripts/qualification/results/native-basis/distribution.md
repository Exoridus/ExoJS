# Private native Full ZIP and Playground artifacts

The private native texture candidate passed the complete static Playground build and the existing Full ZIP assembler, compressor, extraction and integrity checks. All six inspected core copies contained the selected native texture workers. The production package manifest and complete root distribution remained byte-identical throughout the run.

[The canonical raw result](distribution-2026-12-06.raw.json) records 2026-12-06 04:49:23.182 to 04:53:58.894 UTC on Linux x64, Node 24.22.3, with process exit 0. [Post-run validation](distribution-2026-12-06.validation.json) independently recomputes source, archive and manifest identities from the completed artifacts. These timestamps describe artifact qualification, not a performance benchmark.

## Private qualification identity

The runner copied the previously audited `0.20.0-native-basis.0` candidate into an isolated directory and set only that copy's package version to the coordinated stable base, `0.20.0`. This exercises the existing adapters' unchanged `0.20.x` peer range. Core retains `private: true`; its runtime content hash is unchanged from the input candidate. No production manifest or release version was changed.

The archive is explicitly named `exojs-v0.20.0-native-private-qualification.zip`. Its root contains `README-PRIVATE-NATIVE-QUALIFICATION.md` and `native-basis-qualification.json`, which identify its unpublished status, original candidate version, peer-compatibility purpose and `publishable: false`. Both nested core packages carry the same private marker. The standard release manifest format is retained inside this clearly marked qualification artifact.

| Artifact                                                                  |       Bytes | SHA-256                                                            |
| ------------------------------------------------------------------------- | ----------: | ------------------------------------------------------------------ |
| Private Full ZIP                                                          | 199,783,814 | `bb5afd6a637b62f4e24f275d135f96c1b837b82f7b0d5d14bfbbc308feef6fbd` |
| Private coordinated core, identical in npm and Playground export archives |  10,032,855 | `48182c16f0a5ef3258778049bc04059a5d65a73caa225f19b3147d4370a797ac` |
| Built site manifest                                                       |   2,079,406 | `87db3a4f883d3378e256a673f9745fc97594ab23860720b38b991dfb042a75db` |
| Playground project-package manifest                                       |       1,606 | `b36481b38595474e66de2521e1c7851758b96b1194bb94cbb27dc8559d9e1914` |

The assembled and independently extracted trees contain **16,457 files and 526,053,058 bytes**, with identical content hash `1bd3ac97d5d9b629a37712a56e81e63aee58aad9fad52753dbc3b5539a1d6f5c`. The site manifest covers 11,530 files and 471,886,764 bytes, excluding the manifest itself. These are private artifact sizes, not a measured reduction against a production Full ZIP.

## Actual build and delivery checks

The runner built the real Tiled, Aseprite, LDtk and React adapters, `create-exo-app`, the project build tool and demo-media package. It then executed every declared site stage: distribution freshness, selected engine vendor sync, Monaco sync, example snapshot, API documentation, Astro, Pagefind and the final site manifest. The existing lockstep check and packer produced all **13 coordinated packages**, including the seven retired-package forwarding shims. The actual generated example sources, adapter distributions, media and complete static site were passed to `assembleFullReleaseTree` and `compressTree`; the existing forbidden-content scan remained enabled.

The ZIP was extracted before verification. Both its npm checksum manifest and all 16,456 entries in the added content checksum manifest passed. The assembled tree's separate content hash also covers that checksum file. The extracted site's files matched the built site manifest, allowing only the existing assembler's added server and README. Every digest and byte length in the six-package Playground export manifest matched its actual archive. The selected core archives in `npm/` and the Playground export were identical.

| Core copy audited                   | Files scanned | JavaScript files compared byte-for-byte |
| ----------------------------------- | ------------: | --------------------------------------: |
| Private coordinated-version input   |         4,099 |                                   1,020 |
| Actual built Playground vendor      |         4,100 |                                   1,019 |
| Extracted Full ZIP top-level vendor |         4,098 |                                   1,020 |
| Extracted Full ZIP site vendor      |         4,100 |                                   1,019 |
| Extracted npm core package          |         4,098 |                                   1,020 |
| Extracted Playground core package   |         4,098 |                                   1,020 |

Each audit rejects Basis WASM binaries and obsolete transcoder glue and applies the strict dependency/evaluation policy to both texture workers. Every copied runtime JavaScript file is compared with the selected candidate, including the flat bundle and ESM tree. All twelve worker checks matched SHA-256 `eb45cdae202a322740aaff7e6b0f388a0f85ad590dfd1f0cd718cd6f875e54bf`.

This policy covers the core texture-runtime copies. Other packed packages and third-party site assets receive integrity checking; the complete site is not claimed to contain no WASM of any kind. Core's unrelated optional WASM asset API also remains available.

An external temporary consumer installed the actual extracted core, Tiled, Aseprite and LDtk tarballs with `npm install --offline`, without a peer-dependency bypass, and imported all four packages successfully. React and the retired shims were built or packed according to their existing package recipes and included in the archive checks; this run does not add React application or retired-shim runtime tests.

## Vendor selection and source identity

The existing `EXOJS_PACKAGE_PATH` selection now reaches both served engine files and core's project-export packer. The five non-core export package locations remain unchanged. The earlier [packing control](scaffold.md#playground-project-package-selection) remains an immutable checkpoint from before the subsequent worker-directory fix; its recorded caller hash is not presented as the current source hash.

Flat site bundles resolve their automatic texture worker relative to `basis/ktx2.worker.js`. Vendor sync now copies the selected package's `basis` directory and includes that directory in managed cleanup. A current bundle requiring a missing worker fails explicitly. Older packages without a Basis runtime remain supported. Before selecting the native package, the canonical run executed actual default vendor sync and verified both ordinary worker copies and the reference WASM against root `dist`.

The qualification runner pins one captured source identity across vendor sync, site construction and export manifests. Start and finish HEAD, built and extracted site identities, extracted project-package identity and release-manifest revision all matched. The working tree was recorded as dirty at both endpoints: the source hashes, rather than a clean-commit claim, identify the tested runner and vendor changes. Post-run validation confirmed that those source files still matched the captured hashes and that the production manifest and distribution matched both their initial and final fingerprints.

## Reproduction and retained failures

Build the fresh private package using [the qualification guide](../../NATIVE_BASIS.md), then run from the repository root:

```sh
node --import tsx scripts/qualification/native-basis-distribution.ts
```

The default invokes the ordinary `pnpm site:build` command. In an environment where the `tsx` CLI cannot create its IPC socket, use the explicitly checked invocation mapping used for this result:

```sh
node --import tsx scripts/qualification/native-basis-distribution.ts --site-loader node-import
```

That mode still runs the original freshness, sync, API, Astro, Pagefind and manifest steps. It rejects changes to the declared recipe or relevant lifecycle hooks until the mapping is reviewed. Qualification also rejects the freshness-bypass environment variable and overlapping input/output directories. It retains per-command exit status and available log digests, cleans up only its external consumer, and records final cleanup or production-fingerprint failures.

The original aggregate command's [failed result](distribution-cli-ipc-2026-12-06.raw.json) and [launcher log](distribution-cli-ipc-2026-12-06.log) preserve the environment's `EPERM` socket error. A separate [discovery run](distribution-identity-discovery-2026-12-06.raw.json) completed archive checks under the earlier runner but subsequently failed [source-identity validation](distribution-identity-discovery-2026-12-06.validation.json): the built site and exported packages named different source revisions. Its original raw report is unchanged and **is not accepted as qualification**. The final runner pins and checks that identity before accepting the canonical run above.

[DISTRIBUTION_SHA256SUMS](DISTRIBUTION_SHA256SUMS) covers the unchanged raw reports, post-run validations and retained launcher log. The canonical runner source SHA-256 is `95300844b98b3e3fa2afd5e500eb75ccc6ae5129a4de0d5a22e6c45405c3920e`; narrow TypeScript, strict ESLint and formatting checks passed before execution.

## Remaining scope

This result closes real native Full ZIP construction, native-selected static Playground packaging, copied worker coverage, nested archive integrity and stable-version adapter peer installation for the private candidate. Browser interaction with that assembled Playground, downloading and running a project through its UI, and runtime rendering of that generated export were not performed by this run. The separate [generated application check](scaffold.md) covers an actual `create-exo-app` application and automatic Vite worker emission; rendering evidence is documented separately.

The deliberate stable-version private copy does not establish a public prerelease peer-dependency policy. No package was published, no site was deployed, and the ordinary production texture runtime remains the WASM reference pending review and acceptance.
