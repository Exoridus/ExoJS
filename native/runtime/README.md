# ExoJS native desktop runtime

ExoJS desktop hosts run ordinary built web content in a windowed Chromium runtime. CEF is the preferred bundled host for new portable applications. WebView2 remains the Windows reference and an optional implementation. Core ExoJS has no native dependency or runtime import.

For a first application, start with the [sample consumers](consumers/README.md). For packaging checks, use the [host tools](tools/README.md). The optional [TypeScript contracts](typescript/README.md) describe the boundary between the page and its host.

The implementation is under qualification. A native build, software content test, physical GPU run, signed distribution and Store compatibility are separate evidence classes. See the [qualification plan](docs/qualification-plan.md) and the eventual exact-head qualification record before using a distribution as a released runtime.

## Architecture and integration

- [Browser-host research](docs/research.md): CEF, WebView2, Electron, Tauri/WRY and relevant alternatives, using primary sources.
- [Architecture decisions](docs/decision.md): Windows backend, local content origin, optional package boundary and presentation policy.
- [Platform contracts](docs/platform-contracts.md): filesystem, native requests, deployment manifest, ExoPack/CLI/security/Store boundaries and licensing.
- [Qualification plan](docs/qualification-plan.md): required consumers, measurement boundaries and Windows/RTX acceptance.
- [Windows hardware handoff](docs/windows-handoff.md): prepared build, artifact, comparison and manual qualification workflow.
- [Security and maintenance](docs/security-and-maintenance.md): enforced trust boundaries, dependency provenance and browser security updates.

The executable launches `application.json` beside itself by default. `--app PATH` selects another deployment manifest. Select the distribution explicitly when packaging.

| Manifest `runtime.distribution` | Windows x64 executable                           | Content                                                                                                                                                 |
| ------------------------------- | ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `cef`                           | Official CEF bootstrap and same-named client DLL | Built local content in all profiles. The browser payload sits alongside the executable. Omit `runtime.path`.                                            |
| `fixed`                         | `exo-runtime.exe`                                | Built local content with the complete Fixed Version WebView2 runtime at `runtime.path`. Existing manifests that omit distribution retain this default.  |
| `evergreen`                     | `exo-runtime.exe`                                | Nonrelease profiles with an installed WebView2 runtime. The development profile can use an explicit loopback `--url` with either WebView2 distribution. |

`--devtools`, `--debug-port PORT`, `--gpu-diagnostics` and timed test exit are nonrelease facilities. The host rejects arbitrary browser flags and remote application navigation.

One process owns one application window and an exclusive persistent browser profile. A second process with the same application ID fails clearly; different application IDs can run independently. Browser IndexedDB and caches persist across launches. Native saves, configuration and content caches use separately authorized directories below LocalAppData/ExoJS/application-id. The installed content directory is read-only.

## Contributor builds

Windows needs Visual Studio 2022 C++ tools, a Windows SDK, CMake 3.24 or newer and an x64 build shell. CMake verifies the pinned browser SDK archive and JSON header by SHA-256. Players launch the bundled executable directly.

```powershell
cmake -S native/runtime -B .workspace/runtime/cef -A x64 -DEXO_RUNTIME_BUILD_CEF=ON -DEXO_RUNTIME_BUILD_WINDOWS_HOST=OFF
cmake --build .workspace/runtime/cef --config Release --target exo-cef --parallel 2
```

The CEF executable and payload appear in `.workspace/runtime/cef/cef-player/Release`. For an offline build, pass `-DEXO_CEF_ARCHIVE=<pinned archive>` and `-DEXO_RUNTIME_JSON_HEADER=<pinned header>`. The staging tool verifies the complete browser payload again. See the [portable staging instructions](tools/README.md#portable-windows-staging).

To build the WebView2 reference, use its existing target.

```powershell
cmake -S native/runtime -B .workspace/runtime/windows -A x64
cmake --build .workspace/runtime/windows --config Release --parallel 2
ctest --test-dir .workspace/runtime/windows -C Release --output-on-failure
cmake --install .workspace/runtime/windows --config Release --prefix .workspace/runtime/host-windows-x64
```

The host build is separate from the roughly 985 MB complete Fixed Runtime. Acquire and verify that runtime using the committed dependency lock:

```powershell
pwsh -File native/runtime/tools/acquire-runtime.ps1
```

For offline contributor builds, supply the already verified SDK/header paths accepted by CMake and an existing CAB to the acquisition script. Do not remove runtime files based only on whether one sample application starts.

The shared native core also builds on Linux for file/protocol correctness tests. This is not a Linux desktop-host support claim:

```sh
cmake -S native/runtime -B .workspace/runtime/build -DCMAKE_BUILD_TYPE=Debug
cmake --build .workspace/runtime/build --parallel 2
ctest --test-dir .workspace/runtime/build --output-on-failure
node --experimental-strip-types --test native/runtime/typescript/test/*.test.ts native/runtime/tools/tests/*.test.ts
```

The Linux-only `exo-runtime-test-server` is a bounded loopback test adapter over the actual C++ resource service. Windows production uses resource interception and opens no local listening socket. The test adapter is not distributed to players.

## Optional application contract

The private source package in `typescript/` has no side effects and performs no network request unless a native marker or explicit development endpoint exists. Applications can connect when they need native services:

```ts
import { connectDesktop } from '@codexo/exojs-runtime-contracts';

const desktop = await connectDesktop();
if (desktop) {
  const file = await desktop.openFile('content', 'world/region-data.bin');
  try {
    const header = await file.read(0n, 64);
    // Pass source bytes to an application decoder; ExoPack content uses AssetPack directly.
  } finally {
    file.close();
  }
  desktop.onShutdown(() => app.destroy());
}
```

The package is unpublished while the protocol and Windows implementation are qualified. The example is an integration contract, not an instruction to install an available npm release. File bytes use binary fetch/Range; small explicit controls use JSON. Installed `.exopack` files are consumed through the existing browser `AssetPack` range reader and `Loader.mount()`: the native resource service supplies the ExoPack MIME type, `Accept-Ranges`, a strong `ETag` and version-bound `If-Match` checks instead of parsing or owning ExoPack identities, decoding, encryption or resource lifetime. Project builds produce those packs through the existing `exo assets pack` / Vite asset pipeline. Native request cancellation is negotiated as a capability; an atomic write that has already committed cannot be undone by cancellation.

## Scope and distribution

The initial packaged security profile permits local content, Blob resources and data assets, while remote API/CDN/network allowlists remain future manifest work. Application entry points still construct and destroy their own ExoJS `Application`. The native host does not select scenes or replace the engine's backend lifecycle. Hardware and browser feature availability remain dynamic facts.

The CEF build accepts an explicit `--comparison` mode for loopback fixtures from its unpackaged output directory. Electron remains an isolated comparison control. Windows x64 is the implemented desktop target. CEF serves dedicated workers, shared workers and AudioWorklets from the installed origin. The pinned CEF build does not support service-worker registration at that origin. See the [request context boundary](docs/platform-contracts.md). Linux and macOS need their own window, process bootstrap and sandbox integration, plus a native qualification matrix. Store SDKs, installers, signing and updaters remain separate work.

No package publication, release creation, merge, installer trust or signing is implied by a successful native build.
