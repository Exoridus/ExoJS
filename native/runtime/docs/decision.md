# Native runtime architecture decisions

Status: implementation selected; native Windows and physical GPU release qualification remain required. This decision does not assert that any browser host won a benchmark. See [research.md](research.md) for primary references and [qualification-plan.md](qualification-plan.md) for the comparison gate.

## ADR 1: a small native Windows host over windowed WebView2

The first production implementation target is a C++ Win32 host embedding a windowed WebView2 controller. Production applications use a bundle-local Fixed Version Runtime. Development can explicitly opt into Evergreen. The host owns startup, one application window, storage authorization, local resource responses, diagnostics and shutdown. Chromium owns web execution, input delivery, rendering and normal presentation. ExoJS keeps its existing TypeScript application and backend lifecycle.

This selection minimizes the native integration needed for the mandatory Windows target while retaining supported runtime versioning and browser sandboxing. It does not reduce the entire browser to a tiny executable. Fixed Version remains a substantial distribution dependency, and security updates become a publisher responsibility. The supported mechanisms are documented by [Microsoft](https://learn.microsoft.com/en-us/microsoft-edge/webview2/); the empirical performance question remains open.

C++ connects directly to Win32 and the WebView2 ABI and also permits a small CEF comparison without language bindings. Rust has useful safety properties but would add binding and toolchain work without replacing the required browser security/lifecycle analysis. The platform-neutral native core stays limited to configuration, request policy, ranges and rooted storage. Window handling and WebView2 COM ownership remain in the Windows adapter; this is not a generic desktop toolkit.

The alternative CEF host is a comparison target, not a second supported production backend. It is the first candidate to revisit for Linux/macOS, consistent cross-platform Chromium or a demonstrated WebView2 blocker. A CEF port must use the current sandbox distribution contract and pass its own platform matrix.

### Reconsideration conditions

| Evidence                                                                                                        | Decision impact                                                                                                                                               |
| --------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A required WebGPU/WebGL2 application cannot run securely on supported Windows hardware                          | Treat as a release blocker; investigate CEF before changing the engine or disabling security                                                                  |
| Matched complete-frame/presentation measurements show a repeatable material regression attributable to the host | Investigate traces and a narrower integration change; consider changing the selected backend                                                                  |
| Web resource transport cannot meet measured streaming/I/O requirements                                          | Compare virtual mapping, shared buffers or a focused handler change before adding a second asset reader                                                       |
| The complete portable runtime exceeds the application's distribution budget                                     | Compare complete CEF and WebView2 packages with equivalent notices/features; do not strip unsupported files or silently add an installed-runtime prerequisite |
| Steam Overlay requires host-owned presentation                                                                  | Qualify a specific CEF shared-texture composition path; do not claim the existing windowed path satisfies it                                                  |
| A second desktop operating system becomes a delivery target                                                     | Build and qualify a native adapter; do not label source portability as runtime support                                                                        |

## ADR 2: reserved HTTPS origin, binary resources and narrow controls

Packaged application content is addressed at `https://app.exo.invalid`. The browser host intercepts this origin locally; production does not listen on a TCP port or require a development server. HTML, modules, workers, WASM and media retain ordinary URL semantics. The native response layer owns MIME types, ranges and security headers. `file://` is not the application origin.

The TypeScript adapter discovers the optional host through a frozen `window.__EXO_DESKTOP__` marker. The marker contains protocol version and endpoint information only. Native authorization still checks the exact active application/development origin, requested root, operation and path. Bulk bytes travel as binary fetch responses. Small JSON control messages handle a fixed operation set. There is no general native invocation or shell command API and no per-frame bridge requirement.

Read-only installed content is separate from save/config/cache roots. A native file source is transport for the browser ExoPack implementation; it owns no logical asset IDs, decoder registry, container format or loader cache. `bigint` offsets and checked native integer arithmetic preserve large-file addressing. A closed source is unusable, and shutdown invalidates pending work. The actual contract is documented in [platform-contracts.md](platform-contracts.md).

Interception is chosen over virtual file mapping for explicit per-response policy and controlled I/O. It has measurable process/callback overhead and is not presumed faster. A future mapping optimization is acceptable only if it preserves headers, origin boundaries and range behavior and wins a representative measured workload.

## ADR 3: optional integration, one application configuration boundary

Host source and contributor build tooling live in `native/runtime`. The TypeScript contract is a private, unpublished source package under that directory. Core has no import, dependency or automatic native detection side effect. A normal browser application continues to work without the package or host.

`application.json` is a versioned deployment manifest consumed by the executable, not a replacement for project configuration. A future unified CLI can generate it from the existing project/build model. It carries identity, entry/content paths, window settings, profile, rendering preference, runtime location and explicit capabilities. It never serializes executable functions or scene objects.

Build-time specialization describes which branches a bundler includes. Host metadata describes installed services. Browser API probes describe the executing browser, while adapter/device probes describe actual hardware. Application requirements are checked against all of these. No constant such as a desktop or WebGPU build flag guarantees an available adapter.

## ADR 4: keep normal browser presentation and power behavior

The first host uses one native window with normal resizing and borderless fullscreen. It does not promise exclusive fullscreen, direct scan-out, variable-refresh-rate control or a VSync switch. These depend on Chromium, the Windows compositor, drivers and display mode. Pointer lock, gamepad, Web Audio and worker execution remain browser APIs.

Do not globally disable background throttling or audio activation policy. Minimize, focus loss and restore are application lifecycle events requiring power and audio tests. A future frame limit or low-latency option must declare its actual control boundary and preserve reasonable minimized behavior. Remote debugging is explicitly a development facility; release execution does not open a debug endpoint.

## Release status and acceptance

The source implementation, native unit results, software browser results and Windows artifact results are independent evidence classes. A portable release requires an actual Windows build plus offline boot, process cleanup, native resource security, both rendering backends on the admitted physical adapter, complete consumer coverage and distribution inspection. ExoPack v1 consumption is integrated through browser range/ETag reads and Loader mounting; native key providers, signed distribution, installers, Store integrations, updates and other operating systems remain separate work. The PR stays Draft until its current source head has the required checks and visual/hardware acceptance.
