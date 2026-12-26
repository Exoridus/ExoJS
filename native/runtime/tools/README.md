# Runtime tooling adapters

These tools operate on prepared native artifacts and normal built applications. They are private qualification adapters for future CLI integration, not a second `exo` command hierarchy. Use the repository's supported Node/pnpm versions for tooling. Players do not need Node, pnpm, Vite or these scripts.

## Build and preview

```sh
pnpm build
node native/runtime/tools/build-consumers.ts --out .workspace/runtime/consumer --profile development
node native/runtime/tools/dev-preview.ts --content .workspace/runtime/consumer/game --port 5173 --watch-consumers
```

`dev-preview.ts` binds only `127.0.0.1`, requires its selected port, serves COOP/COEP and a development CSP, and uses the installed Vite client and authenticated HMR WebSocket. Built JS/CSS/assets participate in ordinary Vite reload behavior. `--watch-consumers` additionally watches actual consumer TypeScript/native-contract sources, rebuilds through esbuild, copies generated content and sends a controlled reload. Source maps retain TypeScript source content. Errors are reported without deleting the previously served application. Old hashed chunks remain for pages finishing a prior load; produce a clean release build separately.

```powershell
node native/runtime/tools/dev-preview.ts --content .workspace/runtime/consumer/game --port 5173 --host C:/ExoRuntime/exo-runtime.exe --manifest C:/ExoRuntime/application.json --watch-consumers
```

The native manifest must permit development and identify its runtime. A release manifest cannot be promoted by a URL flag. `--ready-file FILE` writes JSON with `origin`, `url`, `port`, `content` and PID for orchestration, refusing to overwrite an existing receipt. `desktopLaunchArguments()` in `runtime-artifacts.ts` exposes validated, shell-free argv for future launch tooling. The host remains authoritative for release/debug policy.

## Portable Windows staging

For CEF, build the pinned Windows target as described in the [runtime README](../README.md#contributor-builds). Set `runtime.distribution` to `cef` in the built application's manifest and omit `runtime.path`.

```powershell
$cef = '.workspace/runtime/cef/cef-player/Release'
node native/runtime/tools/runtime-artifacts.ts --host "$cef/exo-cef.exe" --runtime "$cef" --manifest .workspace/runtime/consumer/application.json --content .workspace/runtime/consumer/game --out .workspace/runtime/MyGame --executable-name MyGame.exe
```

Staging verifies the complete flattened CEF browser payload against the pinned inventory. The vendor sandbox bootstrap becomes `MyGame.exe`, and the matching client becomes `MyGame.dll`. The shipped runtime includes all browser libraries, locale packs, resources and notices. The optional console bootstrap and linker import library are contributor files. ZIP the staged directory and launch `MyGame.exe` from its extracted location.

CEF uses the bundled ExoJS icon by default. Configure the native build with `-DEXO_RUNTIME_ICON=C:/path/to/application.ico` for custom branding. Supply a multi-resolution ICO with 16, 24, 32, 48, 64, 128 and 256 pixel images. Windows staging uses PowerShell 7 to apply the icon to a copy of the verified vendor bootstrap before signing. It records the bootstrap, icon and resulting executable hashes in `artifact.json`. The shipped directory has the icon embedded in its executable.

For WebView2 Fixed Version, acquire the complete runtime with `acquire-runtime.ps1` and build/install the native CMake target with its SDK notices.

```powershell
node native/runtime/tools/runtime-artifacts.ts --host C:/build/install/exo-runtime.exe --notices C:/build/install/notices --runtime C:/dependencies/webview2-fixed --inventory C:/dependencies/webview2-fixed.inventory.json --archive C:/dependencies/webview2.cab --manifest .workspace/runtime/consumer/application.json --content .workspace/runtime/consumer/game --out C:/artifacts/MyGame --executable-name MyGame.exe
```

`stagePortable()` checks a Windows x64 PE header, manifest destinations, entry presence and license notices. It verifies the complete CAB SHA-256, every extracted file and the canonical extracted-tree root against `dependencies.lock.json`, then copies the entire runtime. Replacing both a runtime file and its supplied inventory cannot bypass that pinned root. Missing/extra files, links, Windows case collisions and overlapping destinations reject. The destination must be new; only staging directories created by the invocation are removed on failure.

`artifact.json` records host/content hashes and complete runtime inventory. Execution, signing, installer, store and physical graphics qualification remain explicitly pending. An inspected PE header is not a successful Windows launch. No runtime files are stripped to reduce footprint. Installer construction, signing services, artifact publication and updates belong to subsequent integration.

## Correctness and browser evidence

Build the native `exo-runtime-test-server` CMake target first. The Linux browser harness starts that actual C++ resource service; it does not replace native file handling with a JavaScript server.

```sh
pnpm exec playwright install chromium ffmpeg
node native/runtime/tools/consumer-browser.ts --software --backend webgl2 --fixtures minimal,advanced2d,spatial,vfx,content --manifest .workspace/runtime/consumer/application.json --out .workspace/runtime/software-webgl2
node native/runtime/tools/consumer-browser.ts --software --software-vulkan --backend webgpu --fixtures minimal,advanced2d,spatial,vfx,content --manifest .workspace/runtime/consumer/application.json --out .workspace/runtime/software-webgpu-vulkan
```

`--browser` selects an explicit existing browser executable. `--server` selects the native resource test server. `--url` uses an already running trusted test origin. `--cdp` attaches to a separately launched comparison host. A fresh `--out` directory is required. `--capture` adds PNG and video evidence with per-cell paths and hashes; run captures separately from performance. A visual reference pass can use `--freeze-after-samples` with fixed warmup/sample counts. `--manual-start` verifies that the ready application holds simulation and measurement frames at zero before explicitly beginning warmup, so metadata collection cannot consume the sample window.

Software Vulkan is an explicit WebGPU-only diagnostic. It requires `--software --backend webgpu` and is never applied to a physical run, native host or ordinary engine CI. The harness keeps browser sandboxing enabled and rejects command lines with disabled sandbox, web security or certificate checks. OS restrictions and runtime-internal GPU sandbox state remain part of the recorded evidence.

The programmatic `runConsumers({ cdp, url, allowSoftware: true })` policy supports native CI functional checks when the runner may expose an identified software or hardware adapter. It requires CDP attachment, cannot be combined with software-only admission, and records `physicalGpuQualified: false`. Attaching through CDP never applies or invents browser launch flags. Ordinary software-only captures and physical-adapter admission retain their separate policies.

`windows-smoke.ts` executes the actual Windows host with pinned local content, two debugger-assisted sessions and a separate release-profile session. The release page writes its own bounded report through the saves capability and exits without a debugger. The checks include browser/native persistence, native ranges above 4 GiB, strong-ETag/`If-Match` conditional ranges, ExoPack MIME/range serving, workers, WASM, worklets, navigation denial, window sizing and owned-process cleanup. `windows-consumer-smoke.ts` then reuses that complete runtime and a clean `build-consumers.ts` output to execute all five actual ExoJS WebGL2 fixtures; the content fixture opens and mounts an installed ExoPack v1 pack through the host's range reader. It requires healthy nonzero rendering, native host metadata, screenshots and clean teardown. These CI captures identify the executing adapter but do not qualify physical RTX performance or audible output.

`windows-smoke.ts --cef` applies the same installed protocol checks to CEF. `windows-consumer-smoke.ts --cef --backend webgl2` and `--backend webgpu` run the native engine fixtures with adapter observations. `cef-package-smoke.ts` stages and executes a fresh extracted ZIP from the current consumer build. It checks release-profile execution, engine draw submission, blocked fetch and WebSocket traffic to a loopback canary, and owned-process cleanup with system networking enabled.

`cef-smoke.ts` executes the explicit CEF comparison mode with its official sandbox bootstrap and tests the same public Playwright attachment used by the physical comparison. It retains actual CDP target types and requires successful evaluation, a capture and observed `CefShutdown` completion. An unsupported debugger path is retained as a failure, not silently replaced by a different runtime. The scoped native workflow publishes these logs independently of the executable artifacts.

`run.json` schema version 2 records the harness commit/dirty state, application build receipt identity when available, browser version/command line/system info, OS, configuration, per-cell outcomes and limitations. Each cell has raw consumer samples, median/p95/p99 summaries, adapter admission, process-tree memory observations, health checks, actual draw submission, console diagnostics and teardown results. Linux RSS sums double-count shared pages; PSS is separate when readable. Neither metric is Windows physical memory qualification. The Windows comparison orchestrator and physical handoff are documented in the runtime qualification guide.

## Build specialization proof

```sh
node native/runtime/tools/specialization.ts --out .workspace/runtime/specialization
```

`runtimeDefines()` supplies build-profile constants to a future CLI/bundler. The proof emits browser/desktop variants and a receipt. The browser variant contains zero native-contract bytes and makes no service probe; a WebGPU-only application branch retains its dynamic hardware check. This demonstrates optional native package boundaries, not complete specialization of the engine renderer factory.

## Targeted tests

```sh
pnpm exec tsc --noEmit -p native/runtime/typescript/tsconfig.json
pnpm exec tsc --noEmit -p native/runtime/consumers/tsconfig.json
pnpm exec tsc --noEmit -p native/runtime/tools/tsconfig.json
node --test native/runtime/typescript/test/desktop-runtime.test.ts native/runtime/tools/tests/runtime-artifacts.test.ts native/runtime/tools/tests/native-service.test.ts native/runtime/tools/tests/specialization.test.ts native/runtime/tools/tests/dev-preview.test.ts native/runtime/tools/tests/rendering-requirement.test.ts
```

Artifact tests use explicitly synthetic PE/archive fixtures only for validation. Native HTTP tests exercise the real C++ implementation, including a sparse file beyond 5 GiB and root escape refusals. The development test observes a real Vite module update over its authenticated WebSocket. Browser, native Windows, physical GPU and visual acceptance remain independent qualification layers.
