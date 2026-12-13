# Corrected research execution evidence — 13 December 2026

These are actual Chromium 158.0.8127.0 / SwiftShader runs, using Node v24.24.0. No physical GPU was available. All original research evidence and failed experiments remain recoverable in the original branch and archived reports.

## Verdict

The corrected correctness command **exited 1**: WebGL2 passed 21/21 checks; WebGPU passed 19/20. The sole failure is the pre-existing Core clear-only depth defect: its target remains at depth zero and the expected green draw is rejected. This research branch deliberately retains the original Core; its false result is neither waived nor reclassified as a pass. The production implementation qualifies Core corrections independently.

The new forced WebGL2 two-pass WBOIT fallback matched the indexed-blend output exactly in this diagnostic (maximum byte difference 0, two transparent draws plus one composite). Both backends passed capacities 0, 1, 16, 32, 63, 64, 65 and 129. These checks establish those exercised paths, not arbitrary-scene parity or exact general transparency.

## Files and executed source

Each folder preserves every JSON measurement value, the original console log, observed process exit status and exact command, source manifest, and byte-identical source patch. JSON whitespace follows the repository formatter; parsed values were checked against the original runner output. The recorded local source revision is `764076af3baa38ee9790cefdf1a8b048580e0ef7`. Its authenticated Git-data upload is `c2356b902668eaf17f6a9020c5de4f29499f9fea`; both have the independently compared full repository tree `e60c533cee237d954cf686065af5efde336ee1f3`. GitHub assigned new commit metadata, so the commit IDs differ while every source byte is identical. Applying the selected folder's patch to either source tree reconstructs the tracked source used in that run. Correctness used an earlier runner patch; benchmark and Three folders share the later filter/workload patch. The reference manifest pins the external benchmark-only `three@0.174.0` module, core module and package metadata by SHA-256. These identify Vite source execution, not a minified installed package.

`source-manifest.json` records SHA-256 per input. The report's manifest hash is SHA-256 of compact JSON serialization of that array. `artifacts.json` hashes the preserved evidence files. The original runner retains aggregate timings, not raw per-frame samples; this limitation remains explicit.

## Timing interpretation

All timings below are **uncontrolled software-adapter diagnostics**: shared host compilation and development validation ran concurrently, and the two benchmark processes overlapped. Every workload ran 18 warmup and 60 measured frames. The original Core still fails correctness, so these numbers cannot qualify production or substantiate engine speed ratios. Asynchronous timer samples are sparse or missing; a non-null GPU median does not imply 60 GPU samples or total frame latency. Queue completion, RAF pacing and presentation latency are not measured separately by this research harness.

### Corrected ExoJS research workloads

| Backend | Workload                       | CPU median / p95 ms | GPU timer median / p95 ms | Draws | Instance bytes/frame | Order bytes/frame |
| ------- | ------------------------------ | ------------------: | ------------------------: | ----: | -------------------: | ----------------: |
| webgl2  | `tex16-transp-naive-8k`        |        20.5 / 124.6 |       2786.762 / 2786.762 |  7985 |                    0 |            32,768 |
| webgl2  | `tex16-transp-array-8k`        |          1.5 / 47.7 | unavailable / unavailable |     1 |                    0 |            32,768 |
| webgl2  | `tex16-transp-wboit-8k`        |           2.3 / 9.2 |       1365.588 / 1365.588 |     2 |                    0 |                 0 |
| webgl2  | `storage-repack-1`             |          2.4 / 11.6 | unavailable / unavailable |     1 |                6,144 |                 0 |
| webgl2  | `storage-persistent-dirty-1`   |           0.6 / 5.1 | unavailable / unavailable |     1 |                6,144 |                 0 |
| webgl2  | `storage-repack-65`            |          1.1 / 15.8 | unavailable / unavailable |     1 |               12,288 |                 0 |
| webgl2  | `storage-persistent-dirty-65`  |          0.5 / 19.4 |            21.157 / 33.18 |     1 |                6,144 |                 0 |
| webgl2  | `storage-repack-129`           |          2.1 / 21.7 | unavailable / unavailable |     1 |               18,432 |                 0 |
| webgl2  | `storage-persistent-dirty-129` |          1.3 / 23.1 | unavailable / unavailable |     1 |                6,144 |                 0 |
| webgpu  | `tex16-transp-naive-8k`        |         17.8 / 78.4 | unavailable / unavailable |  7985 |                    0 |            32,768 |
| webgpu  | `tex16-transp-array-8k`        |         4.3 / 154.4 | unavailable / unavailable |     1 |                    0 |            32,768 |
| webgpu  | `tex16-transp-wboit-8k`        |            2 / 10.8 | unavailable / unavailable |     2 |                    0 |                 0 |
| webgpu  | `storage-repack-1`             |           1.1 / 5.5 |           672.94 / 672.94 |     1 |                   96 |                 0 |
| webgpu  | `storage-persistent-dirty-1`   |          1.1 / 10.2 |          59.014 / 799.309 |     1 |                   96 |                 0 |
| webgpu  | `storage-repack-65`            |          1.6 / 14.4 |       1211.659 / 1211.659 |     1 |                6,240 |                 0 |
| webgpu  | `storage-persistent-dirty-65`  |          1.3 / 25.1 | unavailable / unavailable |     1 |                   96 |                 0 |
| webgpu  | `storage-repack-129`           |          0.8 / 17.6 | unavailable / unavailable |     1 |               12,384 |                 0 |
| webgpu  | `storage-persistent-dirty-129` |          0.9 / 12.3 | unavailable / unavailable |     1 |                   96 |                 0 |

The small-store pairs use identical geometry, object scale, camera and motion. Their counters expose the corrected allocation/transfer behavior: WebGL2 still uploads whole 64-record rows in this experiment; WebGPU transfers only logical records. The production renderer independently specializes sparse sub-row uploads and must be measured on its own implementation.

The transparent paths have the same object geometry and textures within ExoJS. The naïve sorted path produces 7,985 draws for 8,192 objects; texture-array sorting produces one. WBOIT produces one geometry draw and a composite but is a different, approximate transparency algorithm. Its lower sort/upload count is not evidence of exact visual equivalence.

### Three.js corrected-scale references

| Reference                     | CPU median / p95 ms | GPU timer median / p95 ms |  Draws | Triangles |
| ----------------------------- | ------------------: | ------------------------: | -----: | --------: |
| `tex16-transp-8k`             |     1102.1 / 2509.7 |       1452.279 / 3432.728 | 16,384 |    32,768 |
| `tex16-transp-single-pass-8k` |      706.3 / 5887.4 |       1792.114 / 4278.695 |  8,192 |    16,384 |

Both Three references now scale the same 8,192 unit quads by 0.45, as ExoJS does. The ordinary double-sided material uses 16,384 draws; its explicit single-pass alternative uses 8,192. All remaining differences listed in the JSON are retained: texture content/alpha distribution, lighting, fog/tint, culling behavior, offscreen composition and timer boundaries. These remain **unmatched references**. No ExoJS/Three speed ratio is derived. The production qualification harness must use common inputs, matching output and both idiomatic and optimized references.

## Reproduction

Use the recorded command in each `execution.json`, substituting a local Chromium executable and the pinned external Three module path. To reproduce the recorded source exactly:

```sh
git switch --detach c2356b902668eaf17f6a9020c5de4f29499f9fea
git apply /absolute/path/to/selected-run/source.patch
pnpm install --frozen-lockfile
pnpm build:tooling
```

Run the correctness command first and preserve its nonzero exit. Do not treat benchmark completion as a successful correctness verdict. For future physical RTX 5070 Ti qualification use the production harness and a corrected production Core, record the actual hardware adapter, isolate the timing run, and retain every raw frame and matched-output receipt. No new physical measurement is claimed here.
