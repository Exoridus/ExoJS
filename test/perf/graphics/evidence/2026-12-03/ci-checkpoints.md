# Graphics stack: completed CI checkpoints

Date: 2026-12-03. Both pull requests remain Draft and unmerged. This receipt records completed hosted CI for the exact published heads below; it does not grant human visual acceptance or merge approval.

This is historical checkpoint evidence. The later cache, material-key, and observer changes have their own source identities in [the follow-up review](source-review-followup.md). The current Draft description identifies its final published head, measurements, and required CI; these earlier counts are never relabeled as later execution.

## Published identities

| Change                                                                      | Exact head                                 | CI run                                                                    | Required result                                                                                                             |
| --------------------------------------------------------------------------- | ------------------------------------------ | ------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| [A: WebGPU MSAA, PR #1245](https://github.com/Exoridus/ExoJS/pull/1245)     | `341814e7af9439afd59a4a6d4c72c05c4e874fcf` | [47125426132](https://github.com/Exoridus/ExoJS/actions/runs/47125426132) | All **20** jobs succeeded; [verdict](https://github.com/Exoridus/ExoJS/actions/runs/47125426132/job/144331785599) succeeded |
| [B: native Graphics, PR #1246](https://github.com/Exoridus/ExoJS/pull/1246) | `5c4b29f270ac3c25aaf892980ce0107a2b06f2c9` | [47133799834](https://github.com/Exoridus/ExoJS/actions/runs/47133799834) | All **19** jobs succeeded; [verdict](https://github.com/Exoridus/ExoJS/actions/runs/47133799834/job/144365191286) succeeded |

A is based on unchanged Gallery smoke prerequisite #1243 at `7e30fe8a871a5bba262f6c991df68eb46247d072`; B is based on the exact A head above. Their trees are respectively `59e321e0fce28b2593f45e75a0d9b7fdd926efd6` and `03aad4757df663d752ea5200d7e37d8b864816bf`.

No job within either CI run failed, was cancelled, or was skipped. Informational capability outcomes within the Firefox jobs are qualified below. The separate Dependabot Auto-Merge workflows were skipped and are outside these CI job counts.

## Executed hosted checks

Counts were extracted independently from each run's decoded logs and original JUnit artifacts. Earlier failed runs were preserved separately; their counts were not relabeled.

| Check                                             | A                                                            | B                                                            |
| ------------------------------------------------- | ------------------------------------------------------------ | ------------------------------------------------------------ |
| General unit suite                                | **17,823 passed**, 15 skipped; 1,029 files passed, 1 skipped | **21,555 passed**, 15 skipped; 1,250 files passed, 1 skipped |
| Strict Naga 26.0.0, within unit suite             | **42 passed**, zero skips                                    | **46 passed**, zero skips                                    |
| Node qualification/supervisor tests               | **62 passed**                                                | **62 passed**                                                |
| Existing allocation gate                          | **18 passed**                                                | **18 passed**                                                |
| Physics performance tests                         | **2 passed**                                                 | **2 passed**                                                 |
| Chromium WebGL2 Core                              | **1,011 passed**, 2 skipped; 134 files                       | **1,056 passed**, 2 skipped; 139 files                       |
| Firefox WebGL2 Core                               | **1,011 passed**, 2 skipped; 134 files                       | **1,056 passed**, 2 skipped; 139 files                       |
| Chromium WebGPU Core                              | **958 passed**, zero skips; 138 files                        | **993 passed**, zero skips; 142 files                        |
| Chromium WebGPU Media                             | **16 passed**, zero skips; 2 files                           | **16 passed**, zero skips; 2 files                           |
| Chromium Build Output / Assets / Core Surfaces    | **4 / 48 / 31 passed**                                       | **4 / 74 / 31 passed**                                       |
| Build: strict stripping / packed contracts        | **14 / 26 passed**                                           | **14 / 26 passed**                                           |
| Structural benchmark / benchmark browser tests    | **PASS / 14 passed**                                         | **PASS / 14 passed**                                         |
| Tilemap Worker                                    | **1 passed**                                                 | Not scheduled by the B planner                               |
| Example smoke                                     | **17 passed**, zero warnings/skips/failures                  | **17 passed**, zero warnings/skips/failures                  |
| Playground shell / rendering / lifecycle / assets | **54 / 3 / 27 / 22 passed**                                  | **54 / 3 / 27 / 22 passed**                                  |

Primary detailed job sources: [A unit](https://github.com/Exoridus/ExoJS/actions/runs/47125426132/job/144320579204), [A WebGPU](https://github.com/Exoridus/ExoJS/actions/runs/47125426132/job/144320579377), [B unit](https://github.com/Exoridus/ExoJS/actions/runs/47133799834/job/144350560304), [B Chromium](https://github.com/Exoridus/ExoJS/actions/runs/47133799834/job/144350560527), [B Firefox](https://github.com/Exoridus/ExoJS/actions/runs/47133799834/job/144350560433), and [B WebGPU](https://github.com/Exoridus/ExoJS/actions/runs/47133799834/job/144350560410).

B's selector explicitly retained the full configured projects: **1,251/1,251 unit files**, **153/153 Chromium WebGL/build/assets/core files**, **139/139 Firefox files**, and **144/144 WebGPU Core/Media files**. This describes the scheduled projects; it does not count the unscheduled Tilemap lane or unavailable Firefox WebGPU suites as executions.

Build, package verification, site, typecheck, lint, and synchronization jobs succeeded on both heads. All 17 published packages packed and passed publint, and external-consumer checks passed.

## New coverage and repaired failures

B's JUnit artifacts confirm all **four** new native analytic Naga cases passed: regular and batched materials, each authored and stripped. The same four WGSL compositions passed the actual Dawn browser compiler. All **12** new analytic GLSL compile/link cases passed on each of Chromium and Firefox. These are subsets of the totals above. A's 42-case Naga result was not used to qualify B's additions.

The initial A WebGPU failure was an exact descriptor expectation missing the now-explicit `sampleCount: 1`. The repair added that expected field. The initial B unit failures exposed lost queued work after a throwing flush and two fixtures that supplied an incomplete fake Mesh. The repair preserves pending work and its lease after a failed flush, permits explicit disconnect cancellation, prevents callback self-reentry, and resets transient WebGPU custom-layout counters for a stable retry. The fixtures now use a valid Mesh.

Both original view-restoration test files remain byte-for-byte identical to `b87a6c0c073238305378b358d8945989c1ef11a0`; their assertions were not weakened. B executed the new retry/lease suite **7/7**, unchanged GL view restoration **2/2**, unchanged GPU view restoration **1/1**, and draw-call retention fixtures **2/2** successfully. The inherited retained-replay descriptor failure is also closed: the browser suite passed **7/7** on both final heads.

Selected B WebGPU subsets also passed: automatic Graphics **14/14**, analytic fill **11/11**, analytic resources **3/3**, MSAA **11/11**, and canvas presentation **24/24**. These are executed regression checks, not human visual acceptance.

## Source and execution provenance

The independently reviewed 43-file production inventory, read from B's exact published Git object, has SHA-256:

`5eafa500c33aa192c7624e200da1a0251a39912ed050c8dd15105366c5be3a3e`

The digest is computed from sorted repository path + NUL + file bytes + NUL and matches the final source-review receipt. Its 43-file inventory differs from the benchmark's whole-runtime source digest; those values are not interchangeable. Relative to initial published B `9e03138c...`, the only production changes are `GraphicsMesh.ts`, `WebGl2MeshRenderer.ts`, and `WebGpuMeshRenderer.ts`; the rest are the reviewed tests, inherited A expectation, and receipt.

GitHub Actions executed the hosted tests. The independent reviewer fetched and examined metadata, logs, JUnit cases, source objects, and hashes; the reviewer did not rerun hosted suites. Separately, the owner's local B receipt reports **31 policy gates expanded into 35 successful subprocesses**, production builds and freshness checks using the pinned package manager, and API regeneration. The reviewer inspected those compact receipts/logs but did not execute those local commands. Local checks and hosted counts are distinct evidence.

A later benchmark/report/receipt commit is a different Git head even if production and frozen harness bytes remain identical. These CI results continue to identify the two heads above. Any carried source-equivalence statement must retain the matching digests; it must not relabel these runs as CI for the later commit. The final publication head's CI and required verdict must be checked separately.

## Host limits and skip accounting

Both runs used Chromium 153. WebGL2 used ANGLE/SwiftShader; WebGPU used `google / swiftshader` with **fallback adapter: true**. The WebGPU preflight's separate WebGL context reported Mesa llvmpipe. Firefox 155 executed WebGL2 with a renderer reported as `llvmpipe, or similar`.

Firefox WebGPU Core reported **UNSUPPORTED HOST** under informational policy because `navigator.gpu` was undefined. Firefox WebGPU Media and Isolated Specs were **NOT RUN** because their parent capability was unavailable. They did not execute and are not passing test cases.

Both skip-budget jobs succeeded with **19 skipped tests across five files**: 15 unit cases and two capability-contract cases in each WebGL2 browser. A aggregated 10 JUnit reports; B aggregated nine. The unit skips comprise three browser-dependent benchmark cases, eleven general-lane stripping cases, and one opt-in renderer sweep; the dedicated build lane separately executed all 14 strict stripping checks. The two WebGL skips identify unsupported-compressed-format and unblendable-float32 refusal cases; their JUnit records do not specify which runtime capability branch caused the skip. WebGPU Core and Media had zero skips.

Sources: [A skip budget](https://github.com/Exoridus/ExoJS/actions/runs/47125426132/job/144330489458) and [B skip budget](https://github.com/Exoridus/ExoJS/actions/runs/47133799834/job/144364660857).

These software-host results do not establish physical-GPU performance, Firefox WebGPU execution, universal canvas behavior, human visual acceptance, or merge approval. The structural benchmark and existing allocation gate do not replace the separately reported native Graphics baseline comparisons.
