# Browser host research

Research date: 2026-12-15. The implementation decision is in [decision.md](decision.md); this report records the external evidence and the limits of that evidence. Browser documentation establishes available integration mechanisms. It does not establish ExoJS frame costs, a working GPU adapter, or Windows distribution qualification.

## Decision evidence

The viable first implementations are a custom C++ host using a windowed WebView2 controller and a custom C++ host using windowed CEF. Both preserve ExoJS's browser rendering architecture. WebView2 is selected for the Windows implementation because its supported COM embedding, native window controller, sandboxed process group and Fixed Version distribution fit the mandatory target with a small host integration. CEF remains the stronger direct route to a consistent Chromium distribution across desktop operating systems. This is an engineering choice pending the physical comparison gate, not a measured performance victory.

The native executable's size is separate from the browser distribution, resident process tree and GPU allocations. Sharing a system WebView can reduce the application's download without reducing a running game's rendering costs. Conversely, bundling a browser increases distribution size without proving a frame-time regression. No synthetic JavaScript benchmark or marketing memory chart is used as a substitute for the matched application measurements described in [qualification-plan.md](qualification-plan.md).

### Practical comparison

| Criterion                            | WebView2, native C++                                                    | CEF, native C++                                                              | Electron control                                                            | Tauri 2 / WRY                                                       |
| ------------------------------------ | ----------------------------------------------------------------------- | ---------------------------------------------------------------------------- | --------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| Browser engine                       | Microsoft Edge WebView2 Runtime, Chromium based                         | Pinned CEF/Chromium distribution                                             | Pinned Chromium supplied with Electron                                      | WebView2 on Windows; WKWebView on macOS; WebKitGTK on Linux         |
| Rendering API admission              | Actual WebGL2 context and WebGPU adapter/device probes required         | Same requirement                                                             | Same requirement                                                            | Same requirement for each platform engine                           |
| Presentation selected for comparison | Native windowed controller                                              | Native windowed browser                                                      | Ordinary BrowserWindow                                                      | Native webview                                                      |
| Complete frame costs                 | Unmeasured on Windows in this report                                    | Unmeasured on Windows                                                        | Unmeasured in a matched Windows run                                         | Not included in the initial measured matrix                         |
| Memory                               | Browser, renderer, GPU, utility and host processes must all be counted  | Browser/host, renderer, GPU and utility processes must all be counted        | Main Node/Chromium, renderer, GPU and utility processes must all be counted | Process model depends on platform webview                           |
| Native services                      | Asynchronous COM events, resource responses, scoped messages            | Resource handlers and asynchronous browser/renderer messages                 | Explicit IPC and isolated preload                                           | Rust commands, capabilities and protocol handlers                   |
| Runtime distribution                 | Evergreen prerequisite or full Fixed Version directory                  | Browser libraries, resources and sandbox support from the exact distribution | Electron distribution plus application                                      | System runtime or Windows WebView2 installation strategy            |
| Version control                      | Fixed Version pins application runtime; Evergreen updates independently | Distribution version is application controlled                               | Electron version pins bundled engine                                        | Usually OS/runtime controlled; Windows can bundle WebView2          |
| Security maintenance                 | Microsoft updates Evergreen; application updates Fixed Version          | Application updates bundled CEF                                              | Application updates Electron and dependencies                               | OS/runtime updates plus application/framework updates               |
| Portability cost                     | Windows host; other operating systems need a new adapter                | CEF supports Windows, macOS and Linux, each requiring native packaging work  | Existing cross-platform framework                                           | Smaller browser distribution, but different browser implementations |
| Decision                             | Production implementation target, qualification pending                 | Executable comparison, future portability candidate                          | Reference control                                                           | Borrow capability scoping; do not adopt the framework               |

Sources for the mechanisms in this table are the [WebView2 introduction](https://learn.microsoft.com/en-us/microsoft-edge/webview2/), [CEF project](https://github.com/chromiumembedded/cef), [Electron process model](https://www.electronjs.org/docs/latest/tutorial/process-model), and [Tauri webview version guide](https://v2.tauri.app/reference/webview-versions/). Cells marked unmeasured are deliberately not assigned a numerical score.

## CEF

CEF exposes an embedding API over Chromium. The browser process normally contains the host application; renderer processes execute Blink/JavaScript and additional processes perform GPU and utility work. It supplies binary distributions, a C API, a C++ wrapper, minimal examples and CMake integration. Its public release branches remove the need for an ExoJS Chromium fork. Native service messages should be asynchronous, with resource handlers carrying bulk content. The [project README](https://github.com/chromiumembedded/cef) and [general usage documentation](https://chromiumembedded.github.io/cef/general_usage.html) describe these boundaries.

### Windowed and offscreen presentation

A windowed browser lets Chromium own normal rendering, input and presentation. It avoids adding an ExoJS-owned native compositor. That does not mean the browser or desktop compositor performs no internal copies.

CEF also has offscreen rendering. Its current [`CefRenderHandler`](https://github.com/chromiumembedded/cef/blob/master/include/cef_render_handler.h) distinguishes CPU pixel buffers from `OnAcceleratedPaint` shared GPU resources. The current header describes Windows shared texture handles, macOS IOSurfaces and Linux buffer planes with lifetime restrictions. The general usage page still contains older wording about accelerated offscreen rendering; the versioned SDK headers take precedence for an actual build.

An accelerated offscreen host must import resources, respect synchronization and callback lifetime, render a native surface, and forward focus, keyboard, pointer, DPI and accessibility state. It may avoid a CPU readback while still introducing GPU work and synchronization. It is not automatically zero-copy or faster. No ExoJS requirement presently justifies that extra production path. Steam Overlay may become a specific reason to evaluate it later; see the Steam section.

### Current Windows sandbox distribution

The [CEF sandbox guide](https://chromiumembedded.github.io/cef/sandbox_setup) changed materially at Chromium M138. A separately built application uses a provided bootstrap executable and a client DLL exporting `RunWinMain` or `RunConsoleMain`; the bootstrap passes sandbox information onward to `CefExecuteProcess` and `CefInitialize`. Ordinary external MSVC linking against `cef_sandbox.lib` is no longer the supported shortcut because of the Chromium toolchain dependencies. Disabling the sandbox is not an acceptable workaround for this runtime.

Use the exact archive's headers, bootstrap, libraries and resources as one versioned unit. Do not mix a modern library with an older minimal-host recipe. The Windows comparison target must fail configuration if the required sandbox bootstrap is unavailable.

### Content, debugging and dependencies

CEF has scheme-handler factories and resource-handler callbacks; the [scheme API](https://github.com/chromiumembedded/cef/blob/master/include/cef_scheme.h) permits registered handling of supported schemes. A secure, standard origin with ordinary MIME types, byte ranges and isolation headers is preferable to broad `file://` access. Do not use a CSP-bypassing scheme flag.

The distribution's [Windows redistribution inventory](https://github.com/chromiumembedded/cef/blob/master/tools/distrib/win/README.redistrib.txt) distinguishes required libraries and data from components whose absence can disable features. That list belongs to the selected archive: it is not permission to trim files until a trivial HTML page happens to work. Developer Tools, remote debugging and optional codecs require explicit profiles and qualification. Default CEF builds do not enable all proprietary media codecs; [Google's CEF integration documentation](https://support.google.com/webdesigner/answer/10043691?hl=en) describes the separate build and licensing implications. Test the actual audio/video formats used by the game.

## WebView2

WebView2 exposes the Chromium based Edge runtime through native APIs without requiring the game to ship Node.js. The [process model](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/process-model) includes a browser process, renderers and helpers such as GPU/audio processes. A process group is associated with a user-data folder; several views can share it. A small host executable therefore does not imply a small total running process tree.

### Lifecycle and native window

Use the ordinary Win32 controller first. A composition controller is useful when an application already has a native visual tree, but it transfers more composition and input responsibilities to the host. There is no demonstrated benefit from adding that responsibility to a full-window ExoJS canvas.

WebView2 must run on a UI STA thread with a message pump. Events and callbacks execute there; do not block it with asset reads or nested event loops. [Threading guidance](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/threading-model) provides deferrals for asynchronous event work. File operations run outside that callback, then response completion returns to the owning thread. Close controllers cooperatively and observe [`BrowserProcessExited`](https://learn.microsoft.com/en-us/microsoft-edge/webview2/reference/win32/icorewebview2environment5) before treating the process group or profile as released. A global kill of browser processes would break unrelated applications.

### Fixed Version and Evergreen

[Microsoft's distribution guidance](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/distribution) requires the WebView2 Runtime for production, not Edge Stable as a replacement. Fixed Version provides a bundle-local engine with application-controlled updates. The full extracted directory must accompany the game. Windows 10 unpackaged applications using Fixed Version 120 or newer require the documented AppContainer read/execute ACL setup. Fixed Version cannot run from a UNC/network location.

[Evergreen](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/evergreen-vs-fixed-version) reduces per-application distribution and receives independent updates. It still requires a runtime to be installed; an offline installer is available. The ExoJS development launcher may opt into Evergreen. Release packaging must not silently fall back from a missing bundled runtime to whatever happens to be installed, because that would invalidate versioned evidence. Pinning Fixed Version transfers timely security updates to the application publisher.

### Acquired distributions and measured file footprint

The official download page's actual Fixed Version metadata was inspected, the x64 CAB was downloaded in full, and its SHA-256 was calculated before extraction. The CEF archive was selected from the highest Chromium-version stable entry in the official index, downloaded in full, and checked against the upstream SHA-1 as well as a locally calculated SHA-256. The index's first item can be a newer security patch for an older branch; its position is not a reliable highest-version selector. [The dependency lock](../dependencies.lock.json) records immutable artifact URLs, exact digests, byte counts and source locations.

| Acquired artifact                                        | Compressed download bytes |                           Expanded logical file bytes | Measurement boundary                                                                                                       |
| -------------------------------------------------------- | ------------------------: | ----------------------------------------------------: | -------------------------------------------------------------------------------------------------------------------------- |
| WebView2 Fixed x64 159.0.4402.55                         |               437,491,712 |                                           985,419,707 | Full vendor CAB, all 258 regular files retained                                                                            |
| CEF Windows x64 minimal 158.0.7, Chromium 158.0.8127.108 |               181,219,954 | Not presented as an application installed-size result | Contributor archive includes headers, build inputs and browser files; the final comparison package is a different boundary |

These are actual artifact measurements from Linux download/extraction, not native execution results. Expanded logical bytes sum regular-file lengths; they exclude filesystem allocation overhead, a native ExoJS executable, application content and generated user data. The WebView2 directory includes Microsoft-shipped runtime libraries, codecs, resources and software-renderer fallback files. Retaining those files does not authorize treating a software adapter as hardware performance. None were removed to improve the number.

These measurements describe the original comparator decision. The [deployment ADR](decision.md) now records CEF as the preferred bundled host, with WebView2 retained as a Windows reference.

The measured Fixed Version dependency is substantial. The choice of a small native host does not make the complete portable distribution small, and a final release must accept this cost explicitly. Evergreen has a different prerequisite/update contract and cannot be substituted silently. CEF remains a relevant alternative if the complete qualified distribution exceeds the product's size budget. A comparison must include equally complete runtime, notices, content and native executable boundaries rather than comparing this CAB to an SDK or a shared-runtime application's executable alone.

The host build pins WebView2 SDK 1.0.4370.26 independently in `cmake/WebView2.cmake`; the selected browser runtime is 159.0.4402.55. A newer stable SDK being available does not change the pinned build automatically. The live browser version and binary provenance still need recording when Windows runs the host.

### Local resources

The [local-content guide](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/working-with-local-content) compares `file://`, virtual host mappings and resource interception. Virtual HTTPS mappings support normal origins and relative URLs and resolve inside WebView2, but the guide documents external source-map limitations and slow media loading. Resource interception permits custom response headers and bytes at the cost of host callbacks and cross-process work. The production design uses intercepted reserved HTTPS resources so response policy, ranges and rooted native services share one implementation.

[`CreateWebResourceResponse`](https://learn.microsoft.com/en-us/microsoft-edge/webview2/reference/win32/icorewebview2environment) accepts an `IStream`, status and headers. This makes binary fetch feasible without JSON arrays or base64. It does not prove that the browser's subsequent transfer has no copies. Dedicated/shared/service workers have distinct request-source categories in [`ICoreWebView2_22`](https://learn.microsoft.com/en-us/microsoft-edge/webview2/reference/win32/icorewebview2_22); the host must register the appropriate categories and actually test them instead of inferring worker support from a page fetch.

The separate [shared-buffer API](https://learn.microsoft.com/en-us/microsoft-edge/webview2/reference/win32/icorewebview2_17) could serve a measured future bulk-transfer optimization. It adds cross-process ownership, permissions and explicit script/native lifetime management. The initial fetch transport has a simpler cancellation/streaming model and preserves the browser ExoPack reader.

### Origin trust

[Microsoft's security guide](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/security) requires checking document/message origins and minimizing exposed functionality. A JavaScript marker is discovery, not authentication. Privilege checks belong in native code, with exact trusted origins, navigation restrictions and narrowly defined operations. An iframe, popup, redirect or developer URL must not acquire filesystem privileges merely because it shares a process with the application. Browser security, certificate checks and the renderer sandbox remain enabled.

WebView2 launch configuration can also be influenced by environment variables and documented registry overrides, as described in the [environment creation reference](https://learn.microsoft.com/en-us/microsoft-edge/webview2/reference/win32/webview2-idl). A release manifest alone is therefore insufficient launch-policy evidence. The host clears supported ambient launch/debug overrides and verifies the actual Fixed Version browser image location before navigation. Native qualification must inspect process arguments and listeners; administration of the same OS account remains outside the renderer threat boundary.

## Electron, Tauri and alternatives

### Electron as a fair control

Electron's [process model](https://www.electronjs.org/docs/latest/tutorial/process-model) includes a Node-capable main process and Chromium renderer processes. It can use sandboxed renderers with `nodeIntegration: false` and context isolation. Its [sandbox documentation](https://www.electronjs.org/docs/latest/tutorial/sandbox) explains why enabling renderer Node integration changes that boundary. The control application must use those secure settings and the same workload/profile as the native hosts.

Electron has mature packaging and diagnostics, and its [performance guide](https://www.electronjs.org/docs/latest/tutorial/performance) recommends avoiding synchronous main-thread work and unnecessary startup dependencies. The existence of Node does not show that ExoJS's renderer loop is slower; much GPU/compositor/process overhead is shared with Chromium. The relevant comparison is the matched complete tree and actual application timing. Electron is not selected because the requested host does not need its general application APIs or main-process JavaScript runtime. No percentage overhead is asserted.

At the research date, the [official release table](https://releases.electronjs.org/) lists Electron 45.7.0 with Chromium 156.0.8078.129 and Node 24.23.0. The installed control must still report its actual versions. The current stable WebView2 SDK listing is [1.0.4402.50](https://packages.nuget.org/packages/Microsoft.Web.WebView2); an SDK version is not a browser-engine version and must not be used as one in benchmark metadata.

### Tauri and WRY

[Tauri 2](https://v2.tauri.app/reference/webview-versions/) uses WebView2, WKWebView and WebKitGTK, so cross-platform feature availability follows different browser engines and operating-system versions. [WRY](https://docs.rs/wry/latest/wry/) supplies Rust webview integration and asynchronous protocol handlers. Its concepts of scoped commands and narrow resource responses are useful here without introducing Rust bindings or a second framework CLI.

This comparison must remain version-specific: [Tauri 3 alpha](https://v3.tauri.app/develop/webview-runtime/) adds a CEF runtime, while its [migration guide](https://v3.tauri.app/start/migrate/from-tauri-2/) directs production applications to stay on 2.x. That option is relevant future work, not a stable shortcut around qualification. Current WebKit must also not be dismissed using old capability assumptions: [WebKit's Safari 26 announcement](https://webkit.org/blog/16993/news-from-wwdc25-web-technology-coming-this-fall-in-safari-26-beta/) includes WebGPU. That does not establish parity for every WKWebView or Linux WebKitGTK build.

### Other candidates

| Candidate                             | Relevant evidence                                                                                                                                             | Disposition                                                                                      |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| NW.js                                 | [Security model](https://nwjs.readthedocs.io/en/latest/For%20Users/Advanced/Security%20in%20NW.js/) distinguishes privileged Node frames from ordinary frames | Not selected: the requested host does not need that Node/browser integration or permission model |
| Ultralight 2.0                        | [Supported feature table](https://ultralig.ht/docs/2.0/supported-web-features) explicitly lists WebGL and WebGPU as unavailable                               | Excluded: its native GPU UI renderer cannot execute ExoJS's existing renderer APIs               |
| Platform WebKit                       | [WebKitGTK](https://www.webkitgtk.org/) and WKWebView provide platform embedding                                                                              | Revisit for a separately qualified platform; no Windows-first advantage here                     |
| Chromium content shell / custom build | Requires taking ownership of a broader browser build integration                                                                                              | Not selected while supported WebView2/CEF distributions satisfy the host boundary                |
| Construct desktop wrappers            | [Official extension guide](https://www.construct.net/en/make-games/manuals/addon-sdk/guide/wrapper-extensions) describes Win32 with embedded WebView2         | Practical precedent for a specialized game host; no transferable ExoJS performance claim         |

Ultralight's commercial [licensing tiers](https://ultralig.ht/pricing) would also require product-specific review, but its API incompatibility already decides this assignment. No need to benchmark a host unable to run the required workloads.

## GPU and presentation facts

ExoJS still submits web graphics commands. [ANGLE](https://chromium.googlesource.com/angle/angle/+/main/README.md) implements OpenGL ES translation to platform APIs; [Dawn](https://dawn.googlesource.com/dawn/+/refs/heads/main/README.md) implements Chromium WebGPU and supports native GPU backends. A Windows executable is not evidence that ExoJS bypasses these layers. Record actual WebGL renderer information, WebGPU adapter features/limits/fallback status and browser diagnostics. Do not force an ANGLE/Dawn backend or override blocklists merely to obtain a pass.

The callback-to-callback interval measures application scheduling, not photons on a display. GPU timestamp queries measure their instrumented workload and can be unavailable or quantized. Browser tracing and [PresentMon](https://github.com/GameTechDev/PresentMon) can provide independent presentation evidence, provided the actual presenting GPU process and swapchain are identified. Physical input-to-display latency requires appropriate external equipment or high-speed capture; browser event timestamps alone cannot establish it.

## Steam is several different systems

| Steam facility       | Actual purpose                                                         | Consequence for ExoJS                                                                                |
| -------------------- | ---------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| Steam store / depots | Distribution and application launch configuration                      | An independently executable game can be packaged later without making Steam part of the core runtime |
| Steamworks           | Optional platform APIs such as identity, achievements and entitlements | A future native service adapter owns the SDK and its lifecycle                                       |
| Steam Linux Runtime  | Compatible Linux libraries/toolchain execution environment             | It does not supply the game's general browser host                                                   |
| Proton / Steam Deck  | Compatibility execution and device qualification                       | A Windows build is not automatically a qualified Deck build                                          |
| `ISteamHTMLSurface`  | Render HTML into a surface supplied to a game                          | Not a general ExoJS desktop runtime replacement                                                      |

Valve's [Linux platform guide](https://partner.steamgames.com/doc/store/application/platforms/linux) defines runtime selection and SDK matching. The [Deck compatibility documentation](https://partner.steamgames.com/doc/steamhardware/compat) describes native Linux and Proton execution. The [`ISteamHTMLSurface` reference](https://partner.steamgames.com/doc/api/ISteamHTMLSurface) exposes callbacks including a BGRA image buffer whose validity is limited by callback processing. That API does not provide the required independently controlled WebGPU host contract.

### Overlay is a separate architecture gate

Valve's [Overlay FAQ](https://partner.steamgames.com/doc/features/overlay?language=english) warns that browser rendering behavior may not satisfy overlay presentation and describes an embedded Chromium offscreen surface presented by a native D3D window as a workaround. Therefore neither the WebView2 windowed host nor the CEF windowed comparison is advertised as overlay-compatible. Future work must test the actual Steam launch, browser GPU process, graphics backend and focus behavior. If continuous native presentation is necessary, benchmark CEF accelerated offscreen rendering as a specific extension, including synchronization/input overhead. The present assignment does not pay that complexity without evidence.

## What this report does not establish

No Windows GPU performance, refresh-rate behavior, input latency, audio-device switching, Steam Overlay, Deck, macOS or physical multi-monitor result follows from these sources. The implementation and evidence ledger must state separately what was compiled, software tested, manually inspected and physically qualified. A current runtime version remains subject to driver/adapter capability detection and security updates.
