# Historical lighting evidence

These are source-identified historical observations, recovered from the original pull request descriptions. They are not measurements of the current production baseline and do not establish a universal 2 ms lighting cost. The original descriptions distinguish CPU submission, GPU timestamps and frame brackets; those boundaries must remain separate.

## Native Radiance transport on the RTX 5070 Ti

Source: [transport and Lighting v2 qualification](https://github.com/Exoridus/ExoJS/pull/762), final source head `a60ddf1e2ff573c1612485ad8cc47ce313a4aead`, merged as `c0be0a70283311831852e75e09c1aa7301f52b7e`.

The recorded adapter is `ANGLE (NVIDIA, NVIDIA GeForce RTX 5070 Ti, Direct3D11)`. Each final matrix cell used 40 warm-up frames and 200 measured frames. CPU submit, an independent `TIME_ELAPSED` GPU result for each measured frame, and synchronized wait were recorded separately. Earlier p95 values based on a reused query observation were explicitly superseded.

| Workload                                  | 720p GPU median | 1080p GPU median |
| ----------------------------------------- | --------------: | ---------------: |
| High quality, 64 lights, vector occluders |         4.00 ms |          4.69 ms |
| High quality, 64 lights, mixed occluders  |         7.14 ms |          8.05 ms |
| High quality, 64 lights, raster occluders |         7.97 ms |          9.25 ms |

The same source reports a diagonal segment stress improvement from 23.56 ms to approximately 4.99 ms after conservative supercover indexing, and a separate Lightmap CPU submission improvement from 3.90 ms to approximately 0.70 ms. These are different workloads and timing boundaries. They must not be pooled into one Radiance number.

The PR describes its final matrix but does not link a raw per-frame result bundle or an executable definition of every cell. No such historical bundle was recovered from the tracked production baseline during this audit. Preserve the reported figures as historical context; do not reconstruct medians or p95 values from them or treat the original scene as reproducible until its raw acquisition and workload sources are recovered.

## Later 1080p optimization work used an Apple M3 Max

The following work is frequently relevant to the 2,000-sprite and 24/144-occluder workloads. Its recorded hardware is an **Apple M3 Max**, not the RTX 5070 Ti. The WebGPU figures sum timestamped passes and are not complete application frame times. WebGL2 frame brackets, where reported, use a different boundary.

| Source                                                                       | Exact final head                           | Recorded workload and observation                                                                                                                                                                                                                                                              |
| ---------------------------------------------------------------------------- | ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Coarser sparse transport grid](https://github.com/Exoridus/ExoJS/pull/1099) | `9002cd0b71586f7de3d845f075c7103adb01bf9a` | 1920 x 1080, DPR 1, 32 point lights, 2,000 sprites, moving lights and one moving occluder. WebGPU GPU pass sum: 24 boxes, 11.9-12.1 to 5.3-5.4 ms; 144 boxes, 11.9-12.1 to 6.3 ms.                                                                                                             |
| [Conditional WebGPU bounce](https://github.com/Exoridus/ExoJS/pull/1100)     | `06e54f111d2e81c33885ea23df2bbb1ee044a9a0` | 1920 x 1080, DPR 1, 32 lights, three interleaved runs. Measured against the pre-grid-optimization base: polygons 11.8 to 11.1 ms; raster with bounce 0.5, 27.9 to 26.9 ms. These absolute values do not describe the combined stack.                                                           |
| [Sparse raster superblocks](https://github.com/Exoridus/ExoJS/pull/1101)     | `1903a8ba9841b50e3e9782109cdb1392bc43e226` | 1920 x 1080, DPR 1, 32 lights. WebGPU 24 raster boxes, 21.6 to 19.7 ms; 144 boxes, 27.6 to 23.9 ms. WebGL2 frame brackets were 54.7 to 48.3 ms and 70.0 to 58.5 ms respectively; they are not timestamp-comparable with WebGPU.                                                                |
| [Radiance normal receivers](https://github.com/Exoridus/ExoJS/pull/1102)     | `a7a5c75b3ca58d7f528ee9a0c7d5d851958e77b8` | 240 normal-mapped tiles, 32 lights. The final separate unweighted bounce-history reconstruction costs approximately 0.6-0.8 ms with bounce 0.5, not the earlier 0.2 ms pre-fix figure. Final native WebGL2 and no-surface parity were still explicit acceptance conditions in the description. |
| [Per-axis transport clipping](https://github.com/Exoridus/ExoJS/pull/1103)   | `50d7492d04c93c567c7a93814b4d32c030b984e7` | 1920 x 1080, DPR 1, 32 lights. WebGPU polygon 5.33 to 5.02 ms; default raster 19.65 to 19.25 ms; dense raster 23.85 to 23.4 ms. GLSL and WGSL output was reported bit-identical for the measured scenes.                                                                                       |

The raw A/B samples and exact 2,000-sprite fixture source are not linked by these PR descriptions and were not found in the tracked current lighting or performance trees. A new deterministic benchmark with the same counts is a new workload, and is labeled accordingly. Published medians are retained with their hardware, source identity and boundary; they do not supply a current RTX baseline, current p95 distribution, or a full 1080p indirect-lighting budget.

## Current matched transport preparation diagnostic

`scripts/qualification/radiance-transport.ts` extracts the two transport implementation files from an explicit baseline commit and compares them with the current source, using the same native light classes and numeric texture resources. It runs 1, 8 and 32 lights with 24 and 144 boxes, separately for stationary scenes, changing emission intensity, moving lights, one moving occluder and camera motion. All four table buffers must be exactly equal after every pair, outside the timing bracket.

```sh
node --import tsx scripts/qualification/radiance-transport.ts \
  --baseline <qualified-baseline-commit> \
  --warmup 60 --frames 200 --repeats 3 \
  --output .workspace/lighting/transport-cpu
```

The timed operation is `TransportTextures.build` from already collected world segments and light nodes. It excludes sprite drawing, occluder collection, raster masks, cascades, normals, history, field sampling, GPU execution and presentation. The 1920 x 1080 rectangle is a world-space indexing region, not a rendered output. Dirty bytes are the rectangles marked for the next native texture synchronization; no hardware transfer time is inferred. Raw samples, median, p95, maximum, per-frame dirty bytes, table storage, source and workload hashes, baseline commit and host identity are retained. The source hash must remain unchanged during acquisition.
