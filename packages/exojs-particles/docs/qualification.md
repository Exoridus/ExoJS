# Particle evolution qualification

This record qualifies the particle changes with production JavaScript, native WebGL2 transform feedback and WebGPU compute on **SwiftShader software rendering**. It does not qualify a physical GPU, claim a rendered frame rate, or measure GPU execution duration. The native examples and remaining repository gate results are recorded separately.

## Exact measured inputs

The matched benchmark ran on 7 December 2026, 13:11:42–13:12:52 Europe/Berlin. It completed all **72 cells and 360 timed repetitions** using Node 24.22.3 and Chromium **158.0.8127.0**.

| Input                              | Baseline                                                           | Candidate                                                          |
| ---------------------------------- | ------------------------------------------------------------------ | ------------------------------------------------------------------ |
| Source HEAD recorded when measured | `225df732e1b588209589df78e770df2dbe3dcb55`                         | `225df732e1b588209589df78e770df2dbe3dcb55`                         |
| Working tree                       | Clean                                                              | Dirty implementation snapshot; a final commit had not been created |
| Production ESM manifest SHA256     | `143ab3c2bf8e6c3e5fae1b7efa20d67ce8432ec1dfc448a192302995e7827480` | `74833dff70ffe19234e1cfbef38e03c2a37173e53a27c64e68ee2fd7f26fcbc0` |
| ESM JavaScript files               | 1,017                                                              | 1,031                                                              |
| Sum of those JavaScript files      | 7,112,557 bytes                                                    | 7,191,669 bytes                                                    |

The candidate HEAD alone does **not** identify the measured implementation. The complete per-file production output manifest in the raw results identifies that snapshot. Its aggregate SHA256 hashes sorted records of relative path, byte length and per-file SHA256, separated exactly as the benchmark script specifies. These aggregate ESM byte totals include unrelated entry points and are not consumer bundle sizes.

The accompanying qualification archive retains the following evidence rather than adding large generated manifests to the source tree:

- `benchmark.json`: all raw cells, repetitions, adapter identities and production manifests.
- `benchmark-summary.csv`: every baseline/candidate comparison, including CPU results, upload bytes and buffer allocations.
- `feature-costs.json` and `feature-cost-summary.csv`: all 31 candidate CPU feature cells, 155 repetitions, structural assertions, typed-array accounting and the production manifest.
- `native-particle-wgsl.log`: native WGSL compilation and transfer parity.
- `native-particle-glsl.log`: native GLSL compilation.
- `ci-initial/glsl-inventory-followup.log`: the complete 230-case native GLSL inventory after registering the generated simulation link pairs.
- `ci-initial/unit.junit.xml` and `ci-initial/naga-results.json`: the required Naga 26.0.0 suite, including individual authored/stripped particle results.
- `ci-initial/webgpu.log`: the successful pinned CI WebGPU suites and their software-adapter identity.
- `bundle-size.json`: separate bundle measurements.
- `baseline-death-control.log` and `candidate-death-control.log`: controlled reproduction of the existing rendered death callback failure, with matching failure screenshots.
- `hardware-guard.json` and `hardware-guard.log`: an intentionally rejected hardware qualification attempt on SwiftShader.

Preserve the qualification archive together with the reviewed source revision.

The pinned Playwright Chromium download returned HTTP 403 in this environment. The available `/usr/bin/chromium` launcher had no executable behind it. Qualification used an explicitly selected headless binary extracted from `@sparticuz/chromium@158.0.0`, without changing repository browser configuration or pretending it was the pinned Playwright revision. The benchmark records the exact executable, browser version and arguments.

Native identity was:

```json
{
  "webgpu": {
    "vendor": "google",
    "architecture": "swiftshader",
    "device": "",
    "description": "",
    "isFallbackAdapter": true
  },
  "webgl2": {
    "vendor": "Google Inc. (Google)",
    "renderer": "ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)"
  }
}
```

No physical GPU device was available.

## Benchmark method

The reusable TypeScript harness is [`scripts/perf/particle-transfer-benchmark.ts`](../../../scripts/perf/particle-transfer-benchmark.ts), with its self-contained browser workload in [`particleTransferCell.ts`](../../../scripts/perf/particleTransferCell.ts). It serves separately built production ESM trees under separate URLs, imports the actual native particle system and checks the selected simulation backend. The WebGL2 path installs the native particle extension renderer and uses the ordinary transform-feedback state. The WebGPU path requests a real adapter and device. No mock simulation is timed.

There are three backends, four capacities (128, 4,096, 32,768 and 131,072), three scenarios and two revisions. Each cell has one untimed warmup, one separately instrumented structural sample and five timed repetitions. Baseline/candidate execution order alternates per scenario pair. Cross-origin isolation enables the browser's finer timer resolution. Native `queue.writeBuffer` and `bufferSubData` instrumentation is restored before timed repetitions.

The scenarios are:

- **Dense:** clear the system, initialize every slot through public `emit()` writers, then update by 1/64 second.
- **Sparse:** populate the system with every fourth lifetime set to 1/8 second, expire that quarter, drain pending GPU work, then refill the holes and update. GPU survivors retain their device-integrated state; the CPU implementation uses its ordinary compacted storage.
- **Expiry:** initialize all particles with a 1/4-second lifetime, advance by 1/8 second, drain pending GPU work, then measure the second 1/8-second update that expires the population.

CPU spawn and update submission have separate `performance.now()` intervals. A WebGL fence or `queue.onSubmittedWorkDone()` drains work **outside** those intervals. The benchmark does not render the population, time a whole frame, time GPU execution or exercise death readback callbacks. Initialization, pipeline compilation and upload instrumentation are excluded from the timed repetitions. The separate `firstUseMs` field measures the first empty update after backend initialization; it is not a measurement of every application startup or lazy-pipeline stall.

Medians use the third sorted repetition. With only five repetitions, the recorded empirical p95 is the maximum repetition. Tail values and small effects remain noisy; the raw measurements are retained so individual outliers and regressions are visible. Other build/test jobs and browser captures were idle during the 70.383-second measurement window.

## Measured submission cost

Times below are milliseconds on this software-adapter host. Upload calls include the WebGPU simulation uniform. The full CSV also includes the 128-particle workload and separate spawn timing.

| Backend | Capacity | Workload | Upload calls baseline → candidate | Update median ms baseline → candidate | Update empirical p95 ms baseline → candidate |
| ------- | -------: | -------- | --------------------------------: | ------------------------------------: | -------------------------------------------: |
| webgl2  |    4,096 | dense    |                        4,096 → 16 |                         2.005 → 0.565 |                                2.660 → 5.520 |
| webgl2  |    4,096 | sparse   |                     1,024 → 1,024 |                         0.550 → 0.575 |                                7.530 → 0.940 |
| webgl2  |    4,096 | expiry   |                     4,096 → 4,096 |                         2.295 → 2.035 |                                4.955 → 2.440 |
| webgl2  |   32,768 | dense    |                      32,768 → 128 |                        15.080 → 1.295 |                               15.290 → 3.680 |
| webgl2  |   32,768 | sparse   |                     8,192 → 8,192 |                         3.460 → 4.285 |                                4.375 → 4.800 |
| webgl2  |   32,768 | expiry   |                   32,768 → 32,768 |                       19.085 → 15.255 |                              51.820 → 18.965 |
| webgl2  |  131,072 | dense    |                     131,072 → 512 |                        63.985 → 4.925 |                               86.620 → 5.315 |
| webgl2  |  131,072 | sparse   |                   32,768 → 32,768 |                       16.310 → 19.060 |                              17.835 → 20.680 |
| webgl2  |  131,072 | expiry   |                 131,072 → 131,072 |                       75.340 → 60.960 |                              99.465 → 65.870 |
| webgpu  |    4,096 | dense    |                      24,577 → 113 |                         8.190 → 0.690 |                                9.170 → 0.780 |
| webgpu  |    4,096 | sparse   |                     6,145 → 7,169 |                         1.125 → 1.205 |                                1.300 → 1.275 |
| webgpu  |    4,096 | expiry   |                         4,097 → 3 |                         0.765 → 0.145 |                                1.950 → 0.255 |
| webgpu  |   32,768 | dense    |                     196,609 → 897 |                        36.605 → 2.135 |                               39.435 → 2.375 |
| webgpu  |   32,768 | sparse   |                   49,153 → 57,345 |                        8.550 → 10.245 |                              10.980 → 12.350 |
| webgpu  |   32,768 | expiry   |                        32,769 → 3 |                         6.335 → 0.730 |                                6.960 → 0.815 |
| webgpu  |  131,072 | dense    |                   786,433 → 3,585 |                       659.555 → 8.775 |                             804.125 → 10.525 |
| webgpu  |  131,072 | sparse   |                 196,609 → 229,377 |                       33.890 → 40.465 |                              73.255 → 52.935 |
| webgpu  |  131,072 | expiry   |                       131,073 → 3 |                        26.840 → 2.870 |                               31.150 → 3.335 |

### What improves

Adjacent new slots share staging ranges of at most 256 particles. WebGL2 needs one buffer upload per range. WebGPU needs seven channel uploads per range plus a simulation uniform, compared with six per particle in the baseline. At 131,072 dense particles, the measured call count falls from 131,072 to 512 on WebGL2 and from 786,433 to 3,585 on WebGPU. This establishes a reduction in host API work for these bursts; it does not establish a corresponding rendered-frame or GPU-time speedup.

Expiry remains host-authoritative. The WebGPU path transfers a bounded batch of slot commands and marks them in a separate compute pass before the existing simulation pass. At 131,072 expiries it submits three buffer writes instead of 131,073. The ordinary visual path adds no GPU readback. WebGL2 retains one marker upload per expired particle, with the binding captured and restored once for the batch; its upload count is unchanged.

### Costs and regressions

The stable seed is not free. WebGL2 upload payload grows from 80 to 84 bytes per spawned particle. WebGPU grows from 52 to 60 bytes. The seventh WebGPU upload carries two exactly representable 16-bit numeric halves in the reserved tail of the timing buffer; this preserves every seed bit and the existing per-particle `vec2<f32>` timing expression contract without a ninth storage binding.

Sparse uploads deliberately do not fill holes with stale host copies of live GPU state. In the 131,072-capacity quarter-refill scenario, WebGPU calls grow from 196,609 to 229,377 and median update submission grows from 33.890 to 40.465 ms (about 19.4%). WebGL2 upload calls are unchanged and its median grows from 16.310 to 19.060 ms. CPU timings are mixed; no broad CPU speedup is claimed. Dense batching should not be presented as a universal improvement for arbitrary sparse emission.

The expiry scatter trades payload and an extra dispatch for fewer host writes. The large WebGPU expiry case transfers 1,048,608 bytes instead of 524,304. This policy has not been tuned on physical hardware. Draw-call count, overdraw and shader execution speed are outside this benchmark. The CPU feature measurements below cover bounded sub-emission and trail construction separately. Many independent small emitters, deep event chains, rendered trail histories and heavy custom GPU modules still need representative measurements.

## Production CPU feature costs

The additional harness [`scripts/perf/particle-feature-benchmark.ts`](../../../scripts/perf/particle-feature-benchmark.ts), with its browser workload in [`particleFeatureCell.ts`](../../../scripts/perf/particleFeatureCell.ts), measures actual production classes without constructing a renderer or GPU device. It completed **31 cells and 155 timed repetitions** on 7 December 2026, 13:47:44–13:47:51 Europe/Berlin, using the same Node and Chromium versions. Other test, build and capture jobs were idle during this 6.784-second window.

The recorded source revision is `7b6ae466bd477cccad659546a851b850ad0b8879`. The working tree contained validation-only edits, and its production ESM manifest is `74833dff70ffe19234e1cfbef38e03c2a37173e53a27c64e68ee2fd7f26fcbc0`, exactly matching the candidate artifact measured above. These are candidate-only costs for explicit fixtures, not baseline speedups, GPU costs or rendered frame rates. Every raw repetition and structural count is retained in `feature-costs.json`.

Fixtures use seed `0x71A1B00B` and, for simulation, an exact 1/64-second step. Sampling and correspondence perform three untimed warmup operations, then five timed single operations. Input pixel/geometry creation is outside sampling timing; input shapes are outside correspondence timing. Shape counts are asserted. The pixel fixture contains opaque generated colored pixels with transparent padding, the path is a closed eight-vertex star, and the surface is a two-triangle square. Correspondence measures the native index, spatial and seeded shuffle strategies.

Times in these tables are **median / empirical p95 milliseconds per operation**. With five repetitions the empirical p95 is the largest repetition. Small setup costs are visibly nonmonotone across sizes, and the short warmup does not establish fully stabilized JIT or garbage-collection behavior. These observations should not be used to rank correspondence strategies independently of their different visual semantics.

| Setup operation        |  1,000 points |  10,000 points |   100,000 points |
| ---------------------- | ------------: | -------------: | ---------------: |
| Pixel sampling         | 2.070 / 4.905 |  1.605 / 1.870 |  13.665 / 17.785 |
| Path sampling          | 0.360 / 0.590 |  3.770 / 4.260 |  19.465 / 25.580 |
| Triangle sampling      | 0.410 / 0.650 |  1.840 / 2.535 |  11.485 / 17.810 |
| Index correspondence   | 0.395 / 0.655 |  3.520 / 3.990 |  49.245 / 56.595 |
| Spatial correspondence | 0.840 / 3.630 | 7.680 / 12.670 | 95.345 / 112.005 |
| Shuffle correspondence | 0.245 / 0.470 |  3.625 / 7.440 |  21.120 / 23.255 |

The update control runs native CPU integration with no update module. The morph cell includes integration, `MorphToShape`, color blending and ordinary system bookkeeping, with progress 0.375 and dispersion 40. Mapping construction is outside the interval. Each cell has 16 warmup steps; each reported repetition averages 16 updates. At 100,000 points, spatial correspondence setup took a median 95.345 ms and the morph update took 8.230 ms. This fixture supports creating and reusing immutable mappings before playback rather than reconstructing them every update.

| CPU system update            | 1,000 particles | 10,000 particles | 100,000 particles |
| ---------------------------- | --------------: | ---------------: | ----------------: |
| Integration control          | 0.0128 / 0.0325 |  0.1116 / 0.1616 |   1.1678 / 1.3400 |
| Morph, including integration | 0.1250 / 0.1594 |  0.8409 / 0.8906 |  8.2300 / 15.1950 |

The event cells use real `SpawnOnEvent` subscriptions and two-child `BurstSpawn` emission with inherited velocity, rotation, scale, color and seed. Both fixtures produce four candidate events per parent per step: periodic interval 1/256 second, or distance spacing 0.5 at speed 128. Event capacity is 256 and child capacity is 512. Each step asserts exactly 256 delivered events and 512 children, with 3,744 dropped events at 1,000 parents or 39,744 at 10,000. Timing includes parent update, bounded sub-emission and clearing the child system before the next step; it does not advance child simulation. Eight warmup steps precede five repetitions of eight steps each.

Trail cells use 32 history points per particle, distance sampling, two-second retention, native width/color curves and texture repetition. The history is filled before timing. Each repetition averages 16 history-recording and styled-geometry builds; particle simulation advances outside each timed interval. The 100-particle fixture produces 6,598 vertices and the 1,000-particle fixture produces 65,998. Swept geometry uses 128 history entries and rotating/moving endpoint pairs; each operation includes the native `update()` and `sample()` rebuilds, producing 768 vertices. It averages 64 operations per repetition after prefill and warmup. No geometry upload or draw is included.

| Bounded events or geometry          |        Population / history | Median ms | Empirical p95 ms |
| ----------------------------------- | --------------------------: | --------: | ---------------: |
| Periodic sub-emission               |               1,000 parents |    0.2675 |           0.4781 |
| Periodic sub-emission               |              10,000 parents |    0.8244 |           0.9244 |
| Distance sub-emission               |               1,000 parents |    0.3169 |           0.4025 |
| Distance sub-emission               |              10,000 parents |    2.2156 |           2.7637 |
| Particle trail history and geometry |   100 particles × 32 points |    0.5556 |           0.6522 |
| Particle trail history and geometry | 1,000 particles × 32 points |    5.8909 |           6.9294 |
| Swept trail update and sampling     |         128 history entries |    0.0520 |           0.0605 |

### CPU feature memory accounting

The harness records component typed-array payloads from implementation formulas and actual geometry buffer lengths. These are not measurements of process memory, peak heap use or allocation frequency. JavaScript objects, construction temporaries and system/renderer bookkeeping are excluded unless explicitly listed.

| Component                                  | Typed-array payload                                                            |
| ------------------------------------------ | ------------------------------------------------------------------------------ |
| `ParticleStorage` numeric channels         | `61 × capacity` bytes                                                          |
| One immutable sampled shape                | `12 × points` bytes                                                            |
| Correspondence-owned source and target     | `24 × points` bytes; retained input shapes are another `24 × points`           |
| Morph lookup data                          | `24 × padded texture width × height` bytes; 2,408,448 bytes for 100,000 points |
| Event observation state per subscription   | `33 × parent capacity` bytes; bounded JavaScript snapshot queue excluded       |
| Particle trail history and row bookkeeping | `12 × particle capacity × history points + 48 × particle capacity` bytes       |
| Particle trail scratch                     | `20 × (history points + 1)` bytes                                              |
| Swept trail history/path plus geometry     | `48 × (2 × history capacity + 1) + 120 × history capacity` bytes               |

At 1,000 particles and 32 trail points, history/bookkeeping uses 432,000 bytes, scratch uses 660 bytes, and the reusable output buffer allocates 2,097,152 bytes for 1,319,960 active bytes. Its particle storage adds 61,000 bytes. The 128-entry swept trail has 27,696 bytes of these typed arrays. Event cells additionally allocate particle storage for the 512-child capacity, and their queue remains bounded at 256 events despite the larger candidate event population.

## Buffer and bundle accounting

The following buffer figures describe the 131,072-capacity cells. WebGPU records native `createBuffer` allocation sizes for the particle device, including simulation, instance output and uniform buffers; the expiry command buffer is allocated lazily. These fixed-capacity cells reuse the buffers after warmup. WebGL2 counts its two simulation buffers from the actual native instance stride. Neither figure estimates textures or driver overhead; the WebGL2 figures also exclude backend/renderer buffers. Host typed arrays and event queues are outside these numbers.

| Buffers                                  | Baseline bytes | Candidate bytes |
| ---------------------------------------- | -------------: | --------------: |
| WebGL2 simulation ping-pong buffers      |     20,971,520 |      22,020,096 |
| WebGPU dense cell                        |     12,058,656 |      13,107,232 |
| WebGPU quarter-expiry/sparse-refill cell |     12,058,656 |      13,369,392 |
| WebGPU full-expiry cell                  |     12,058,656 |      14,155,824 |

Separate bundle measurements used **esbuild 0.28.2**, ESM bundling/minification, all selected exports retained, the Core and renderer SDK treated as external, and **gzip level 9**. The ordinary-particle selection retained `ParticleSystem`, `QuadParticles`, `RateSpawn` and `ApplyForce`. These are controlled comparison bundles, not the repository's size-limit fixture numbers.

| Artifact                      | Baseline bytes / gzip bytes | Candidate bytes / gzip bytes | Gzip change |
| ----------------------------- | --------------------------: | ---------------------------: | ----------: |
| Full particle export surface  |            114,412 / 31,744 |             157,635 / 43,682 |     +11,938 |
| Ordinary particle selection   |             54,877 / 16,534 |              69,065 / 20,391 |      +3,857 |
| Existing production Core file |         1,767,019 / 473,139 |          1,767,019 / 473,139 |           0 |

The production Core file is byte-identical, SHA256 `ce2fab9b23cb573024f78157c13d84c9efaaad869e5f32a3ed6d53c65f6f9d14`. Optional particle functionality has not entered that production Core file. The repository's seven existing size budgets passed separately; their measurement method must not be mixed with the table above.

## Correctness and browser qualification

The dedicated native test reads actual transform-feedback and compute output buffers and compares them with CPU execution. It covers:

- A 700-particle dense burst, clear/reuse and seeds including `0xFFFFFFFF`, `0x7F800001` and other values that would be unsafe to transport through arbitrary float/NaN bitcasts.
- A custom WGSL module using the legacy `timing[idx].xy` vector expression.
- Sixteen sparse expiries with exact terminal device positions, lifetime values, color and untouched survivor slots.
- A 1,200-point two-dimensional morph table, crossing the 1,024-texel row boundary, progress endpoints and intermediate dispersion, modulo target selection for full-width unsigned seeds, and straight-alpha authored color parity (at most one channel byte rounding difference).
- Plane reflection, radius and friction against an independent numerical result: after the fixture's first two steps the particle is at `(0.875, 2.5)` with velocity `(3, 4)`; its terminal half-second state is `(1.625, 3.5)`.

On the selected Chromium/SwiftShader environment, all four native transfer/parity tests passed. The WGSL inventory adds nine real generated programs: expiry, empty/morph/collision/morph-plus-collision with death reporting both disabled and enabled. Both authored and production-stripped forms passed compilation, giving 18 compiler cases. The combined selected run passed **22 tests**; its 84 other tests were excluded by the `particle` name filter. The first selected GLSL run passed 18 tests. A subsequent complete native GLSL inventory passed **230 of 230 tests**, including the four generated particle vertex programs and their authored/stripped links to the existing simulation fragment shader. That complete run used the same explicit Chromium 158.0.8127.0 / SwiftShader override and is retained in `ci-initial/glsl-inventory-followup.log`. The runtime and tests share the same internal shader composer, avoiding an independent copied shader template that could drift from production.

The focused GPU unit/module suites passed 91 tests after the backend changes. The final package run subsequently passed 435 tests. The test-tree typecheck reported 1,570 source files checked with zero errors; script typecheck, source hygiene and JavaScript-file policy checks also passed. Final consolidated repository gates and publication status belong in the release report.

### Independent compiler and pinned CI browser evidence

The [initial CI run for revision `7b6ae466bd477cccad659546a851b850ad0b8879`](https://github.com/Exoridus/ExoJS/actions/runs/47821042891) restored the pinned **Naga 26.0.0** compiler and invoked unit tests with `EXOJS_REQUIRE_NAGA=1`. Its retained JUnit artifact reports **84 tests, zero failures, zero errors and zero skips** for `test/rendering/wgsl-naga-validation.test.ts`. All **18 particle cases** passed: expiry and each empty/morph/collision/combined program, with the applicable death-reporting variants, in both authored and stripped forms. `ci-initial/naga-results.json` lists the individual case results. This is independent compiler evidence in addition to native browser pipeline compilation.

The same revision's required pinned-browser WebGPU CI lane also passed: **Core 148 files / 1,194 tests** and **Media 2 files / 16 tests**. The preflight records the `google / swiftshader` adapter, so this is software-renderer qualification. It includes the repository's actual required runtime suites, and is distinct from the alternate-browser local results below. The successful WebGPU job and compiler suite do not imply that every job in the initial CI run passed; integration fixture corrections and the final aggregate gate status are recorded in the release report.

### Local environment and physical qualification limits

The broader existing rendered death/parity browser suites did not complete successfully with the alternate local software browser. Observed errors included WebGPU `mapAsync` reporting `A valid external Instance reference no longer exists`, followed in some runs by WebGL context loss/fallback. A controlled rerun of the first existing test whose name starts `a death callback sees where` failed identically on the untouched baseline at `225df732e1b588209589df78e770df2dbe3dcb55` and the candidate. Both used the same executable and byte-identical untracked browser override, ran one browser at a time, and failed at the same assertion: no death callback arrived where one was expected. Each selected run recorded one failed case and eight cases excluded by the name filter. The two retained logs and screenshots document that specific blocker; they do not prove a cause for the missing callback. That controlled baseline failure limits what can be inferred from this local browser setup. The pinned CI software WebGPU pass above supplies broader runtime evidence; physical GPU qualification remains open.

The Naga 26.0.0 CLI and Cargo/Rust were unavailable locally, so the selected local run skipped those 18 cases. Available npm `naga-wasm` releases used Naga 30 and were not substituted for the required compiler. The subsequent pinned Naga CI results above close the independent compiler gap for the reviewed revision; the command below remains the reproducible local check.

## Local and RTX 5070 Ti reproduction

Build the baseline and candidate in separate checkouts with the same lockfile/toolchain and production build settings. Do not compare development Vite code with production output. Then run from the candidate checkout:

```sh
node scripts/perf/particle-transfer-benchmark.ts \
  --baseline /path/to/baseline/dist \
  --candidate ./dist \
  --output particle-transfers.json \
  --counts 128,4096,32768,131072 \
  --modes cpu,webgl2,webgpu \
  --repetitions 5 \
  --require-hardware \
  --expected-adapter "5070 Ti"
```

The hardware option rejects identified software adapters and unverified hardware identities. This rejection was exercised against the available SwiftShader adapter: the guard exited nonzero with the recorded adapter identity, marked the report `failed`, and measured no cells. The expected-adapter option must match the identity exposed by both selected GPU paths. If a browser hides the marketing name, independently verify the selected GPU in its diagnostics, then use the exact exposed vendor/device identifier and preserve the complete report. A failure to expose a verifiable adapter is a failed qualification attempt. The script does not silently treat SwiftShader as physical hardware. Omit these two hardware options only for explicitly labeled software runs.

Use the repository-pinned Playwright browser normally. `--browser /absolute/path/to/chromium` is an explicit alternate-binary override whose version is recorded. Keep the machine otherwise idle, retain every repetition, and repeat complete runs when comparing small timing differences. For a useful physical result, additionally record OS, driver version, power mode and the exact GPU selected by browser diagnostics.

Reproduce the candidate CPU feature costs independently of adapter selection:

```sh
node scripts/perf/particle-feature-benchmark.ts \
  --dist ./dist \
  --output particle-feature-costs.json \
  --repetitions 5
```

The optional `--smoke` flag runs one repetition per selected cell and explicitly marks its timings as non-reportable. It is intended to validate invocation and structural assertions before scheduling an idle measurement window.

Run the named shader/parity tests with the repository's normal browser configuration:

```sh
EXOJS_CHROMIUM_WEBGPU_WORKERS=1 pnpm exec vitest run \
  --project=browser-webgpu \
  test/rendering/browser/webgpu-shader-compile.test.ts \
  test/rendering/browser/webgpu-particle-transfers.test.ts \
  -t particle

pnpm exec vitest run --project=browser-webgl-chromium \
  test/rendering/browser/webgl2-shader-compile.test.ts -t particle

cargo install naga-cli --version 26.0.0 --locked
EXOJS_REQUIRE_NAGA=1 pnpm exec vitest run --project=exojs \
  test/rendering/wgsl-naga-validation.test.ts -t particle
```

The local software run used an untracked configuration that changed only Chromium's executable and SwiftShader launch arguments. Hardware qualification must inspect the selected adapter and avoid copying software-forcing flags. After the focused cases, run the full required browser suites and repository gates, including the rendered death/parity cases that this environment could not qualify. Review the native Playground motion at several zoom levels and directions and retain PNG/video evidence with exact production manifests.
