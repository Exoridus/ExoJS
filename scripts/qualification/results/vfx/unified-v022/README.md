# Unified native VFX v0.22 qualification

This directory contains compact evidence for [Draft PR #1277](https://github.com/Exoridus/ExoJS/pull/1277). Read the [engineering report](../../../../../packages/exojs-vfx/docs/unified-engineering-report.md) for implemented contracts, qualifications and the explicit R1-R11 remaining-work inventory. The complete assignment and release qualification are not finished.

The reviewed runtime is `7bae9a6a7e1e0da74e989e6f5029718ca3749921`, with runtime source stamp `8d30d85a63aab5ce81ec6b45aeb804bb13c0d541`. Final example captures use local `0ae170c6400db6aacf82a9dc1d04e25d6af3c28c`, whose tree `9629d3f20b4649f2e3cb2b2832b0bbff33cd365f` matches GitHub source commit `029159bfcdea5711a586a1326ac2b90dfa4fcf93`. Later example/data/document changes do not change the Core runtime artifact. Each original record keeps its actual source identity.

- `qualification-summary.json` records local tests, emitted packages, static coverage, hosted runs, actual Playground smoke and native workflows. Historical failures and incomplete attempts remain distinct.
- `bundle-summary.json` preserves all 28 completed bundle cells and unchanged thresholds. Three original size budgets and two strict byte-identity diagnostics remain failed; optional-module and installed class/binding identity checks pass.
- `performance-summary.json` and `performance-samples/` retain three independent population processes and the density sweep, including raw timestamp strings and slower results. Complete repeated build inventories remain in the archive.
- `visual-summary.json` identifies the 16 selected clips and 840 native motion frames; `native-final-evidence-audit.json` records the broader checked evidence. Independent original and final image reviews disclose their exact inspection scope.
- `physical-qualification.md` gives the separate RTX 5070 Ti procedure. It has not been executed for this delivery.

Full original logs, large per-file inventories, minified bundles, native PNG frames, movies and failed attempts are in the downloadable review ZIP linked from the Draft PR. Original raw entries use `evidence/vfx-unified-v022/`; captures use `captures/`. The offline `index.html`, top-level metadata, per-copy verification and `SHA256SUMS` make the package browsable and verifiable. Temporary localhost URLs in exact edited downloads are retained; portable derivatives change only resource URLs and are separately identified.

SwiftShader results establish software-adapter observations. They do not establish physical GPU performance, unconstrained frame rate, visual acceptance or readiness to merge/release. No thresholds, workflows or security settings were weakened.
