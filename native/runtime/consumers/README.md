# Native runtime consumers

These are real ExoJS applications using the built public engine entry points. They share one small application shell so the same code and generated content run under the native host, normal Chromium and comparison hosts. The package is private and is outside the npm publication matrix.

| Fixture      | Application behavior                                                                                                                                                                                                                                                        |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `minimal`    | Ordinary `Application`/`Scene`, local PNG and font, graphics primitives, sprite animation, clean teardown                                                                                                                                                                   |
| `advanced2d` | Sprite population in eight parent groups, retained sprites, text, engine UI, audio unlock/playback, dynamic texture commits and a live render texture                                                                                                                       |
| `spatial`    | Native spatial world, two camera views, lit meshes, shadows, texture-array instances and dynamic instance updates                                                                                                                                                           |
| `vfx`        | Three native particle systems, available GPU simulation, forces, alpha fading, render texture composition and blur                                                                                                                                                          |
| `content`    | The minimal application plus split modules, a module worker, streaming WASM, external and Blob AudioWorklets, SHA-256, SharedArrayBuffer, IndexedDB, local media metadata, browser/native range reads, an installed ExoPack v1 range-reader/Loader fixture and native saves |

The development consumer is the same application served by Vite. JavaScript and asset edits use the existing development server and controlled reload; there is no separate gameplay implementation. The random-access binary is an explicitly labeled reference fixture with known bytes; `assets/content.exopack` is a real ExoPack v1 pack written during the consumer build with the project's `writeAssetPack` writer, containing JSON, multi-block binary, PNG and cooked KTX2 entries.

```sh
pnpm build
node native/runtime/tools/build-consumers.ts --out .workspace/runtime/consumer --profile development
```

The result contains `application.json`, `game/index.html`, code-split modules, source maps, loose assets and license notices. `consumer-build.json` records the source commit, dirty state, engine source stamp and esbuild input/output graph. The native executable and browser runtime are acquired and staged separately; see the [tooling guide](../tools/README.md).

Open these paths inside a comparison host:

```text
/index.html?fixture=minimal&backend=webgl2
/index.html?fixture=advanced2d&backend=webgpu&population=4000
/index.html?fixture=spatial&backend=webgpu&population=4000
/index.html?fixture=vfx&backend=webgl2&population=4000
/index.html?fixture=content&backend=webgpu
```

A host rendering requirement narrows the allowed query choice. `auto` uses the configured backend if one is required. An explicitly incompatible backend fails before startup. `Application` still performs its normal browser/adapter validation.

## Measurement and visual boundaries

`globalThis.__EXO_CONSUMER__` exposes `ready`, `complete`, `snapshot()`, `startMeasurement()`, `freeze()` and `destroy()` for the prepared harnesses. The snapshot contains raw typed-array samples converted only at collection time, host and actual engine-device identity, startup boundaries, feature checks, I/O timings, errors and current backend health.

The measured platform wraps the complete engine callback, including post-frame work and final cleanup. Scene update and draw collection are separate metrics. RAF callback cadence is not visible presentation timing. The asynchronous GPU timer is retained as its latest observation, not mislabeled as one fresh sample per frame. Engine GPU byte accounting is not driver VRAM measurement. Browser event timestamp to completed callback does not include physical device sampling or display scanout.

The default `deterministic=1` supplies fixed 60 Hz simulation timestamps for matched workloads; CPU timings and RAF cadence still use actual monotonic time. Scene state does not advance before readiness. `warmup` and `samples` bound the measurement window. For a separate visual pass, add `freezeAfterSamples=1`; the platform preserves the completed frame after exactly the requested ready-frame count. Reload to resume. Keep video capture/readback work separate from timed comparisons.

For externally coordinated comparisons, add `manualStart=1`. Readiness still indicates that the application and required assets have loaded, while simulation remains at time zero and no measurement frames accumulate. After collecting runtime metadata and preparing independent tracing, call `startMeasurement()` once to begin warmup. Repeated calls do not reset accumulated work. The browser runner's `--manual-start` check verifies this gate before starting it.

Content I/O samples verify exact returned bytes and bound each operation. Their browser-first/native-second order and uncontrolled operating-system cache are recorded. They are functional observations, not a controlled conclusion that one transport is faster.

The runner rejects samples with zero draw submission, backend loss, unexpected adapter identity or application errors. Software adapters can establish correctness only under explicitly selected software profiles. The ordinary software WebGPU profile can fail canvas presentation even when `requestDevice()` succeeds; the separately labeled `--software-vulkan` diagnostic reuses the established ExoJS VFX recipe. Preserve both outcomes. Screenshots, actual sound, hardware input, DPI/fullscreen transitions and physical presentation still require their dedicated checks.

## Manual lifecycle and input probes

`snapshot().input` holds bounded counters from real engine input signals: key down/up, pointer down/up/move, wheel, gamepad connection/disconnection, gamepad button and axis events. API presence does not imply a physical controller was tested. Keyboard or pointer automation is not physical latency evidence.

`injectGpuLoss()` explicitly destroys the actual WebGPU device or uses the actual WebGL `WEBGL_lose_context` extension. The resulting errors and backend health remain visible. `snapshot().gpuLifecycle` retains loss/restoration event counts, so a quickly restored WebGL context is observable even when polling misses its transient lost state. Explicit WebGPU destruction is intentional device loss; this helper does not promise automatic device recovery. Reload for a fresh application. The existing engine schedules WebGL restoration; `restoreWebGlContext()` can request it while loss is still pending and is a no-op once restored. These functions belong only to the qualification fixture, not the native bridge or engine API.

```sh
pnpm exec tsc --noEmit -p native/runtime/consumers/tsconfig.json
```

Audio starts after a user action, native saves are capability gated, and ordinary browser executions have no native service probe.
