# Native Basis: real Node worker qualification

The native and reference workers produced byte-identical authored mip outputs for every measured pair. On this host, warmed native latency for the twelve 4096x4096 source/target pairs was **2.51–6.17 times the reference latency**. Native initialization was faster, but this evidence does not establish performance acceptance for replacing the production runtime.

These are real `worker_threads` executions of the browser worker sources behind a development-only Node message/file bridge. They are CPU, queue and transfer evidence. They are not browser scheduling, GPU rendering, RTX 5070 Ti or lower-end-device qualification.

## Evidence and method

- [Complete canonical raw samples](worker-2026-12-06.raw.json), SHA-256 `77ca816acbb0a9e17b61a2c8b0531c3db40b22268e52d51ac8488da96d4a3974`.
- [Separate cancellation scheduling diagnostic](worker-cancellation-diagnostic-2026-12-06.raw.json), SHA-256 `ab3902d93ce654892945952f82dc0e968d1c5b4cf3fe550352cc50695bb8dfb5`. Its checkpoint counter is additional instrumentation; its timings are excluded from the canonical tables below.
- [Authentic fixture provenance](fixtures-4096.json), including the exact pinned official encoder revision and source-pixel/output hashes.
- [Reproduction tools and scope](../../NATIVE_BASIS.md). The canonical runner is `scripts/qualification/native-basis-worker-performance.ts`; the Node bridge is `native-basis-node-worker.ts` beside it.

Canonical execution completed on 2026-12-06, 04:32:44–04:36:58 Europe/Berlin (03:32:44–03:36:58 UTC). It ran on Linux 6.18.64, x64, Intel Xeon Platinum 8370C at 2.80 GHz, with 9 reported logical CPUs, Node v24.22.3 and V8 13.6.233.17-node.63. Other development builds, tests, encoders and profilers were explicitly idle throughout the measurement window. A previous run that overlapped short compiler/formatter work was discarded from qualification.

The raw report records the dirty development commit, exact worker/parent/bootstrap/runner hashes, reference WASM hash, input-manifest hash, all six input hashes, epoch timestamps and explicit completion status. Both runner and bridge source hashes matched the files after final formatting. The native worker/core sources were unchanged during the run.

There are five independent repetitions per implementation and cell, with two warmups for the warm/transfer cases and alternating native/reference order. Cold samples use fresh threads and module/WASM instantiation; filesystem caches are not cleared. Every warm pair is compared against the reference before measurement, and each measured output is checked afterwards. All cold outputs agree. Queued and post-cancellation recovery outputs are also verified exactly. Each source contains all 13 authored mips.

Each texture timing starts at `BasisKtx2Runtime.transcode` with a resident source buffer and an already parsed descriptor. Network/file loading and the initial parent-side KTX2 parse are outside the measurement. The worker's own validation and codec processing are included. Qualification-only output hashing happens after the timed interval.

The completed report contains 10 cold samples, 120 warm samples, 10 four-texture queue samples, 20 transfer controls, 10 cancellation samples and 24 separate memory snapshots. Worker phase durations were nonnegative. Reported table values are medians, with observed minimum and maximum in brackets; every implementation/cell has `n = 5`. These ranges are observations, not confidence intervals.

## Cold initialization and first texture

The cold texture is the detailed 4096x4096 ETC1S source transcoded to RGBA8. Worker construction happens inside the timed parent-thread interval. The initialization endpoint is receipt of the actual worker's `ready` response.

| Measurement, ms                                       |          Native TypeScript |             WASM reference |
| ----------------------------------------------------- | -------------------------: | -------------------------: |
| Worker construction through ready                     |   95.157 [92.669, 124.126] | 179.651 [171.455, 219.240] |
| Worker construction through first texture             | 603.172 [557.609, 796.053] | 642.421 [508.646, 771.914] |
| Synchronous submission, including thread construction |       0.831 [0.643, 1.510] |       0.710 [0.600, 0.734] |
| Largest observed 1 ms parent-timer gap per sample     |       3.081 [2.022, 3.510] |      3.928 [1.828, 12.343] |

## Warm end-to-end texture latency

End-to-end latency includes the real runtime's source-copy/queue/transfer path, native batch yields and result delivery. BC7 output across the mip chain is 22,369,648 bytes (about 21.33 MiB); RGBA8 is 89,478,484 bytes (about 85.33 MiB). Both implementations return identical byte lengths and content.

| 4096x4096 source         | Target |                    Native, ms |              Reference, ms | Native/reference median |
| ------------------------ | ------ | ----------------------------: | -------------------------: | ----------------------: |
| Detailed ETC1S           | BC7    | 3243.795 [3130.714, 3427.467] | 976.437 [942.812, 994.437] |                   3.32x |
| Detailed ETC1S           | RGBA8  |    500.871 [462.266, 629.650] | 199.281 [183.729, 301.998] |                   2.51x |
| Detailed UASTC           | BC7    | 1374.659 [1341.148, 1415.681] | 506.864 [505.121, 566.256] |                   2.71x |
| Detailed UASTC           | RGBA8  | 1231.022 [1201.071, 1272.454] | 435.818 [430.128, 450.908] |                   2.82x |
| Detailed UASTC + Zstd    | BC7    | 2705.949 [2685.136, 2858.001] | 585.912 [581.119, 633.556] |                   4.62x |
| Detailed UASTC + Zstd    | RGBA8  | 2816.241 [2636.486, 3172.175] | 502.128 [463.925, 576.215] |                   5.61x |
| Alpha atlas ETC1S        | BC7    |    910.917 [881.927, 971.250] | 193.453 [171.639, 198.605] |                   4.71x |
| Alpha atlas ETC1S        | RGBA8  |    418.172 [413.017, 510.264] | 162.917 [157.132, 188.663] |                   2.57x |
| Alpha atlas UASTC        | BC7    |    831.919 [809.046, 863.260] | 275.149 [271.345, 295.527] |                   3.02x |
| Alpha atlas UASTC        | RGBA8  |    944.797 [886.984, 955.158] | 153.088 [141.757, 190.870] |                   6.17x |
| Alpha atlas UASTC + Zstd | BC7    |    896.095 [889.688, 924.868] | 268.997 [266.853, 346.938] |                   3.33x |
| Alpha atlas UASTC + Zstd | RGBA8  |   983.209 [968.207, 1047.406] | 159.750 [159.315, 225.410] |                   6.15x |

The raw `workerUntilReplyMs` field measures worker receipt through posting its response. The reference closes/deletes its `KTX2File` after posting a successful result, so that field is not total reference cleanup cost. `dispatchToWorkerMs`, `postMessageMs` and `returnDeliveryMs` are preserved separately.

## Queue throughput and parent-thread observations

Each sample submits four RGBA8 requests concurrently through the real serialized runtime queue: detailed ETC1S, detailed UASTC, detailed UASTC + Zstd, and the alpha ETC1S atlas. There is one worker per implementation and no parallel transcode execution inside either queue.

| Four-texture queue measurement                        |             Native TypeScript |                WASM reference |
| ----------------------------------------------------- | ----------------------------: | ----------------------------: |
| Total completion, ms                                  | 4860.538 [4748.864, 5331.460] | 1297.842 [1297.468, 1777.687] |
| Textures/second                                       |          0.823 [0.750, 0.842] |          3.082 [2.250, 3.083] |
| Initial synchronous submission, ms                    |          1.222 [1.134, 9.096] |          1.151 [1.053, 1.251] |
| Largest observed 1 ms parent-timer gap per sample, ms |        11.825 [7.612, 60.082] |          7.409 [7.311, 8.168] |

These timer gaps include scheduler and garbage-collection noise, source copying and later queue dispatch. They are not browser long-task or frame-time measurements. For the uncompressed detailed UASTC warm case, native synchronous submission had a 5.827 ms median and 40.855 ms maximum for RGBA8. Expensive codec computation runs in the worker, but the cached-source copy still occurs synchronously on the parent. Browser measurement of that copy/dispatch path remains necessary.

## Transfer controls

Filled synthetic `ArrayBuffer` sources are copied first, then transferred to the warmed native thread and echoed back. The runner checks actual detachment on dispatch and the returned byte length. Source-copy time and transferable round-trip time are separate; the round trip is not a one-way transfer measurement.

| Buffer size |      Source copy, ms | Transferable round trip, ms | Synchronous postMessage, ms |
| ----------- | -------------------: | --------------------------: | --------------------------: |
| 0 bytes     | 0.002 [0.002, 0.004] |        0.080 [0.048, 1.627] |        0.020 [0.014, 0.062] |
| 64 KiB      | 0.011 [0.011, 0.030] |        0.049 [0.046, 0.074] |        0.013 [0.012, 0.016] |
| 1 MiB       | 0.171 [0.166, 0.207] |        0.098 [0.094, 0.200] |        0.030 [0.029, 0.035] |
| 16 MiB      | 7.872 [3.719, 8.655] |        0.351 [0.224, 2.504] |        0.044 [0.035, 0.224] |

## Cancellation: settlement, delivery and cleanup

The cancellation source is warmed, uncompressed detailed UASTC at 4096x4096, targeting RGBA8. The parent waits for a bridge acknowledgement immediately before worker request dispatch, then waits 10 ms and aborts. Thus these measurements do not include module initialization, ETC1S codebooks or Zstandard decompression. All ten requests rejected with `AbortError`, returned a real `cancelled` acknowledgement, and successfully decoded a fresh exact-match texture afterwards in the same worker. None completed before cancellation.

| Cancellation interval, ms                                      |          Native TypeScript |             WASM reference |
| -------------------------------------------------------------- | -------------------------: | -------------------------: |
| Parent abort through promise rejection                         |       0.251 [0.193, 0.817] |       0.224 [0.184, 0.258] |
| Parent abort through worker receipt of cancel                  | 202.711 [193.582, 214.321] | 318.278 [310.064, 340.135] |
| Worker receipt through posting cleanup acknowledgement         |       0.183 [0.159, 0.427] |       0.264 [0.146, 0.290] |
| Parent abort through parent receipt of cleanup acknowledgement | 202.990 [193.873, 214.813] | 318.555 [310.402, 340.497] |

The short promise-rejection interval is not the worker's cancellation latency. The separate diagnostic observed every native cancel at exactly 1001 posted codec checkpoints, with no additional checkpoint before acknowledgement. The reference had posted one whole-mip checkpoint. This matches [Node v24.22.3's `MessagePort::OnMessage` implementation](https://github.com/nodejs/node/blob/v24.22.3/src/node_messaging.cc), which may drain 1000 successive messages on one port before servicing another. It explains the large parent-port delivery delay despite native processing batches of only 256 blocks.

The diagnostic's raw report preserves its own source hashes and measurement times. It predates the final runner's initial `in-progress` report flush; it is separate supporting scheduling evidence, not an additional canonical latency sample. The actual browser worker was not changed to compensate for Node's host policy. The browser suites contain a development-only block-observation test that requires cancellation within one large mip and exact same-worker recovery. The [separate browser checkpoints](rendering.md) record its subsequent successful execution on Chromium WebGL2/WebGPU and Firefox WebGL2 software adapters. Node port fairness is not evidence of browser task starvation or browser responsiveness; the browser observations retain their own execution scope.

## Memory scope and remaining evidence

The 24 memory probes are separate, untimed snapshots immediately before posting a successful result and before reference `KTX2File` cleanup. Garbage collection is not forced. Native worker `heapUsed` snapshots ranged from 8,310,752 to 16,436,816 bytes; reference snapshots ranged from 7,138,728 to 10,136,056 bytes. These values do not include all texture storage: raw `external` and `arrayBuffers` counters are retained separately. RSS is process-wide and includes both workers, parent-owned sources/results and unrelated Node allocations; it cannot be attributed to one implementation. See [Node's memory usage documentation](https://nodejs.org/api/process.html#processmemoryusage).

These snapshots do **not** establish peak temporary memory, peak resident memory, memory savings or absence of allocation spikes. The runtime's 256 MiB output/intermediate-chain limit is not a total-process memory limit. Complete authored output bytes are known exactly; bounded allocations and ownership also have independent unit/real-worker tests. Peak-live allocation profiling and browser/device memory qualification remain open.

The direct codec/phase benchmark across 256–4096 dimensions is documented in the [CPU qualification report](README.md). The [rendering report](rendering.md) records completed software-adapter rendering and instrumented browser cancellation checkpoints separately from these Node timings. Physical RTX 5070 Ti and lower-end-device measurements, sustained frame pacing and precise browser memory profiling remain open. Production continues to use the reference worker while those requirements and the measured native slowdown receive maintainer review.
