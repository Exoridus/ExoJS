# Native Basis qualification tools

These are development tools. Their native encoder executable, Node worker bridge and compiled reference do not belong in production texture-loading distributions. Run measurements with fixture generation, builds, tests and other benchmarks idle.

The [6b727fc execution checkpoint](https://github.com/Exoridus/ExoJS/blob/3cd98dd2ba3dc7c765b1dd05cc2ec2c8030b6283/scripts/qualification/results/native-basis/checkpoint-6b727fc-2026-12-06.md) records successful main CI and native captures alongside the separate preserved Playground input failure. Subsequent exact-head results belong in the Draft PR; a historical checkpoint does not certify later changes.

## Reproduce the 4096x4096 corpus

The official 32-bit web encoder at revision `99f52d63aa6799cbdaecfe977111dc5ec3b31d47` rejects ETC1S and UASTC sources larger than 12 * 1024 * 1024 texels before encoding. A 4096x4096 source exceeds that guard. The guard is in [`webgl/transcoder/basis_wrappers.cpp`](https://github.com/BinomialLLC/basis_universal/blob/99f52d63aa6799cbdaecfe977111dc5ec3b31d47/webgl/transcoder/basis_wrappers.cpp); it does not limit the native library.

`native-basis-encoder.ts` downloads that exact revision, verifies the source archive SHA-256, builds the unchanged native library, and compiles the adjacent small raw-RGBA driver. The driver applies the same parameters as `generate-native-basis-corpus.ts`: ETC1S quality 255, upstream default UASTC effort, one encoder thread, authored mip generation, matching transfer/perceptual/mip settings, explicit alpha handling, and optional KTX2 Zstandard supercompression. It reads the original deterministic RGBA bytes without an image-file conversion.

The command uses a GNU-compatible C++17 compiler, CMake 3.20 or newer, and `tar`. Run from the repository root:

```sh
node --import tsx scripts/qualification/native-basis-encoder.ts \
  --sizes 4096 --patterns detail,atlas \
  --output .workspace/basis-performance-native-4096
```

`--cmake` and `--cxx` select installed executables; `--jobs` controls build parallelism. Encoding remains single-threaded. `--sizes`, `--patterns` and `--modes` accept comma-separated values. For example, `--sizes 64` reproduces the small control corpus with the same driver. The tested Linux toolchain used GCC 14.2.0 and CMake 4.5.1. A local CMake installation can be selected explicitly:

```sh
python3 -m pip install --no-deps --target .workspace/basis-native-encoder/tools cmake==4.5.1
node --import tsx scripts/qualification/native-basis-encoder.ts \
  --cmake .workspace/basis-native-encoder/tools/cmake/data/bin/cmake \
  --sizes 64 --output .workspace/basis-native-encoder/control
```

The output manifest records source revision/archive hash, driver/library/executable hashes, compiler and CMake versions, build commands, exact source-pixel hashes, image dimensions, source profiles, output hashes and generation durations. The six 64x64 detail/atlas control files produced by the tested native toolchain matched the pinned WASM encoder's existing KTX2 files byte-for-byte, including authored mip payloads and metadata. Encoding duration is fixture-generation provenance, not runtime transcoding performance.

## Exercise real Node worker threads

First verify the two actual worker implementations without collecting performance samples:

```sh
node --import tsx scripts/qualification/native-basis-worker-performance.ts \
  --inputs test/fixtures/basis-native/corpus \
  --files detail-64x64-uastc-zstd.ktx2,atlas-64x64-etc1s.ktx2 \
  --targets 6,13 --verify-only
```

The runner bundles the current native worker, reference worker, and `BasisKtx2Runtime`. The Node bridge supplies message ports and local reference-WASM file loading; the browser worker sources remain unchanged. Source buffers pass through the real runtime queue and copy/transfer path. All returned authored levels must match the independent reference before warm measurements; measured outputs are checked again afterwards.

To measure the large corpus after generation:

```sh
node --import tsx scripts/qualification/native-basis-worker-performance.ts \
  --inputs .workspace/basis-performance-native-4096 \
  --targets 6,13 --repetitions 5 --warmups 2 --queue 4 \
  --output .workspace/native-basis-worker-performance.json
```

The JSON retains every repetition and its epoch timestamps instead of only an aggregate. It records an explicit `in-progress`, `complete` or `failed` status, source/bundle hashes and input-manifest hash. Native/reference order alternates. Cold samples create fresh threads inside the measured parent-thread interval; warm samples reuse initialized threads and create fresh per-texture state/output. Filesystem caches are not cleared.

The report separates these measurements:

- Fresh-worker initialization through the `ready` response, and first-texture completion.
- Warm end-to-end texture latency, synchronous submission time, worker time until posting its reply, dispatch delay and result delivery delay. Reference `KTX2File.close()`/`delete()` run after posting the successful result; their cleanup cost is not included in the worker-until-reply field.
- Serialized queue throughput through `BasisKtx2Runtime`, with exact output verification.
- Source-copy time and transferable round trips for filled synthetic buffers from zero to 16 MiB.
- Observed gaps of a nominal 1 ms parent-thread timer, including source-copy work and scheduler noise.
- Separate untimed memory snapshots immediately before posting the result, before reference `KTX2File` cleanup. They are not peak-live-temporary measurements. Garbage collection is not forced. Node reports RSS for the entire process and the other counters for the current thread; see [Node's memory usage documentation](https://nodejs.org/api/process.html#processmemoryusage).
- Promise-abort rejection latency, delivery of the cancel message to the worker, and actual worker cleanup acknowledgement latency. `abortToWorkerCleanupMs` ends when the parent receives the acknowledgement, including return-message delivery; `cancelReceiptToWorkerCleanupMs` measures worker-local processing after receipt of cancellation. A texture that completed before the abort is identified separately; it does not count as a successful in-progress cancellation measurement.

The Node bridge uses `performance.timeOrigin + performance.now()` for cross-thread timestamps; [Node defines the origin as process start](https://nodejs.org/api/perf_hooks.html#performancetimeorigin). Timer observations and transfer costs are specific to Node and the measured host. They establish CPU worker behavior and ownership, and do not establish browser scheduling, GPU uploads, RTX 5070 Ti performance or lower-end-device qualification.

For a focused scheduling diagnosis, `--cancellation-only` skips cold/throughput measurements and additionally counts the worker's `MessageChannel` checkpoint posts. This extra instrumentation is disabled in ordinary measurements:

```sh
node --import tsx scripts/qualification/native-basis-worker-performance.ts \
  --inputs .workspace/basis-performance-native-4096 \
  --files detail-4096x4096-uastc.ktx2 --targets 13 \
  --repetitions 3 --warmups 1 --cancellation-only \
  --output .workspace/native-basis-worker-cancellation.json
```

Node v24.22.3 can drain 1000 successive messages from one port before servicing another port; see [`MessagePort::OnMessage` in the matching Node source](https://github.com/nodejs/node/blob/v24.22.3/src/node_messaging.cc). A chain of codec checkpoint messages can therefore delay receipt of a parent-port cancellation despite yielding after each bounded block batch. The diagnostic separates that delivery delay from the interval between worker receipt and actual cleanup. Browser task scheduling requires its own measurements.

## Measure process peak resident memory

Run the memory-only harness separately from latency benchmarks, with other local builds, encoders and tests idle:

```sh
node --import tsx scripts/qualification/native-basis-memory.ts \
  --inputs .workspace/basis-performance-native-4096 \
  --targets 6,13 --repetitions 3 \
  --output .workspace/native-basis-memory-4096.json
```

The runner prebundles the unchanged workers/runtime and prepares independent output digests before measurement. Each source/target/implementation repetition then runs in its own plain-Node child and real worker. It records the OS-reported process high-water RSS and explicit current parent/worker memory snapshots through input validation, ready, transfer, result, post-finally cleanup and awaited worker termination. Inputs and every authored output mip must match their retained hashes. The six authentic 4096-square fixtures and two targets produce 72 measured fresh children at three repetitions. `NODE_OPTIONS` must be unset so inherited loaders, profilers or heap flags cannot silently alter those children.

Absolute process high-water RSS includes the Node process, runtime, worker, inputs, outputs, JIT code and other resident pages. It is not exact peak-live temporary allocation or GPU memory, and a baseline subtraction does not make it either. There are no timing claims or forced collections in this run. [The memory report](https://github.com/Exoridus/ExoJS/blob/3cd98dd2ba3dc7c765b1dd05cc2ec2c8030b6283/scripts/qualification/results/native-basis/memory.md) records measured populations and limitations. `native-basis-memory-smoke.ts` checks small real workers and malformed evidence metadata before a large run.

## Browser GPU qualification

The native/reference differential suites use ExoJS's existing renderer probes and separate real workers:

```sh
pnpm exec vitest run test/rendering/browser/webgl2-ktx2-native.test.ts --project browser-webgl-workloads
pnpm exec vitest run test/rendering/browser/webgpu-ktx2-native.test.ts --project browser-webgpu-workloads
```

Each backend has 88 rendering/source cases covering all current compressed-format variants, compatible source profiles, RGBA fallback, odd extents, premultiplied metadata, authored mips, filtering, alpha composition and the expanded visual corpus. The additional format-level probes include independent authored-mip and numerical color oracles. Formats unsupported by the actual device skip explicitly as unqualified. Exact target bytes, matched GPU readbacks and compressed GPU-memory accounting are checked.

A separate browser-worker cancellation case brings each backend entry to 89 named cases. It warms the actual native worker, then transcodes a valid 4096x4096 single-mip UASTC image made by repeating one authored block. A development-only wrapper counts successfully decoded blocks and acknowledges the first block; the parent aborts 10 ms after receiving that acknowledgement. The test requires cancellation before completing the only mip and exact recovery in the same worker. Structured `NATIVE_BASIS_BROWSER_CANCELLATION` output records the browser user agent, observed block progress, promise-abort latency, cancellation-message delivery and cleanup acknowledgement. These instrumented measurements have no fabricated timing acceptance threshold and do not constitute a GPU or production frame-time benchmark. Keep actual execution evidence separate from the presence of these tests.

## Run the native Texture Transcoding Lab

Build the engine, then start the lab from the repository root:

```sh
pnpm build
node --import tsx scripts/qualification/native-basis-lab.ts --port 34157
```

Open `http://127.0.0.1:34157`. The lab builds a private copy of the engine package and uses its ordinary `Application` asset loader for the displayed native texture. Separate development workers produce the matched reference bytes and the RGBA reference. The lab builds and serves the official reference from its development sources.

The native canvas shows original pixels, decoded reference pixels, the reference compressed target and the ordinary-loader native target. Controls select the actual backend, source encoding, compatible GPU format, authored mip, nearest/linear/trilinear filtering, fractional minification and a shared detail window. All four columns use ExoJS rendering. Explicit source-preview mips are generated in a separate worker; they are a diagnostic box-filtered reference, not a claim to reproduce the encoder's authored mip filter. GPU readback, alpha/color metadata, exact block equality, dimensions, output/source bytes, capabilities and end-to-end worker durations are reported separately. An empty render or backend error fails the qualification state.

The default six-pattern corpus includes a transparent atlas, normal-map channels, transparent edges, gradients, pixel art and detailed content. `--corpus <directory>` accepts another generated manifest, including the larger performance inputs. Four comparison textures and readback images have a higher memory cost than an ordinary single-texture load; lab memory is not a production loading-memory benchmark.

Capture the lab on both backends in a separate terminal:

```sh
node --import tsx scripts/qualification/native-basis-browser.ts --backend webgl2 --output .workspace/visual-review/current/native-basis/webgl2
node --import tsx scripts/qualification/native-basis-browser.ts --backend webgpu --output .workspace/visual-review/current/native-basis/webgpu
```

The runner visits every compatible target actually supported by the device, checks multiple authored mips and all three filters, includes fractional LOD, and writes matched PNGs plus responsive-layout stills. It checks the actual storage format against each explicit request and requires compressed automatic selection when compatible formats and block-aligned extents permit it. Every case retains requested selection, parsed dimensions, actual target, generation, actual adapter, candidate source stamp and bundle hashes. `evidence.json` explicitly records passed or failed status, including failed launches/timeouts. Captures are review evidence; human visual acceptance remains separate from numerical agreement.

The default browser arguments match the existing software CI profiles. Use `--hardware --headed --chromium <installed-browser>` for a physical-device run and retain the reported adapter identity; requesting hardware does not prove which adapter was used. For a larger served corpus, pass asset IDs such as `--assets detail-4096x4096,atlas-4096x4096`. `--targets all` is the default complete compatible-target sweep; `--targets auto,rgba8` explicitly selects automatic compression and RGBA8 while retaining the same mip/filter checks. The `Native Basis rendering` workflow builds the exact PR head, runs the standard complete matrix, then generates authentic 1024-square atlas/detail textures with the pinned encoder and captures both large-image paths. It retains successful and failed captures, adapter provenance and the generated manifest. No local browser launch or physical GPU measurement should be claimed merely because this workflow or runner exists.

Responsive captures retain viewport, document, comparison-panel and canvas geometry before each full-page screenshot, immediately after capture, and after explicit viewport/scroll restoration. Chromium's capture can change scrollbar metrics; only the two observed signed changes within the original scrollbar width are permitted in that immediate sample. Panel, canvas and scroll must remain unchanged, and PNG dimensions must equal the pre-shot document. A real public viewport size change followed by restoration avoids cached identical-size updates. Complete before/restored geometry must match after rendering-frame waits, and the left/right pair may differ only in scroll position; both PNG dimensions must match. The workflow includes the actual engine bundle and both native-worker copies so their bytes can be checked against the case provenance. Retained failed checkpoints remain failed even after a later correction.

The native worker is served under a self-only CSP with neither `unsafe-eval` nor `wasm-unsafe-eval`; the development reference worker has a separate response policy permitting its known WASM binary. No external decoder or CDN is used. Keep the reference route out of production deployment.

## Verify an isolated distribution and real consumer

```sh
node --import tsx scripts/build-native-basis-package.ts
node --import tsx scripts/verify-native-basis-artifacts.ts --directory .workspace/native-basis-dist
node --import tsx scripts/verify-native-basis-artifacts.ts --directory .workspace/native-basis-package/dist --scope engine
node --import tsx scripts/qualification/native-basis-consumers.ts
```

The package builder requires a fresh engine build and rejects the freshness-bypass environment variable. It creates a private review copy, checks both shipped worker copies against the standalone native build, retains notices, and writes a success marker after artifact auditing. The standalone audit rejects any WebAssembly/evaluation dependency. The full-engine audit applies that strict JavaScript policy to Basis workers (including Vite's hashed filenames), while retaining the engine's unrelated optional WASM asset API. Both scopes reject Basis binaries/glue, recognizable disguised binaries, symlinks and unexamined archives. Unpack npm or ZIP archives to audit the extracted runtime.

The consumer runner packs the actual private npm package, installs it offline outside the workspace, checks public ESM imports and strict declarations under both Bundler and NodeNext resolution, then performs a real Vite production build using ordinary texture loading. It requires a separately emitted, audited native worker and preserves its bytes/hash. This establishes package and bundler behavior; browser upload/rendering is established by the separate native browser and lab suites.

The [generated-application check](https://github.com/Exoridus/ExoJS/blob/3cd98dd2ba3dc7c765b1dd05cc2ec2c8030b6283/scripts/qualification/results/native-basis/scaffold.md) additionally packs and installs the actual `create-exo-app` CLI, invokes its shipped binary outside the repository, and builds its generated minimal application with unchanged TypeScript/Vite configuration. Run `pnpm --filter create-exo-app build` followed by `node --import tsx scripts/qualification/native-basis-scaffold.ts`. The private engine tarball is supplied as a local dependency; the only application addition uses the ordinary texture loader and `Sprite`. The check requires cached template tooling for an offline install and records a missing-cache failure explicitly.

Playground vendor synchronization passes its resolved core package directory to project-export packing, so an explicit `EXOJS_PACKAGE_PATH` selects the same core for the displayed preview and downloaded projects. The packing control in the scaffold report verifies actual default and native archives, worker bytes and manifest hashes while retaining the existing adapter package roots. That control does not by itself qualify a complete native Playground or coordinated Full ZIP.

The separate [coordinated distribution qualification](https://github.com/Exoridus/ExoJS/blob/3cd98dd2ba3dc7c765b1dd05cc2ec2c8030b6283/scripts/qualification/results/native-basis/distribution.md) builds the actual packages and static site, uses the existing Full ZIP assembler and compressor, extracts the archive, and checks runtime copies and nested npm packages. After the ordinary engine and private candidate builds above, run:

```sh
node --import tsx scripts/qualification/native-basis-distribution.ts
```

The runner confines its coordinated-version adjustment to a private candidate copy, preserving the existing adapter peer contracts and the production package/dist bytes. It pins the source identity across site, project exports and release manifests. All thirteen packages, six project exports, nested core packages, worker/notice copies, content checksums and a real offline core/adapter installation are checked. The resulting ZIP is explicitly a private qualification artifact, not a publishable release.

On hosts where the `tsx` CLI cannot open its IPC socket, `--site-loader node-import` executes the same declared site stages using `node --import tsx`. It rejects recipe or lifecycle drift and still runs freshness checks, vendor/example synchronization, API generation, Astro, Pagefind and the final site manifest. The report retains the original aggregate-command failure separately from the successful equivalent stage execution. Static package/ZIP qualification does not establish browser execution of the Playground.

| Distribution path                   | Existing mechanism                                                                                                   | Native admission requirement                                                                                                               |
| ----------------------------------- | -------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| npm ESM                             | `dist/esm` and its factory-relative worker URL                                                                       | Audit the packed and extracted worker, notices, public declarations and consumer build                                                     |
| Bundled ESM                         | `dist/exo.esm.js` plus `dist/basis`                                                                                  | Same automatic worker URL; native lab renders through this private copy                                                                    |
| Vite and CLI-generated applications | Public package imports and Vite worker emission                                                                      | Real installed consumer build; audit the emitted hashed worker and run the resulting application on target browsers                        |
| Playground                          | ESM vendor synchronization and import map                                                                            | Sync the accepted native distribution and rerun Playground asset/rendering smoke tests                                                     |
| Full ZIP                            | Existing full-release assembly copies vendor ESM, bundles and `basis` directories, plus npm tarballs and site output | Rebuild every accepted constituent, inspect extracted nested packages and site/vendor trees, and retain the full-release checksum manifest |
| Development reference               | Checked-in official binary/glue and separate lab/reference tools                                                     | Keep exclusively in conformance tooling after final admission; exclude from all production package paths                                   |

Final integration requires exact-head CI, independent source review, accepted performance/memory behavior, current native visual evidence, representative device qualification and maintainer acceptance.

## Compare optimized native bundles

`native-basis-optimization.ts` compares two native qualification bundles with the official WASM reference over manifest-verified inputs. Each cell requires byte-identical output from all three before timing; every repetition times the three in one of six rotating orders inside one process:

```sh
node --import tsx scripts/qualification/native-basis-optimization.ts \
  --baseline .workspace/original/transcoder.mjs --candidate .workspace/native-basis-dist/transcoder.mjs \
  --inputs .workspace/bench/corpus-small,.workspace/bench/corpus-2048 --repetitions 5 --warmups 2 \
  --output .workspace/native-basis-optimization.json
```

Build each bundle with `scripts/build-native-basis-candidate.ts --output <directory>` in a checkout of its commit. Several implementations in one process can inflate small cells; confirm an apparent regression with alternating separate processes, one target per process. The [optimization report](https://github.com/Exoridus/ExoJS/blob/3cd98dd2ba3dc7c765b1dd05cc2ec2c8030b6283/scripts/qualification/results/native-basis/optimization.md) records the current comparison.

## Read measured results

[CPU measurements](https://github.com/Exoridus/ExoJS/blob/3cd98dd2ba3dc7c765b1dd05cc2ec2c8030b6283/scripts/qualification/results/native-basis/README.md) include all 180 source/target cells, unmodified repetitions, input hashes, detailed source/target scaling, output sizes and measured optimization controls. [Worker measurements](https://github.com/Exoridus/ExoJS/blob/3cd98dd2ba3dc7c765b1dd05cc2ec2c8030b6283/scripts/qualification/results/native-basis/worker.md) separate real-thread initialization, latency, throughput, copies, transfers, timer gaps, cancellation delivery and cleanup, with explicit Node-only limits. Neither report substitutes sampled allocation observations for a precise peak-live-memory measurement or claims hardware that was unavailable.

[Process memory](https://github.com/Exoridus/ExoJS/blob/3cd98dd2ba3dc7c765b1dd05cc2ec2c8030b6283/scripts/qualification/results/native-basis/memory.md), [native rendering](https://github.com/Exoridus/ExoJS/blob/3cd98dd2ba3dc7c765b1dd05cc2ec2c8030b6283/scripts/qualification/results/native-basis/rendering.md), [generated applications and project exports](https://github.com/Exoridus/ExoJS/blob/3cd98dd2ba3dc7c765b1dd05cc2ec2c8030b6283/scripts/qualification/results/native-basis/scaffold.md), [coordinated Full ZIP and static Playground](https://github.com/Exoridus/ExoJS/blob/3cd98dd2ba3dc7c765b1dd05cc2ec2c8030b6283/scripts/qualification/results/native-basis/distribution.md), and [independent source review](https://github.com/Exoridus/ExoJS/blob/3cd98dd2ba3dc7c765b1dd05cc2ec2c8030b6283/scripts/qualification/results/native-basis/review.md) retain their separate methods and evidence checkpoints. Exact-head status and current visual acceptance belong in the Draft PR.

## Qualify the assembled Playground and its actual UI export

The focused delivery runner consumes the successful Full ZIP qualification from the same commit, serves its extracted static site at the recorded base path, and drives the real Playground UI. It creates a project, imports three existing 64x64 KTX2 assets, types the authored entry through the editor, clicks Run, then downloads the actual Export project ZIP. The three inputs exercise alpha ETC1S, opaque sRGB UASTC and linear UASTC-Zstandard. Texture loading uses the ordinary application loader; the project contains no decoder dependency or transcoder selection.

```sh
pnpm build
node --import tsx scripts/build-native-basis-package.ts
node --import tsx scripts/qualification/native-basis-distribution.ts \
  --output .workspace/native-basis-distribution-browser
xvfb-run -a node --import tsx scripts/qualification/native-basis-playground.ts \
  --distribution .workspace/native-basis-distribution-browser/report.json \
  --output .workspace/native-basis-playground --headed
```

Chromium must be installed through the existing Playwright setup. The separate Playground job in `Native Basis rendering` performs these steps on the exact candidate with the existing WebGL2 software profile. The presence of that job or script is not execution evidence; inspect the retained report's status, commit and browser identity.

The preview loads the nested ESM texture worker at `vendor/exojs/esm/assets/factories/basis/ktx2.worker.js`. The runner correlates its dedicated-worker event with the actual HTTP response bytes and retains those bytes and their SHA-256 digest. Every served artifact is checked against its file manifest. Each ordinary loaded texture must use the automatic compatible compressed target, preserve all authored mip bytes and metadata, and match the pinned official reference. Reference transcoding runs only in the Node qualification host. The browser's public ExoJS capture/readback APIs compare actual GPU pixels with a texture made from those official compressed blocks. A transparent border, visible coverage and spatial variation reject empty or solid-color captures.

The UI-downloaded archive is retained and validated through the existing project importer. Source and asset bytes must be unchanged, and the embedded core tarball must match the served site's export manifest. The runner extracts this exact download outside the repository, installs its declared dependencies with strict peer validation, and executes its unchanged `npm run build`. It does not replace generated Vite/TypeScript configuration, override tooling ranges or use a peer-dependency bypass. This install may use the npm registry for the declared development tools; it is not an offline-bootstrap claim. Every downloaded input is hashed before installation and checked again after the build.

The built application's actual emitted worker is audited, served and observed in a fresh browser context. Its compressed output and real GPU readbacks must again match the official reference and the Playground's pixels. JSON, screenshots, raw readbacks, the actual UI ZIP, emitted files, worker responses, package lock, command logs and source/distribution provenance survive successful and failed runs. The large Full ZIP need not be uploaded again merely to repeat existing packaging evidence. Each install/build command has a five-minute deadline; browser waits and the CI job also remain bounded.

A passing run establishes the assembled-site and downloaded-application delivery paths on the recorded software browser. It complements the full codec/target and WebGL2/WebGPU suites without repeating their matrix, making physical-GPU claims or changing the production transcoder default.
