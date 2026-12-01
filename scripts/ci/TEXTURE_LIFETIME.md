# Texture lifetime after GPU eviction

## Ownership contract

A backend owns a texture's GPU state and the callbacks needed to manage that state. `Texture.releaseGpu()` evicts the allocation while preserving the usable texture handle. A later bind recreates backend state and subscribes again. Shared bitmap reference counts and payload ownership retain their existing behavior.

After successful eviction, the backend must remove its state entry and both texture subscriptions. Otherwise its destruction-handler map retains an evicted handle after callers drop it, defeating the loader's weak handle registry. In the reverse direction, a surviving texture's callback can retain a destroyed backend when teardown no longer finds that texture in the state map.

WebGPU eviction also has an exception boundary: flushing an active render pass may throw. The required order is:

1. Remove the release callback before flushing, so a reentrant release cannot recurse through the same handler.
2. Flush pending draws, free storage and delete the state entry.
3. Remove the destruction callback after those operations succeed.

A flush failure during `releaseGpu()` therefore leaves state and its destruction callback together. A later `Texture.destroy()` can retry cleanup. Removing that callback before the flush would orphan the still-owned state. Context/device teardown and ordinary rebind continue through their existing cleanup and subscription paths.

## Reproduction and evidence

Baseline: `next` at `25bc013c3bae01c0d3df08b6798b082351cc197d`. Corrected runtime/test head: [3da7cd3](https://github.com/Exoridus/ExoJS/commit/3da7cd3158b00a2859bafa98b1c5353bdd8cd57b).

The real backends, using recording GPU contexts, produced these deterministic ownership results for both WebGL2 and WebGPU:

| Observation                                                        | Baseline | Corrected |
| ------------------------------------------------------------------ | -------: | --------: |
| Strongly retained handles after 64 distinct GPU releases           |       64 |         0 |
| Backend callback left on a released texture after backend teardown |        1 |         0 |

GPU payload accounting returned to its starting value in both versions. The defect was retention of JavaScript handles and callbacks after allocation release; these counts do not measure native GPU memory or frame rate.

The [lifetime regression suite](../../test/rendering/texture-release-lifetime.test.ts) covers release churn, rebind, destruction, teardown after an earlier release, and an active pass created by the WebGPU backend with a recording device, whose flush fails once while reentering release. The initial retention cases failed before their fix; the flush/retry case also demonstrated its failure before correction. All **122 tests** across the following six related files pass:

```sh
pnpm exec vitest run --project=exojs \
  test/rendering/texture-release-lifetime.test.ts \
  test/rendering/webgl2-texture-bind-cache.test.ts \
  test/rendering/webgpu-partial-upload-scratch.test.ts \
  test/rendering/webgpu-backend.test.ts \
  test/rendering/webgl2-init-rollback.test.ts \
  test/assets/loader-deferred-handles.test.ts
```

Independent source review checked the callback order, reentrancy, failed-flush retry, rebind, shared bitmap ownership and teardown. The published Git blobs were verified identical to the reviewed source and regression. Normal commit and pre-push hooks passed without changing their rules.

[Exact-head CI](https://github.com/Exoridus/ExoJS/actions/runs/46536755516) passed the build, unit, WebGL2, WebGPU, Firefox, package and all nine typecheck gates, including the full test-tree check. [Native animation qualification](https://github.com/Exoridus/ExoJS/actions/runs/46536755504) completed 25 Gallery captures, eight Spine conversions and 16 browser cases without failures. Its source/build hashes agree and its recorded runtime revision is `3da7cd3`. Final aggregate CI and Gallery media integration status are maintained in [PR #1202](https://github.com/Exoridus/ExoJS/pull/1202).

## Package-size tradeoff

Both measured artifacts use version `0.20.0` and clean revision labels: baseline `25bc013` and local candidate `7181fdc`. The candidate tree is identical to published `3da7cd3`; its embedded display revision remains `7181fdc`.

| Gzip entry                             | Baseline bytes | Candidate bytes | Change | Existing budget |
| -------------------------------------- | -------------: | --------------: | -----: | --------------: |
| Main bundle                            |        433,744 |         433,738 |     -6 |         700,000 |
| Lighting: lightmap, no cascades        |         18,904 |          18,906 |     +2 |          19,000 |
| Lighting: forward, no occluder tracing |          5,421 |           5,423 |     +2 |           5,500 |

Skeleton, Spine, full Lighting and Debug are unchanged. All seven existing budgets pass, including the separate hosted check on the published head. No budget or dependency version changed. Revision strings can contribute to these byte-scale gzip differences, so the table records the packaging tradeoff without claiming size efficiency.

## Native measurement boundary

A dedicated native churn probe is prepared but has not been executed. It keeps one Application/backend alive while distinct texture handles or LoaderScope assets are loaded, bound and released, and separates GPU payload accounting from subscriptions and post-GC handle reachability. Collection checkpoints must cross real event-loop jobs before dereferencing WeakRefs.

The local supported Chromium download was blocked by HTTP 403. Headless Firefox launched without a WebGL2 context or `navigator.gpu`; the headed Firefox/WebGPU profile could not launch without a display. Hosted Spine qualification reported SwiftShader for WebGL2 and a fallback WebGPU adapter. The hosted renderer lanes and captures establish browser rendering compatibility. Dedicated native retained-heap, GPU-memory and physical-hardware performance gains remain unmeasured.
