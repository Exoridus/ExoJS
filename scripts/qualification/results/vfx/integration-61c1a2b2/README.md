# VFX integration with the published stroke and dependency updates

This integration merges published `next` at `61c1a2b253a0f58147a7b6a6572da2d10eeaea1a` into the VFX branch descended from `aaa0ca7d98a33ed0ed8c5c81b64a6384b594ce22`. It preserves the earlier qualified and measured commits instead of rewriting them. The incoming commits are GPU Strokes [#1264](https://github.com/Exoridus/ExoJS/pull/1264), `339d94ac4527e0b07ce5c421fbddd125a8e96486`, and the v0.21 dependency updates [#1275](https://github.com/Exoridus/ExoJS/pull/1275), `61c1a2b253a0f58147a7b6a6572da2d10eeaea1a`. Both were already published on `next`; this integration does not take ownership of those implementations or merge an unpublished particle candidate.

## Narrow conflict resolution

Git reported two content conflicts, both adjacent imports in `test/rendering/browser/webgpu-shader-compile.test.ts` and `test/rendering/wgsl-naga-validation.test.ts`. The resolution retains both `gpuGraphicsStrokeShaderSources` and `vfxShaderSources`. The authored and production-stripped inventories continue to compile both groups. The WebGL program inventory, workspace declaration and lockfile merged cleanly, retaining the new upstream dependency policy and the existing VFX package entries.

No VFX runtime, VFX shader, example, simulation parameter, test tolerance, existing size budget or workflow is changed by this resolution. The upstream mesh-cache and native-stroke renderer changes remain as published. Their integration still requires the ordinary renderer, shader, package and browser qualification; an unchanged VFX implementation alone does not establish unchanged complete-scene behavior or performance.

## Actual CI result before this integration

[CI run 47903271671](https://github.com/Exoridus/ExoJS/actions/runs/47903271671) eventually executed on the exact preceding head `aaa0ca7d98a33ed0ed8c5c81b64a6384b594ce22`, after the earlier startup failures. The [retained CI record](ci-aaa0ca7d.json) includes all 22 job outcomes and the complete WebGPU job log. Nineteen jobs succeeded. The Chromium WebGPU Core process reached its existing 900-second outer deadline after 149 completed files, all passing, including `webgpu-vfx-fields.test.ts` in 4,364 ms. It was stopped while `webgpu-lightmap-sun.test.ts` was active; the subsequent Media command did not run. The dependent skip-budget job was skipped and the required `verdict` failed. This is a failed qualification result, even though the log reports no completed assertion failure.

The earlier source candidate `5e6b6e691f4e3c44ac7d07bd514c4af0afc56d63` passed [CI run 47893292607](https://github.com/Exoridus/ExoJS/actions/runs/47893292607), including all 150 Chromium WebGPU Core files and 16 Media tests. Those results are preserved in the [previous integration record](../integration-bcd9e1b8/README.md). They are not transferred to this new integration head. The new merge requires its own exact-head CI verdict; no deadline, test or gate is relaxed here.

## Evidence identities

The existing 30-cell scene measurements retain their actual `5e6b6e69` source and `bcd9e1b8` baseline. The published final showcase media retain their actual `f73f12ae` capture source; `aaa0ca7d` was a tree-identical empty successor. Earlier native-control captures have their own recorded dirty-source and content-hash provenance. These artifacts remain useful historical evidence and have not been relabeled as renders or measurements on the newer renderer/dependency baseline.

Fresh matched bundles, focused native rendering checks and scene measurements for this integration belong to its separately identified qualification artifacts in [Draft PR #1276](https://github.com/Exoridus/ExoJS/pull/1276). Each artifact must retain its actual source head, build stamp, served-file hashes, browser/adapter identity and observed result. Software-renderer results do not qualify physical GPU throughput. The [maintained qualification guide](../../../../../packages/exojs-vfx/docs/qualification.md) provides the independent local procedure for the maintainer's hardware.
