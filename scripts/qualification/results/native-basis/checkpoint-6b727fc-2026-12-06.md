# Qualification checkpoint 6b727fc - 6 December 2026

Clean commit `6b727fc35f78efff03a83954ef46dae3c38f45cd` passed the complete main CI, Windows, workflow lint and animation workflows on their first attempts. Its separate native capture job also passed. The new Playground delivery job **failed before Run on editor-input equality**, so the combined Native Basis rendering workflow remains failed. These outcomes are preserved independently; the capture pass does not qualify Playground delivery.

## Main CI and browser conformance

| Workflow      | Exact-head run                                                            | Result                                      |
| ------------- | ------------------------------------------------------------------------- | ------------------------------------------- |
| Main CI       | [47615616909](https://github.com/Exoridus/ExoJS/actions/runs/47615616909) | All 22 jobs passed, including final verdict |
| Windows       | [47615616924](https://github.com/Exoridus/ExoJS/actions/runs/47615616924) | Passed, attempt 1                           |
| Workflow lint | [47615616922](https://github.com/Exoridus/ExoJS/actions/runs/47615616922) | Passed, attempt 1                           |
| Animation     | [47615616912](https://github.com/Exoridus/ExoJS/actions/runs/47615616912) | Passed, attempt 1                           |

The [unchanged CI summary](ci-6b727fc-2026-12-06.summary.json) records **22,699 unit tests passed, 15 skipped and no failures**, including all twelve native security cases and all 66 Naga checks. Its 245 native-named cases and eleven existing Basis worker transport cases passed. Clean-checkout typecheck, sync and lint groups completed all nine, seven and twelve commands respectively. Chromium WebGL2, Firefox WebGL2 and Chromium WebGPU each passed all 89 native browser cases: **267 passed, no native skips**. Each browser cancelled during a partially processed 4096-square mip and recovered in the same worker. These instrumented observations are not latency distributions. Firefox WebGPU remains unavailable; recorded rendering adapters are software implementations.

## Successful native capture

The [native workflow](https://github.com/Exoridus/ExoJS/actions/runs/47615616951), attempt 1, contains successful capture job `145974966430` and failed Playground job `145974966656`.

| Capture profile    | Numerical records | Distinct selections |    PNGs |
| ------------------ | ----------------: | ------------------: | ------: |
| WebGL2 standard    |               621 |                 621 |      41 |
| WebGPU standard    |               621 |                 621 |      41 |
| WebGL2 1024-square |                72 |                  60 |      17 |
| WebGPU 1024-square |                72 |                  60 |      17 |
| Total              |         **1,386** |           **1,362** | **116** |

The [capture artifact](https://github.com/Exoridus/ExoJS/actions/runs/47615616951/artifacts/15973571802) is 34,693,546 bytes, SHA-256 `f0402d37ff9f64aad78b0e3afe26fb521b297a1260b28d6221f156c424cfbf74`. Its [independent validator report](rendering-6b727fc-2026-12-06.validation.raw.json) and [separate artifact review](rendering-6b727fc-2026-12-06.review.raw.json) are copied without modification. They confirm complete numerical populations, target storage, retained engine and both worker bytes, all 116 decoded PNGs, twenty viewport-restoration records and eight matching narrow screenshot pairs. The two reviews record 47,429 and 17,034 validation assertions respectively; these are artifact checks, not additional unit tests or GPU executions. SwiftShader observations do not establish physical-device or maintainer visual acceptance.

## Preserved Playground editor-input failure

The private distribution preparation passed through the normal package-script site build, six core audits, thirteen npm packages, six Playground project packages, the assembled Full ZIP and coordinated peer checks. Its report records 33 successful commands, clean start/finish identities at this commit and unchanged production fingerprints. Browser delivery then stopped at the exact editor-model assertion immediately preceding Run. Multiline `keyboard.insertText` produced accumulated leading indentation. The original strict assertion was not weakened.

The [failed artifact](https://github.com/Exoridus/ExoJS/actions/runs/47615616951/artifacts/15973930288) is 1,081,856 bytes, SHA-256 `8556d5a165fa26c5ca3794aef1dc769e026f4e2d7a974a3d7c68dbc183ed6ac6`. Its original 558,574-byte `native-basis-playground/report.json` remains failed and byte-preserved, SHA-256 `de5fcbd4e9796363cd153c5a34ba7cbcf400ac25785d69f633814cdd564b3a0b`. The [compact derived summary](playground-6b727fc-2026-12-06.summary.json) preserves the **exact unchanged error string**, source identities, successful preparation, screenshot hash and execution boundary. It retains the observed editor/compiler workers and worker declaration request separately from the zero texture-worker responses and zero export commands. No authored texture transcode, qualification GPU comparison, UI export or exported application build was reached.

The original error contains Node's truncated assertion diff; the failed checkpoint did **not** retain the complete actual editor model separately. The subsequent source-reviewed harness correction uses origin-scoped clipboard paste, keeps exact equality before Run and saves complete actual `editor-main.ts` bytes, length, SHA-256 and equality status even if that check fails. It changes no product editor configuration or texture runtime. This correction was not executed in the checkpoint documented here and cannot convert its failed result to success.

Both GitHub artifacts have recorded retention through 20 December 2026. This checkpoint deliberately commits compact evidence and hashes rather than screenshots, runtime bundles or the full failed browser report. [CHECKPOINT_6B727FC_SHA256SUMS](CHECKPOINT_6B727FC_SHA256SUMS) covers all five companion files. Production defaults, release eligibility and the outstanding physical-device and maintainer acceptance requirements are unchanged.
