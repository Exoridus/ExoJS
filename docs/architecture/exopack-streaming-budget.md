# Optional visual streaming

Use this contract to budget optional visual resources. Start with the [loader guide](https://exoridus.github.io/ExoJS/guide/assets/loading-and-resources/) for asset ownership or [the streaming example](../../examples/spatial/streaming-budget.ts) for a scene that changes detail at runtime.

Import `StreamingBudget` from `@codexo/exojs/assets/streaming`. Create one per scene or shared visual pool. Leave fixed loads on the normal Loader path. The budget has no frame hook, asset cache or automatic eviction. The scene decides which texture sets and visual mesh levels may change. Reserve separate space for collision, gameplay, audio, UI and other fixed costs.

## Admission

1. Construct `new StreamingBudget(limitBytes, maxUploadBytes)`. The second limit applies per transition and defaults to the first. Call `retain(bytes)` for each already owned allocation, once even if many meshes share it. A null result means the base configuration does not fit. Resolve that before starting refinement.
2. Queue `request({ kind: 'texture', bytes, temporaryBytes, uploadBytes, priority: 2, prepareMs: 0.5, signal })` or use `'geometry'`. Count the full new retained CPU and GPU payload, plus simultaneous decode, staging and other scratch in `temporaryBytes`. Upload is a separate work limit. Optional costs default to zero. Use positive safe integer bytes for retained allocations and nonnegative safe integers for other byte counts. An impossible request or a full 64-entry queue throws RangeError.
3. Call `reserve(remainingMs)` once per scheduling opportunity. Convert the application's remaining seconds to milliseconds. The default slice is zero. Only fitting requests compete. Priority ranges from 0 to 7, higher first. Each grant ages waiting entries by one up to 7, with FIFO ties. No polling credit. Inspect `ticket.deferredBy` when blocked. An infeasible request needs an explicit release, a different CPU slice or cancellation.
4. Dispatch the returned ticket by identity. Call `begin()` before I/O, pass its signal to the existing loader or pack and keep the old level visible. Cancel obsolete generations. When ready, recheck owner, generation and readiness, then call `commit(actualBytes, actualUploadBytes)` immediately before synchronous activation. A null result forbids activation. Group coupled maps under one ticket. If activation fails, dispose the replacement and release its new lease. Release the old lease only after actual retirement.
5. On rejection or cancellation, dispose pending resources before `finish()` in a finally block. `cancel()` immediately frees queued and reserved work. Started work remains charged until cleanup finishes, even if an asynchronous operation ignores abort. `destroy()` closes admission and cancels outstanding work. Existing leases still require explicit release. On restoration, account for surviving owned copies before resuming.

`residentBytes + reservedBytes + inFlightBytes` is the current charge. `peakBytes` tracks its high water mark and `deferred` counts waiting requests. A reservation moves into flight, then converts to residency without double counting. Keep estimates conservative. These limits apply to declared costs, cannot preempt synchronous decoding and cannot constrain a driver allocation or garbage collection. Keep the ExoPack cache separate. Do not add the entire backend's `gpuMemoryBytes` to a pool already counting the same GPU copies. A scope releasing a shared claim does not prove that the last owner evicted it.

See [Twin atmospheres](../../examples/spatial/streaming-budget.ts) for coordinated transitions and [The Solar Foundry](../../examples/spatial/adaptive-geometry.ts) for a cancellable ExoPack read. Both preserve application control over quality.

## Reading timing

Call `backend.setGpuTimingEnabled(true)` after initialization. Read `backend.stats` once per tick in the scene system's `postFrame` hook. The earlier `Application.onFrame` event precedes the final flush and CPU time publication. The optional fields can be absent on extension backends.

| Field                                                           | Meaning                                                                                                                                                                 |
| --------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `rawFrameDeltaMs`                                               | Wall-clock spacing, including waits.                                                                                                                                    |
| `frameTimeMs`                                                   | CPU-side elapsed work through rendering, excluding postFrame.                                                                                                           |
| `gpuTimingScope`                                                | Null if disabled or unavailable. WebGL2 measures the GL stream including uploads. WebGPU sums instrumented render passes, excluding queue uploads and separate compute. |
| `gpuSampleMs`                                                   | Newly published complete measurement, otherwise null. Pending or skipped frames supply no new evidence.                                                                 |
| `gpuFrameTimeMs`                                                | Last resolved display value. Can repeat and can contain a partial WebGPU sum.                                                                                           |
| `gpuSampleFrame`, `gpuSampleReceivedFrame`, `gpuSampleComplete` | Source, publication tick and completeness of that cache. Subtract source from publication tick for observed delay. Deduplicate by source within the backend lifetime.   |

A paced 60 Hz frame with 1 ms CPU work and no hardware measurement leaves GPU cost unknown. Even a complete GPU interval does not identify a pixel bottleneck. Loss and disable clear the cache. Avoid comparing backend scopes directly.
