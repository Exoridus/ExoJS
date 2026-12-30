# Native runtime qualification plan

This is the admission and evidence plan. It contains no successful-run claims. Actual results belong in the qualification evidence record and the hardware handoff. Compiling a Windows binary, running portable policy tests on Linux and rendering through SwiftShader are different evidence classes from executing that binary on physical Windows hardware.

## Evidence classes

| Label                      | Meaning                                                                                        |
| -------------------------- | ---------------------------------------------------------------------------------------------- |
| Implemented                | Reviewed code/configuration exists; no runtime claim follows                                   |
| Native unit qualified      | Named native tests ran on the recorded OS/compiler/commit                                      |
| Software browser qualified | Actual browser tests ran, with software adapter identity recorded                              |
| Windows executed           | The Windows executable, runtime and real process lifecycle ran on Windows                      |
| Physical GPU qualified     | An admitted hardware adapter ran the workload and evidence includes its identity/driver        |
| Manually qualified         | A named operator inspected a recorded interaction such as alt-tab, device switching or overlay |
| Pending / unsupported      | No result, absent prerequisite or deliberately absent feature; never count as a pass           |

Fail the hardware lane when the adapter is SwiftShader, llvmpipe, WARP, another fallback or unidentified. A successful `requestAdapter()` is insufficient. Preserve unsuccessful cells and initial failures alongside reruns. New native code invalidates applicable previous tests; a final-tree qualification must be tied to the exact source identity.

## Host comparison

Compare ordinary Chromium, secure Electron, the minimal CEF windowed host, the minimal WebView2 host and the integrated ExoJS host. The last two can share the same executable with services/workload selection, provided the differing boundary is documented. The loopback CEF comparator remains a control. Use the installed CEF profile for production protocol and distribution qualification. Use windowed hardware-accelerated defaults first. Any additional experimental flag belongs in a separate labeled run.

For every run capture operating system/build, CPU, physical memory, GPU identifiers/driver, browser/runtime/SDK versions, native compiler/profile, exact source commit, content hashes, display resolution/refresh rate, device pixel ratio, window dimensions/state, backend, runtime flags, power state, workload seed and warmup/sample counts. Do not infer the browser engine from an SDK package.

Match application bundles, camera, update workload, instance population, assets and pixel output. Keep profile directories distinct between hosts and between cold/warm conditions. Rotate host order across at least three repetitions to expose temperature/cache/order effects. More repetitions are justified by a concrete unstable result, not by a search for a favorable median.

### Measurement boundaries

| Metric           | Measurement boundary and caveat                                                                                                 |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| CPU frame        | Entire application update plus renderer submission; also report component timing without substituting it for the total          |
| GPU workload     | Actual GPU timestamp queries when available; report unsupported/disjoint conditions                                             |
| Frame scheduling | Per-frame timestamps, median/p95/p99, long-frame counts and dropped callback intervals; this is not physical presentation       |
| Presentation     | Browser trace or PresentMon/ETW for the actual GPU/presenting process and swapchain                                             |
| Input            | Event delivery and input-to-submit instrumentation; externally measured display latency in a separately labeled lane            |
| Memory           | Complete owned process tree, process roles and peak/settled/active state; distinguish private bytes from resident working set   |
| Startup          | OS process launch, browser initialization, entry executed, first rendered/presented frame, assets ready and interactive markers |
| Native I/O       | Operation latency and throughput including transport/body completion; allocation peaks, concurrent saturation and cancellation  |
| Distribution     | Host bytes, loader bytes, runtime bytes, app bytes, uncompressed tree and compressed archive separately                         |

Cold process startup and cold OS filesystem cache are separate conditions. A new process with a warm page cache must not be labeled cold disk. A requestAnimationFrame callback is not the first displayed frame. A browser screenshot proves visible content, not input-to-photon timing. [PresentMon](https://github.com/GameTechDev/PresentMon) supports presentation analysis, but identifying the correct process and relating events to the game remains part of the measurement.

Do not compare the root host's memory against Electron's whole process tree. Sum consistent metrics and retain individual process records. Account for shared memory caveats before treating a sum of working sets as unique physical memory. Keep GPU allocation accounting separate from JavaScript heap and native resident memory.

## Consumer matrix

| Consumer       | Required content and behavior                                                                          | Initial evidence required                                                                |
| -------------- | ------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------- |
| A: minimal     | Real ExoJS application, loose assets, offline native launch and clean exit                             | Screenshot, initialization record, offline resource trace, process exit record           |
| B: advanced 2D | Sprites, retained rendering, graphics, UI/text, texture arrays, render textures, audio/input           | Matched WebGL2/WebGPU frames and motion; DPI/fullscreen/focus interaction                |
| C: spatial     | Native meshes/models, camera, lighting, multiple views, static/dynamic instances and hierarchy updates | Both backends, known output, resource disposal and resize evidence                       |
| D: VFX         | Particles, compute where available, render targets, post-processing, loading                           | Both backends as supported; explicit compute admission and timing                        |
| E: development | Actual host at local dev URL, source maps, module/asset changes, controlled reload, diagnostics        | HMR/reload interaction, breakpoint/source map evidence and release rejection test        |
| F: content     | Built split modules, fonts, WASM, dedicated/module workers, AudioWorklets, media and ranges            | Secure-context/isolation probes, binary equality, module execution and streamed playback |

Reuse existing qualified fixtures after checking their APIs against the development baseline. Do not import unmerged advanced feature branches merely to make the host report them as supported. A basic spatial mesh scene does not cover skeletal models or advanced GI, and a CPU particle scene does not qualify GPU compute. Record fixture availability separately from host execution.

The content consumer includes a real installed ExoPack v1 pack built with the project's `writeAssetPack` writer. It verifies the ExoPack MIME type, strong-ETag/`If-Match` range contract, authenticated compressed and multi-block reads, cooked KTX2 payload preservation and mounted Loader resolution. Encryption/trusted-key packs remain browser-qualified by the ExoPack workflow; the native host is transport and does not implement key providers. The large random-access reference file remains a byte-transport fixture, not a container parser.

## Native policy and I/O cases

Automated native tests cover malformed/unknown manifests, invalid entry paths, denied capabilities, path normalization, encoded traversal, alternate streams/device names, correct MIME types, HEAD, full and single-range GET, invalid/overflow/multipart ranges, empty files, and offsets crossing 4 GiB. Exercise simultaneous reads with distinct offsets so a shared mutable file cursor cannot accidentally pass.

Use a sparse large fixture to validate offsets without requiring many GiB of physical storage; populate known bytes on both sides of the boundary. Separately test real sequential/random performance using representative content on the actual disk. Sparse holes are not a throughput workload. Include truncated files, stale size snapshots, denied write roots and atomic replacement failures. Concurrency/backpressure tests must verify bounded memory, error behavior and no hanging promises.

On Windows, test symbolic links/junctions/reparse points and final handle authorization. Portable string validation alone does not establish these OS semantics. A hostile process with the same OS identity is outside the renderer threat model; tests must not imply a stronger anti-tamper guarantee. Read cancellation, write cancellation and close-during-I/O must be exercised separately, including a request already delivered to the browser's stream reader. Record eventual cleanup latency and outstanding handles. Exercise advertised native cancellation with an active request, unknown identity, duplicate identity, malformed identity, full registry and saturated work queue. A cancellation acknowledgement means stop requested, not rollback: an atomic write already committed remains committed. The software HTTP harness does not advertise native cancellation and cannot qualify the Windows adapter's stop propagation.

## Browser and host security cases

Attempt remote navigation, redirects, new windows, cross-origin iframes, forged request origin, opaque origin, absent origin, wrong loopback port and unapproved permission requests. Inspect the release process command line and listeners for debugging/security bypass switches. No test may solve a failure using disabled sandbox, disabled web security, ignored certificate errors or blanket autoplay bypass.

Test ESM/dynamic imports, relative CSS/fonts, streaming WASM with correct MIME, classic/module workers, external and Blob-backed AudioWorklets, `fetch`, byte-range media, Blob asset URLs, Web Crypto, IndexedDB and SharedArrayBuffer when cross-origin isolation is enabled. A request handler registered only for document resources must not be assumed to intercept every worker category. Service-worker/cache behavior needs its own test if offered; it is not required as an application updater.

## Windows lifecycle and interaction

Run repeated startup/exit cycles with fresh and reused application data. Verify IndexedDB persistence across separate launches, denial of a second instance with the same identity, and simultaneous independent launches with distinct identities. Include exit before browser creation completes, failed runtime initialization, missing runtime files, invalid browser environment, renderer crash, GPU process failure and application teardown timeout. After the host exits, verify all owned browser processes exited or record the precise unexpected survivor. Absence of an acquired process handle does not prove browser exit. Never terminate unrelated WebView2 process groups to manufacture a clean result.

Exercise resize from normal to minimum size, borderless fullscreen, restore, minimize, alt-tab, focus transfer and multiple application processes. Test at least the available 100% and non-100% DPI settings and different refresh-rate monitors; record unavailable displays. Pointer capture/lock, wheel/high-frequency mouse input, controller connect/disconnect and keyboard focus require actual Windows input. Exclusive fullscreen and guaranteed VRR/VSync controls are unsupported unless a later implementation explicitly adds and qualifies them.

Audio qualification includes user-activated context start, streamed music, looping, AudioWorklet scheduling, spatial audio where used, focus/minimize behavior, device change and shutdown. Sample instruments/timelines use the actual merged engine capability. Browser-generated PCM can prove scheduling/output content but not speaker latency or device-switch behavior.

## Distribution and maintenance gates

Boot the portable application offline on a clean Windows machine without Node/npm/pnpm/Vite or a development server. Test a normal writable folder, a protected installation folder with separate user data and a path containing spaces/non-ASCII characters. Verify runtime inventory and architecture. Fixed Runtime missing or mismatched files must fail with an actionable diagnostic instead of silently selecting Evergreen.

Measure the actual archive and expanded tree. Inspect third-party notices and signature provenance. Windows 10 Fixed Runtime AppContainer ACL handling needs a specific test if Windows 10 is claimed; otherwise declare the narrower qualified OS target. ZIP extraction, signing, installer install/uninstall and Store launch are separate evidence items. A ZIP assembled on Linux does not establish any of them.

For an upstream browser update, rerun the affected native/browser/security matrix on the new runtime plus both GPU backends. Preserve exact failed cells, source/version metadata and comparison distributions. Reconcile against current qualified `next` before final integration; unrelated open engine feature work remains outside this runtime's qualification claims.

## Hardware handoff acceptance

The local handoff supplies prepared build, launch and collection commands and explicit artifact locations. The maintainer should execute tests and review evidence, not redesign native code. A missing compiler/runtime/device reports a blocked cell with a remediation command. The collector must not turn missing data into zero values or green checks.

Accept a production claim only when the evidence includes an actual Windows artifact, physical adapter admission, matched rendering, offline content consumers, security/lifecycle tests, process-tree memory/startup records and documented unresolved limitations. Host ranking requires the matched comparison runs; rendering correctness alone cannot select a performance winner. Steam Overlay, Deck, macOS, Linux native packaging, signed installation and native key-provider/updater integration remain pending until their own tests exist and execute.
