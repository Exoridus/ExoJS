# Windows and RTX 5070 Ti qualification handoff

This procedure builds the native host, stages the complete pinned browser runtime, launches actual ExoJS consumers and records a four-host comparison on Windows. The prepared runner is [qualify-windows.ps1](../tools/qualify-windows.ps1). A successful automated run produces evidence for review; it does not mark physical display latency, disconnected-network startup, signed distribution or Store compatibility as qualified.

For focused CEF qualification, build the [CEF player](../README.md#contributor-builds), then use the [protocol, consumer and extracted-package runners](../tools/README.md#correctness-and-browser-evidence). These can run with networking enabled and without starting the four-host performance campaign. The rest of this handoff describes the original WebView2 and comparison campaign. The host selection and its conditions are in [decision.md](decision.md). Measurement admission rules are in [qualification-plan.md](qualification-plan.md). The source commit in each result is the identity to review. Rebuild and rerun affected cells when native code, application bundles, runtime binaries or the qualified development baseline changes.

## Prerequisites and execution conditions

Use a native Windows x64 process and an interactive desktop on the physical RTX 5070 Ti machine. Install PowerShell 7.2 or newer, Visual Studio 2022 C++ tools and a Windows SDK, CMake 3.24 or newer, Node 24 and the repository-pinned pnpm version. Run from a clean committed checkout with normal application-user privileges. The runner checks source cleanliness and refuses an existing output directory.

The first run obtains build dependencies, the pinned WebView2 Fixed Version distribution, the pinned CEF distribution, isolated Electron comparison dependencies and Playwright's Chromium control. Those are contributor and qualification dependencies. The resulting release ZIP contains the native executable, complete browser runtime and built application; its player does not need these tools. Dependency acquisition needs network access before the disconnected-network test.

Keep sufficient free disk for native build trees, downloaded archives, a complete runtime, the staged runtime, screenshots and the final ZIP. The pinned runtime's measured archive and expanded byte counts are recorded in [dependencies.lock.json](../dependencies.lock.json); they are dependency footprint measurements, not host-performance results. CEF, Electron and Chromium add separate comparison storage.

Use local NTFS for the application-data and native test directories and record their filesystem. The Windows write contract requires POSIX replacement through `FileRenameInfoEx` to preserve active old readers. An NTFS pass does not qualify FAT/exFAT, ReFS, a network share or redirected/filter-backed storage; unsupported rename semantics must produce an explicit failure.

Record the display resolution, actual active refresh rate, Windows scaling, monitor connection, power plan and driver. Keep the game visible and focused during automatic captures. Do not operate another GPU-heavy application during a cell. Do not substitute Remote Desktop, Wine or a software adapter for physical qualification. The collector reads the actual ExoJS rendering device/context and fails admission when hardware identity is missing, a software renderer is detected or the selected backend differs from the requested backend.

For presentation captures, obtain [PresentMon](https://github.com/GameTechDev/PresentMon) from its official distribution and retain its version and file digest with the evidence. The runner invokes its documented process-filtered CSV interface. If the installed collector requires an ETW permission change, record that change and its scope. A successful CSV capture still requires review of the presenting process and swapchain.

## Run the prepared suite

The paths below are the only machine-specific substitutions. Open PowerShell in the repository checkout and select a fresh evidence directory:

```powershell
Set-Location 'C:\src\ExoJS'

pwsh -NoProfile -File native/runtime/tools/qualify-windows.ps1 `
  -Output 'D:\ExoJS-qualification\rtx5070ti-run-01' `
  -PresentMon 'C:\Tools\PresentMon\PresentMon.exe'
```

Without `-PresentMon`, the suite runs timing, visual and memory passes and leaves independent presentation evidence absent. Do not report the animation callback intervals as a substitute.

The default comparison is three repetitions of five fixtures, two requested backends and four hosts: 120 cells per pass. Timing, visual and memory therefore produce 360 cells; the optional presentation pass adds 120. Each cell uses 180 warmup frames, 600 recorded frames and population 4000 where the fixture uses a configurable population. The runner rotates host order across repetitions. This is a substantial suite; preserve its complete output, including failed cells, before retrying.

Each campaign receives a fresh identity, and each measurement mode has its own WebView2 application ID and retained `application.<mode>.json` manifest. The other hosts use fresh profile directories inside that mode's output. Profiles persist across cells and repetitions within a mode. This prevents a WebView2 profile from an earlier campaign or instrumentation pass from silently warming only that host.

The four configurations are the ExoJS WebView2 reference, the explicitly selected CEF windowed comparison mode, normal Chromium and the isolated secure Electron comparator. WebView2 uses the pinned Fixed Version directory. Chromium, CEF and Electron can have different Chromium revisions. These runs compare complete runtime products with recorded versions; a difference cannot be attributed solely to wrapper code when the browser engines differ. A separate minimal WebView2 executable is not required: the production executable is already the direct native host with optional services, and the minimal ExoJS fixture exercises its minimal application path.

After the application is ready, the comparison helper resizes its actual owned Win32 client window to 1280 by 800 CSS pixels using the observed display scale. It does not emulate a viewport or change the graphics backend. Warmup starts only after the actual browser viewport reaches those dimensions and the canvas has the required 960 by 600 backing store. The harness requires the canvas to be fully visible and its CSS rectangle and display scale to match the other admitted cells for that workload. Retained window-normalization metadata records what the operating system actually supplied. Use a monitor whose available area can contain that client window and its native borders at the selected DPI; an unfitting window, changed monitor scale or rejected resize is a failed cell, not a reason to bypass admission.

The runner performs the following work:

1. Records the committed source identity, Windows/CPU/GPU inventory, driver information and active power scheme.
2. Builds the engine and consumer tooling, checks TypeScript contracts, and runs native Debug and Release builds and tests.
3. Acquires and verifies the full Fixed Version CAB and extracted tree, stages the release application and runs `--doctor`.
4. Starts local packaged content three times, sends a native window-close request and requires exit code zero plus a `browser.exited` event. No development server participates in those launches.
5. Checks that a release manifest rejects developer tools, GPU diagnostics, remote debugging, a development URL, profile override and timed test exit.
6. Archives the exact release tree before creating development comparison settings.
7. Starts the prepared loopback consumer server, executes separate timing/visual/memory/presentation passes, and records each failure without converting it into a missing or zero sample.

The local-content cycles leave the network adapter enabled and establish navigation/lifecycle behavior, not a fully disconnected startup result. They also do not replace inspection of the rendered scene.

### Reuse verified dependencies

To reuse the original pinned CAB while still extracting and verifying a fresh runtime tree:

```powershell
pwsh -NoProfile -File native/runtime/tools/qualify-windows.ps1 `
  -Output 'D:\ExoJS-qualification\rtx5070ti-run-02' `
  -RuntimeArchive 'D:\Downloads\Microsoft.WebView2.FixedVersionRuntime.159.0.4402.55.x64.cab' `
  -PresentMon 'C:\Tools\PresentMon\PresentMon.exe'
```

An existing extracted runtime requires all three inputs. Its inventory alone is insufficient:

```powershell
pwsh -NoProfile -File native/runtime/tools/qualify-windows.ps1 `
  -Output 'D:\ExoJS-qualification\rtx5070ti-run-03' `
  -FixedRuntime 'D:\ExoJS-qualification\rtx5070ti-run-01\dependencies\webview2-fixed' `
  -RuntimeInventory 'D:\ExoJS-qualification\rtx5070ti-run-01\dependencies\webview2-fixed.inventory.json' `
  -RuntimeArchive 'D:\Downloads\Microsoft.WebView2.FixedVersionRuntime.159.0.4402.55.x64.cab'
```

Optional `-Chromium`, `-Electron` and `-Cef` arguments select existing executable paths. Keep the recorded executable identities and versions when using them; changing a control binary changes the comparison. `-Repetitions`, `-Samples`, `-Warmup` and `-Population` change recorded conditions. Do not silently combine results produced with different values. Sample completion has a bounded 120-second wait; unusually large counts or a very slow workload can exceed it even when individual parameters are within their allowed ranges. Preserve that timeout as a failed cell.

`-SkipComparison` is useful for native build, packaging and local-content lifecycle work on a Windows machine without the required physical GPU. Its summary explicitly reports `not-run-explicitly-skipped` for physical graphics. It is not a reduced physical qualification pass.

## Evidence locations and interpretation

All paths in this table are relative to the selected output directory.

| Path                                                                | Contents and boundary                                                                                                                       |
| ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `hardware.json`                                                     | OS/CPU/RAM/video-controller inventory, driver, source identity and power scheme. Inventory does not prove which GPU executed a cell.        |
| `qualification.json`                                                | Overall automation status, native build/tests, local-content cycles, comparison statuses, archive hash and explicitly pending manual gates. |
| `logs/`                                                             | Build/test/doctor output and `offline-1.jsonl` through `offline-3.jsonl`. Malformed completed JSONL is a failure.                           |
| `build-debug/`, `build-release/`                                    | Reproducible CMake build trees and native test output.                                                                                      |
| `host/`                                                             | Installed native executable and host dependency notices.                                                                                    |
| `dependencies/webview2-fixed` and `.inventory.json`                 | Complete verified browser runtime and acquisition receipt, when acquired by this run.                                                       |
| `consumer/`                                                         | Built qualification manifest, `consumer-build.json`, code-split modules, loose assets and fixture metadata.                                 |
| `portable/`                                                         | Staged native application. The runner later adds development launch settings here; use the release ZIP for distribution review.             |
| `ExoJS-Desktop-Qualification-windows-x64.zip`                       | Release tree archived before development settings are added. It contains the `portable` directory.                                          |
| `comparison-<mode>.json`                                            | Exact executable paths, URL, repetition/sample counts, population and expected adapter for that pass.                                       |
| `comparison/<mode>/index.json`                                      | Per-cell status and failures for `timing`, `visual`, `memory` or `presentation`.                                                            |
| `comparison/<mode>/<repeat>-<fixture>-<backend>-<host>/result.json` | Source, arguments, actual browser version, adapter admission, process metadata, raw samples, summaries and shutdown status.                 |
| `application.png` within a cell                                     | Canvas capture. The visual pass freezes at its deterministic sample boundary; other captures are contextual.                                |
| `process.log`, optional `host.jsonl` within a cell                  | Comparator output and structured native diagnostics where provided.                                                                         |
| `process-tree.jsonl`, `process-monitor.log` within a memory cell    | Individual process metrics, process coverage and owned-tree totals. Missing processes are not silently replaced by zero.                    |
| `presentmon.csv`, `presentmon.log` within a presentation cell       | Raw presentation capture plus collector diagnostics. Process/swapchain attribution remains review work.                                     |

`qualification.json` uses `schemaVersion: 1`. Successful automation ends with `status: "automated-work-complete-review-pending"`. This is deliberately separate from a release-admission verdict. `physicalGraphics: "adapter-admitted-captures-review-pending"` means the admitted captures still need visual and performance review. `disconnectedNetworkStartup`, `visualReview`, physical input/display latency, signatures and Stores are not automatically promoted by a successful command.

Inspect the following boundaries before drawing conclusions:

- `callbackCpuMs` measures the complete ExoJS frame callback's elapsed wall time, including engine frame cleanup. Native UI processing, compositor work and display scanout are outside that interval. `engineCpuThroughFlushMs` and scene update/draw intervals are narrower metrics.
- `rafCadenceMs` describes callback scheduling. Its long-interval count is not a count of physically missed display intervals. `inputDeliveryMs` and `inputToCallbackEndMs` exclude hardware sampling and optical display latency.
- GPU timing is the last asynchronously reported engine timer result. The current record is not a per-frame GPU distribution; WebGL and WebGPU also have different timer scopes. Do not derive GPU p95/p99 from this last value.
- Native process samples distinguish private bytes from resident working set and preserve each process. Summed working sets can count shared pages more than once. Engine GPU resource accounting is neither driver VRAM usage nor total GPU-process memory.
- Startup observations distinguish process launch, debug endpoint availability, observed application readiness and in-page startup markers. Each cell creates a process and reuses a per-host profile; operating-system file caches are uncontrolled. The first repetition's new profile does not make it a cold-disk measurement.
- Initial launch-to-ready observations precede native client-window normalization. They retain each host's initial launch geometry and are not an admitted matched-geometry startup ranking. Frame measurements start after actual window normalization and metadata collection.
- Separate memory and presentation passes avoid treating their collector overhead as the ordinary timing pass. The timing pass still uses explicit development diagnostics/CDP. An unattached release-performance claim requires a separately recorded release capture.
- PresentMon records a fixed 20-second interval beginning just before warmup starts. That interval can include warmup or continue after the callback sample array is complete; on a slow run it can end earlier. Review its time/process/swapchain boundaries explicitly instead of assuming every CSV row corresponds to one recorded CPU sample.

Review matched visual-pass canvases across hosts for each fixture/backend before comparing performance. Confirm the recorded canvas backing size, CSS dimensions and pixel ratio. Reject blank, partial, materially different or failed workloads. Preserve unfavorable results and report unavailable metrics as unavailable.

## Manual application and development checks

Perform manual checks after automatic captures so interactive work and source edits do not change their conditions. The consumer provides fixture links and a backend selector, plus **Enable audio**, **Fullscreen**, **Lock pointer**, **Verify save round trip**, **Reload application** and **Close application** controls. The advanced 2D fixture also exercises actual engine audio and input.

For a source-map and live-preview session, copy the built content into a disposable preview directory. Create a separate development manifest beside the staged executable so its existing relative `game` and `runtime` paths remain valid:

```powershell
Set-Location 'C:\src\ExoJS'
$qualificationRoot = (Resolve-Path 'D:\ExoJS-qualification\rtx5070ti-run-01').Path
$previewContent = Join-Path $qualificationRoot 'manual-preview\game'
New-Item -ItemType Directory -Path (Split-Path $previewContent) -Force | Out-Null
Copy-Item -LiteralPath (Join-Path $qualificationRoot 'consumer\game') -Destination $previewContent -Recurse
$manualManifest = Get-Content -Raw (Join-Path $qualificationRoot 'portable\application.json') | ConvertFrom-Json
$manualManifest.profile = 'development'
$manualManifest.id = 'org.exojs.desktop.qualification.manual'
$manualManifest | ConvertTo-Json -Depth 10 | Set-Content -Encoding utf8 (Join-Path $qualificationRoot 'portable\application.manual.json')

node native/runtime/tools/dev-preview.ts --content $previewContent --port 5173 --watch-consumers
```

In a second PowerShell terminal, launch the actual native executable:

```powershell
$qualificationRoot = (Resolve-Path 'D:\ExoJS-qualification\rtx5070ti-run-01').Path
& (Join-Path $qualificationRoot 'portable\ExoRuntime.exe') `
  --app (Join-Path $qualificationRoot 'portable\application.manual.json') `
  --url 'http://127.0.0.1:5173/index.html?fixture=advanced2d&backend=webgpu&dpr=1' `
  --devtools --gpu-diagnostics `
  --log-file (Join-Path $qualificationRoot 'logs\manual-preview.jsonl')
```

Repeat with `backend=webgl2`. `dpr=2` selects the higher backing resolution for an explicit high-DPI rendering check; record Windows scaling and actual canvas dimensions separately. The preview server supplies the local application's required isolation and CSP headers. `--watch-consumers` rebuilds changes in the existing consumer/contracts source and requests a controlled page reload through Vite. It does not claim that every scene object can survive arbitrary JavaScript HMR.

Set a breakpoint in the original TypeScript through Developer Tools. Make a small visible consumer source or asset change, observe rebuild/reload, and verify that the same game code runs in the native window. Save relevant logs and screenshots, then revert only the deliberate qualification edit before any further clean-source benchmark run. Close the game through its UI before stopping the preview server; force-stopping the server's process is not a clean native lifecycle test.

The development console can inspect `window.__EXO_CONSUMER__.snapshot()`. Save this JSON alongside screenshots when reviewing feature checks, actual adapter identity, backend health, input observations or native I/O. Its `input` counters record actual engine keyboard, pointer, wheel and gamepad signals with bounded counts; compare before/after snapshots during each physical interaction. Its `gpuLifecycle` retains WebGL loss/restoration and WebGPU loss event counts so brief state transitions remain observable. These are fixture diagnostics, not a new public engine API.

### Required manual result record

Create `manual-results.json` beside `qualification.json`. Use the source commit from the automated record and a named operator. An example pending entry is:

```json
{
  "schemaVersion": 1,
  "sourceCommit": "COPY_FROM_QUALIFICATION_JSON",
  "operator": null,
  "observedAtUtc": null,
  "checks": [
    {
      "id": "display.resize",
      "status": "pending",
      "notes": "",
      "artifacts": []
    }
  ]
}
```

Use `pass`, `fail`, `pending` or `unsupported`. Artifact paths are relative to the evidence directory. Record an unavailable monitor, controller or audio device as unavailable evidence, not a successful check. Do not replace missing sensor readings with zero.

| Check IDs                                                                     | Procedure and required observation                                                                                                                                                                                                                                                                 |
| ----------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `display.resize`, `display.dpi`, `display.fullscreen`                         | Resize to the minimum and back, move between available DPI settings, enter/leave borderless fullscreen, and inspect both backends for clipping, stale dimensions, stretching and correct cursor coordinates. Exclusive display-mode fullscreen and guaranteed VRR/VSync controls are not supplied. |
| `display.multimonitor`, `display.focus`                                       | Move across available monitors/refresh rates, alt-tab, minimize/restore and reactivate. Record actual refresh/scaling and background CPU/power behavior. A timer callback interval alone does not establish presentation quality.                                                                  |
| `input.keyboard`, `input.pointer`, `input.gamepad`                            | Exercise actual ExoJS keyboard and pointer behavior, wheel, pointer capture, pointer lock and Escape release, high-rate mouse motion, controller connection/buttons/axes/disconnection/reconnection and focus loss. Gamepad API presence is not a controller test.                                 |
| `audio.playback`, `audio.stream`, `audio.worklet`                             | Activate audio with the UI, hear engine sound, play/seek/loop the local media, and verify both external-module and Blob AudioWorklet checks. Capture errors and actual output behavior. Worklet callback success alone does not prove audible output.                                              |
| `audio.device-change`, `audio.focus`                                          | Change the output device while active, minimize/restore, suspend/resume where available, and close during playback. Record interruption/recovery semantics and any device-specific failure.                                                                                                        |
| `gpu.webgl-loss`, `gpu.webgpu-loss`, `gpu.process-failure`                    | Inject loss into the actual application context/device, inspect the backend error state, and verify the engine's declared recovery or explicit failure behavior. Kill only the recorded owned GPU process for a separate process-failure test. Never kill every WebView2 process on the machine.   |
| `storage.persistence`, `storage.multi-app`                                    | Use native save round trip, relaunch and verify the file. Verify browser IndexedDB persistence across separate launches, rejection of a simultaneous same-ID instance and successful independent distinct-ID instances. A same-page IndexedDB round trip does not prove persistence.               |
| `lifecycle.initialization`, `lifecycle.active-io`, `lifecycle.timeout`        | Close during initialization and during active reads, exercise an unresponsive teardown, and inspect owned process exit. Exit code 75 or `host.shutdown-timeout` is a failed lifecycle cell even if the harness removes its remaining child tree.                                                   |
| `dev.reload`, `dev.sourcemaps`, `dev.profile-policy`                          | Confirm visible controlled reload, mapped TypeScript breakpoints, native logs and rejection of development/debugging options by the release manifest. Check the real release process arguments/listeners.                                                                                          |
| `distribution.offline`, `distribution.protected-path`, `distribution.notices` | Launch the extracted release ZIP with networking disconnected and no development server, verify a machine without development tools, test spaces/non-ASCII/protected installation paths and review complete notices/runtime files.                                                                 |

The fixture includes explicit fault helpers that operate on its actual engine context/device. In the development console, save a snapshot and then inject loss:

```javascript
window.__EXO_CONSUMER__.snapshot();
window.__EXO_CONSUMER__.injectGpuLoss();
```

For WebGL2, inspect `snapshot().gpuLifecycle.webglLosses` and `webglRestorations` against their previous values. The existing engine schedules restoration, so a quickly restored context can already report `contextLost: false` when polled. Require the retained event evidence and healthy rendered output; do not fail solely because polling missed the transient lost state. If restoration is still pending, the explicit helper can request it:

```javascript
window.__EXO_CONSUMER__.restoreWebGlContext();
window.__EXO_CONSUMER__.snapshot();
```

The restore helper is a no-op after automatic restoration. Record an unavailable `WEBGL_lose_context` extension explicitly. A requested restore is not a successful engine restore until rendering and resource ownership are verified. For WebGPU, injection calls the current engine device's `destroy()` and should increment `gpuLifecycle.webgpuLosses` and produce the recorded lost/error state; it does not promise automatic device recreation. Reload to create a fresh application after collecting evidence. A GPU-process fault is a separate test from either API-level injection.

To verify browser persistence without adding game features, write a unique record in the development console:

```javascript
await new Promise((resolve, reject) => {
  const request = indexedDB.open('exo-desktop-persistence', 1);
  request.onupgradeneeded = () => request.result.createObjectStore('check');
  request.onerror = () => reject(request.error);
  request.onsuccess = () => {
    const database = request.result;
    const record = { token: crypto.randomUUID(), writtenAtUtc: new Date().toISOString() };
    const transaction = database.transaction('check', 'readwrite');
    transaction.objectStore('check').put(record, 'relaunch');
    transaction.oncomplete = () => {
      database.close();
      resolve(record);
    };
    transaction.onabort = () => {
      database.close();
      reject(transaction.error);
    };
  };
});
```

Save the returned token. Close the host normally, relaunch the same application identity and read it again without writing:

```javascript
await new Promise((resolve, reject) => {
  const request = indexedDB.open('exo-desktop-persistence', 1);
  request.onupgradeneeded = () => {
    request.transaction.abort();
  };
  request.onerror = () => reject(request.error);
  request.onsuccess = () => {
    const database = request.result;
    const read = database.transaction('check').objectStore('check').get('relaunch');
    read.onsuccess = () => {
      database.close();
      resolve(read.result);
    };
    read.onerror = () => {
      database.close();
      reject(read.error);
    };
  };
});
```

Require the original token. Keep the browser profile intact. Native saves live in `%LOCALAPPDATA%/ExoJS/<id>/saves`; the browser profile is `%LOCALAPPDATA%/ExoJS/<id>/browser/profile`. Record distinct-ID storage isolation as well as same-ID exclusion. The content consumer's ordinary same-page IndexedDB check intentionally deletes its own temporary database and cannot establish this relaunch result.

## Disconnected portable distribution

Use the already-created ZIP, not the later modified preview directory. Extract to a fresh destination:

```powershell
Expand-Archive `
  -LiteralPath 'D:\ExoJS-qualification\rtx5070ti-run-01\ExoJS-Desktop-Qualification-windows-x64.zip' `
  -DestinationPath 'C:\ExoJS-offline-test'

& 'C:\ExoJS-offline-test\portable\ExoRuntime.exe' `
  --log-file 'D:\ExoJS-qualification\rtx5070ti-run-01\logs\disconnected-startup.jsonl'
```

Disconnect networking before that launch and keep the preview server stopped. Exercise every consumer, both supported backends, local media and save round trip, then close normally and inspect process exit. Separately test a Windows installation without Node/npm/pnpm/Vite. A clean VM can establish distribution/toolchain independence, but its graphics do not substitute for the physical RTX run.

The host runs without requesting elevation and writes application state under the user's local application-data directory. Test the final extracted layout in a protected install location and with spaces/non-ASCII characters. If Windows 10 is to be advertised, execute its specific Fixed Runtime AppContainer ACL cases after ZIP extraction; the ACLs applied to the original staging tree do not prove an unrelated extraction has them. See [Microsoft's distribution requirements](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/distribution).

Keep the archive SHA-256, full runtime inventory, host signature status and notice review together. The unsigned local artifact does not qualify signed distribution, SmartScreen behavior, an installer or Store submission.

## Failure handling and admission

Keep the complete failed output directory. Review `qualification.json`, the relevant `logs/` entry and per-cell `result.json` before rerunning into a fresh directory. Do not delete failed cells, bypass adapter admission, disable the sandbox, force a software renderer or reduce a workload to turn the same evidence set green.

The native host sets a 30-second startup deadline for environment/controller/bootstrap work and a separate 10-second shutdown-failure deadline. These timers require a responsive native UI message pump. On shutdown timeout it records `host.shutdown-timeout`, attempts termination only through its recorded owned browser handle, and exits with code 75 to avoid an indefinitely blocked worker join. A browser PID never reported by the runtime cannot be treated as an observed exit; descendant behavior in those faults remains a Windows qualification item. This is bounded failure handling, not a promise of successful teardown.

Windows compile/test CI, local portable launch, admitted physical rendering, inspected visual output, reviewed presentation traces and optical latency are separate outcomes. Admit only the claims supported by the completed records. The content consumer's ExoPack fixture qualifies transport of a real unencrypted pack through range/ETag reads and Loader mounting; encrypted/signed key policy stays in the browser ExoPack interfaces and native key providers remain unimplemented. Native Linux/macOS, Windows ARM64, Steam Overlay, Steam Deck, Store SDKs, signed installers and automatic application updates remain pending independent work. The current host and reference byte fixture do not qualify them.
