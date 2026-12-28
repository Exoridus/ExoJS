import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { createDecoratorPlugin, createShaderPlugin } from '@codexo/exojs-build';
import { createJsdomTestProject, srcConditions, workerTransformPlugin, workletTransformPlugin } from '@codexo/exojs-config/vitest';
import { playwright } from '@vitest/browser-playwright';
import { webdriverio } from '@vitest/browser-webdriverio';
import { configDefaults, defineConfig, type Plugin } from 'vitest/config';

import { assetLibrary } from './packages/exojs-assets/src/vite.ts';
import { CHROMIUM_WEBGL2_ARGS, CHROMIUM_WEBGPU_ARGS, FIREFOX_WEBGL2_PREFS } from './scripts/ci/browser-profiles.ts';
import { fileProgressReporterPlugin } from './scripts/ci/file-progress-reporter.ts';
import { emitAllocationRecord, startHeapSampling, stopHeapSampling } from './test/perf/webgpu/heapSamplingCommands.ts';
import { prepareGuideMedia } from './test/rendering/browser/guideMediaCommand.ts';
import { startGuideMotion, stopGuideMotion } from './test/rendering/browser/guideMotionCommands.ts';
import { writeLightingGpuProbeEvidence, writeLightingVisualEvidence } from './test/rendering/browser/lightingVisualCommand.ts';
import { resetParityEvidence, writeParityEvidence } from './test/rendering/parity/evidenceSink.ts';

// Note: Vite alias matching uses longest-first order. Subpath aliases must come
// before the root alias so '@codexo/exojs/renderer-sdk' resolves before '@codexo/exojs'.
// These map the PUBLIC cross-package specifiers to source for in-repo tests.
// Package-internal `#*` imports are NOT aliased - they resolve through each
// package's own package.json#imports map via the source conditions (see
// @codexo/exojs-config/vitest `srcConditions`).
const aliasConfig = [
  // Standalone guide snippets use the Playground's public URLs. Serve the hash-checked files staged by prepareGuideMedia.
  { find: '/vendor/exojs-assets/media', replacement: fileURLToPath(new URL('./packages/exojs-assets/media', import.meta.url)) },
  { find: '@examples/runtime', replacement: fileURLToPath(new URL('./examples/shared/runtime.ts', import.meta.url)) },
  { find: '@codexo/exojs/extensions', replacement: fileURLToPath(new URL('./src/extensions/index.ts', import.meta.url)) },
  { find: '@codexo/exojs/renderer-sdk', replacement: fileURLToPath(new URL('./src/renderer-sdk.ts', import.meta.url)) },
  { find: '@codexo/exojs/network', replacement: fileURLToPath(new URL('./src/network/index.ts', import.meta.url)) },
  { find: '@codexo/exojs/formats', replacement: fileURLToPath(new URL('./src/formats.ts', import.meta.url)) },
  { find: '@codexo/exojs/exopack', replacement: fileURLToPath(new URL('./src/exopack.ts', import.meta.url)) },
  { find: '@codexo/exojs/streaming', replacement: fileURLToPath(new URL('./src/streaming.ts', import.meta.url)) },
  { find: '@codexo/exojs/debug', replacement: fileURLToPath(new URL('./src/debug/index.ts', import.meta.url)) },
  { find: '@codexo/exojs/jsx-runtime', replacement: fileURLToPath(new URL('./src/jsx/runtime.ts', import.meta.url)) },
  { find: '@codexo/exojs/jsx-dev-runtime', replacement: fileURLToPath(new URL('./src/jsx/devRuntime.ts', import.meta.url)) },
  { find: '@codexo/exojs/jsx', replacement: fileURLToPath(new URL('./src/jsx/index.ts', import.meta.url)) },
  {
    find: /^@codexo\/exojs-assets$/,
    replacement: fileURLToPath(new URL('./packages/exojs-assets/src/index.ts', import.meta.url)),
  },
  {
    find: /^@codexo\/exojs-assets\/([a-z]+)$/,
    replacement: `${fileURLToPath(new URL('./packages/exojs-assets/src/generated/', import.meta.url))}$1.ts`,
  },
  // The runtime-module subpaths map to the module sources; the build compiles
  // the same sources into `dist/esm/<subpath>/`, which this lane never builds.
  { find: '@codexo/exojs/particles', replacement: fileURLToPath(new URL('./packages/exojs-particles/src/index.ts', import.meta.url)) },
  {
    find: '@codexo/exojs/audio-fx/formats',
    replacement: fileURLToPath(new URL('./packages/exojs-audio-fx/src/formats.ts', import.meta.url)),
  },
  { find: '@codexo/exojs/audio-fx', replacement: fileURLToPath(new URL('./packages/exojs-audio-fx/src/index.ts', import.meta.url)) },
  {
    find: '@codexo/exojs/tilemap-physics',
    replacement: fileURLToPath(new URL('./packages/exojs-tilemap-physics/src/index.ts', import.meta.url)),
  },
  { find: '@codexo/exojs/tilemap', replacement: fileURLToPath(new URL('./packages/exojs-tilemap/src/index.ts', import.meta.url)) },
  {
    find: '@codexo/exojs/physics/3d/debug',
    replacement: fileURLToPath(new URL('./packages/exojs-physics/src/3d/debug.ts', import.meta.url)),
  },
  { find: '@codexo/exojs/physics/3d', replacement: fileURLToPath(new URL('./packages/exojs-physics/src/3d/index.ts', import.meta.url)) },
  { find: '@codexo/exojs/physics', replacement: fileURLToPath(new URL('./packages/exojs-physics/src/index.ts', import.meta.url)) },
  { find: '@codexo/exojs/lighting', replacement: fileURLToPath(new URL('./packages/exojs-lighting/src/index.ts', import.meta.url)) },
  { find: '@codexo/exojs/pathfinding', replacement: fileURLToPath(new URL('./packages/exojs-pathfinding/src/index.ts', import.meta.url)) },
  { find: '@codexo/exojs/vfx/formats', replacement: fileURLToPath(new URL('./packages/exojs-vfx/src/formats/index.ts', import.meta.url)) },
  {
    find: '@codexo/exojs/vfx/lighting',
    replacement: fileURLToPath(new URL('./packages/exojs-vfx/src/lighting/index.ts', import.meta.url)),
  },
  {
    find: '@codexo/exojs/spatial/lod',
    replacement: fileURLToPath(new URL('./packages/exojs-spatial/src/GeometryLod.ts', import.meta.url)),
  },
  { find: '@codexo/exojs/spatial/gpu', replacement: fileURLToPath(new URL('./packages/exojs-spatial/src/gpu.ts', import.meta.url)) },
  {
    find: '@codexo/exojs/spatial/gltf/formats',
    replacement: fileURLToPath(new URL('./packages/exojs-spatial/src/gltf/formats.ts', import.meta.url)),
  },
  {
    find: '@codexo/exojs/spatial/gltf',
    replacement: fileURLToPath(new URL('./packages/exojs-spatial/src/gltf/index.ts', import.meta.url)),
  },
  { find: '@codexo/exojs/spatial/pbr', replacement: fileURLToPath(new URL('./packages/exojs-spatial/src/pbr/index.ts', import.meta.url)) },
  {
    find: '@codexo/exojs/spatial/animation',
    replacement: fileURLToPath(new URL('./packages/exojs-spatial/src/animation/index.ts', import.meta.url)),
  },
  {
    find: '@codexo/exojs/spatial/lighting',
    replacement: fileURLToPath(new URL('./packages/exojs-spatial/src/lighting/index.ts', import.meta.url)),
  },
  {
    find: '@codexo/exojs/spatial/clustered-lights',
    replacement: fileURLToPath(new URL('./packages/exojs-spatial/src/clustered-lights/index.ts', import.meta.url)),
  },
  { find: '@codexo/exojs/spatial', replacement: fileURLToPath(new URL('./packages/exojs-spatial/src/index.ts', import.meta.url)) },
  { find: '@codexo/exojs/vfx', replacement: fileURLToPath(new URL('./packages/exojs-vfx/src/index.ts', import.meta.url)) },
  { find: '@codexo/exojs/skeleton/spine', replacement: fileURLToPath(new URL('./packages/exojs-skeleton/src/spine.ts', import.meta.url)) },
  {
    find: '@codexo/exojs/skeleton/formats',
    replacement: fileURLToPath(new URL('./packages/exojs-skeleton/src/formats.ts', import.meta.url)),
  },
  { find: '@codexo/exojs/skeleton', replacement: fileURLToPath(new URL('./packages/exojs-skeleton/src/index.ts', import.meta.url)) },
  { find: '@codexo/exojs', replacement: fileURLToPath(new URL('./src/index.ts', import.meta.url)) },
  // The adapters publish no `@codexo/exojs-source` condition, so they are
  // aliased to source for in-repo tests too.
  { find: '@codexo/exojs-tiled/formats', replacement: fileURLToPath(new URL('./packages/exojs-tiled/src/formats.ts', import.meta.url)) },
  {
    find: '@codexo/exojs-aseprite/formats',
    replacement: fileURLToPath(new URL('./packages/exojs-aseprite/src/formats.ts', import.meta.url)),
  },
  { find: '@codexo/exojs-ldtk/formats', replacement: fileURLToPath(new URL('./packages/exojs-ldtk/src/formats.ts', import.meta.url)) },
  { find: '@codexo/exojs-tiled/xml', replacement: fileURLToPath(new URL('./packages/exojs-tiled/src/xml.ts', import.meta.url)) },
  { find: '@codexo/exojs-tiled', replacement: fileURLToPath(new URL('./packages/exojs-tiled/src/index.ts', import.meta.url)) },
  {
    find: '@codexo/exojs-aseprite/binary',
    replacement: fileURLToPath(new URL('./packages/exojs-aseprite/src/binary.ts', import.meta.url)),
  },
  { find: '@codexo/exojs-aseprite', replacement: fileURLToPath(new URL('./packages/exojs-aseprite/src/index.ts', import.meta.url)) },
  { find: '@codexo/exojs-ldtk', replacement: fileURLToPath(new URL('./packages/exojs-ldtk/src/index.ts', import.meta.url)) },
  // The CLI's `exo create` calls the scaffolder's library entry, whose package
  // resolves to built output. The unit lane runs without building the packages,
  // so an in-repo test would resolve nothing at all without this.
  { find: 'create-exo-app', replacement: fileURLToPath(new URL('./packages/create-exo-app/src/scaffold.ts', import.meta.url)) },
] as const;

/**
 * Source roots whose `#*` specifiers address the package they sit in rather than
 * the engine. The benchmark package is deliberately absent: its adapters use
 * `#*` to reach engine modules.
 */
const EXTENSION_SOURCE_ROOTS = [
  fileURLToPath(new URL('./packages/exojs-particles', import.meta.url)),
  fileURLToPath(new URL('./packages/exojs-tilemap', import.meta.url)),
] as const;

/**
 * Resolves the benchmark adapters' `#*` specifiers to the engine source.
 *
 * A blanket alias cannot do this: each extension package carries its own `#*`
 * map pointing at its own `src`, so `#distributions/Curve` imported from inside
 * the particles module would be sent into the engine tree, where no such
 * module exists. Declining for those importers leaves the specifier to Vite's
 * normal `imports` resolution, which `srcConditions` already steers to the
 * package's own sources.
 */
const benchEngineHashImports = (): Plugin => {
  const engineSrc = fileURLToPath(new URL('./src', import.meta.url));

  return {
    name: 'exojs-bench-engine-hash-imports',
    enforce: 'pre',
    async resolveId(source: string, importer: string | undefined, options) {
      if (!source.startsWith('#')) {
        return null;
      }

      if (importer !== undefined && EXTENSION_SOURCE_ROOTS.some(root => resolve(importer).startsWith(root))) {
        return null;
      }

      // Re-enter resolution rather than returning the path: the engine's `#*`
      // specifiers carry no extension, and shader imports need `.frag`/`.wgsl`
      // rather than the `.ts` a hand-built path would have to assume.
      return this.resolve(`${engineSrc}/${source.slice(1)}`, importer, options);
    },
  };
};

// Loads every shader source (`.vert`/`.frag`/`.wgsl`) as its REAL text, exactly
// as the production build does. Tests read what ships: the renderer performance
// harness reflects attribute names out of the actual GLSL, the parity specs
// compare the two languages' declarations against each other, and
// `Shader` rejects an empty source outright.
const realShaderPlugin = createShaderPlugin();

// Vite-level options every project inherits. They are declared once here, on the
// root, and not per project: a project that sets a Vite option of its own gets its
// own Vite server, and the jsdom fleet then re-transforms the same engine sources
// once per project instead of once.
//
// The `define` replaces `__DEV__` in files Vite transforms directly. Under the `#`
// subpath-imports model some engine modules (e.g. `src/core/dev.ts`) resolve
// through `package.json#imports` and can be pre-bundled by esbuild's optimizer,
// which does NOT apply this `define` - so the bare `__DEV__` would survive and
// throw `__DEV__ is not defined` in the browser runtime. The `_setup-dev-global`
// setup file (wired into every browser project below) installs `__DEV__` as a
// real global so the reference resolves regardless of how the module was bundled.
//
// `workletTransformPlugin` and `workerTransformPlugin` are the real (non-stub)
// transforms - the browser-audio-chromium project renders converted worklets
// through a genuine AudioContext and browser-tilemap-chromium runs worker
// sources in a genuine Worker, so both need functioning code, not a stub.
const sharedViteOptions = {
  resolve: { alias: aliasConfig, conditions: srcConditions },
  ssr: { resolve: { conditions: srcConditions } },
  plugins: [createDecoratorPlugin(), realShaderPlugin, workletTransformPlugin, workerTransformPlugin, fileProgressReporterPlugin()],
  define: {
    __DEV__: JSON.stringify(true),
    __VERSION__: JSON.stringify('0.0.0'),
    __REVISION__: JSON.stringify('test'),
    // Visual-review captures of the lightmap reference scenes are opt-in, so a
    // normal or CI run records nothing; see CONTRIBUTING, "Visual evidence".
    __EXOJS_CAPTURE_LIGHTMAP_REFERENCES__: JSON.stringify(process.env['EXOJS_CAPTURE_LIGHTMAP_REFERENCES'] === '1'),
    __EXOJS_LIGHTING_FULL_MOTION__: JSON.stringify(process.env['EXOJS_LIGHTING_FULL_MOTION'] === '1'),
  },
};

// A project that must not inherit the shared Vite options (it tests the transforms
// themselves, or needs none of them) opts out of the whole declaring config, so it
// restates the root test options it relies on.
const standaloneProject = { extends: false as const };
// Standalone projects do not inherit the root worker cap. Vitest requires one
// worker limit per sequence group.
const standaloneTestOptions = { clearMocks: true, sequence: { groupOrder: 1 } };

// Per-project browser headedness:
//  - WebGL2 Chromium: new headless. EXOJS_BROWSER_HEADED=1 only for local headed debug.
//  - WebGL2 Firefox:  headless locally (Windows/macOS need no X server and give a
//    context either way); headed under xvfb in CI via EXOJS_FIREFOX_CI_HEADED=1,
//    because Firefox on Linux disables WebGL entirely in headless mode.
//  - WebGPU Chromium: headless by default (safe for local dev with no display server).
//    CI opts into headed mode via EXOJS_WEBGPU_CI_HEADED=1 and supplies a display
//    via xvfb (see the `webgpu` lane in `scripts/ci/lanes.ts`); the adapter it
//    then gets is Chromium's bundled SwiftShader. Without this gate, `headless: false` would pop a real,
//    visible Chromium window on every local `pnpm test:browser:webgpu` run.
//  - WebGPU Firefox:  headed - Firefox only exposes a WebGPU adapter in a headed session.
//
// The launch options themselves live in `scripts/ci/browser-profiles.ts`, which
// `pnpm qualify` also uses for its capability preflight.
const headed = process.env['EXOJS_BROWSER_HEADED'] === '1';
const webgl2Headless = !headed;
const webgpuCiHeaded = process.env['EXOJS_WEBGPU_CI_HEADED'] === '1';
const firefoxCiHeaded = process.env['EXOJS_FIREFOX_CI_HEADED'] === '1';

// Both Firefox WebGL2 projects run serially. Balance elapsed time including per-file context setup.
const firefoxWebglWorkloads = [
  'test/rendering/browser/webgl2-ktx2-native.test.ts',
  'test/rendering/browser/webgl2-lighting-audit.test.ts',
  'test/rendering/browser/webgl2-guide-workflows.test.ts',
  'test/rendering/browser/webgl2-text-effect-units.test.ts',
  'test/rendering/browser/webgl2-lightmap.test.ts',
  'test/rendering/browser/webgl2-vfx-fields.test.ts',
  'test/rendering/browser/webgl2-ktx2-basis.test.ts',
  'test/rendering/browser/webgl2-lighting-showcases.test.ts',
  'packages/exojs-spatial/test/browser/webgl2-native-deformation.test.ts',
  'packages/exojs-spatial/test/browser/webgl2-native-renderer.test.ts',
  'packages/exojs-spatial/test/browser/webgl2-spatial-lighting.test.ts',
  'packages/exojs-spatial/test/browser/webgl2-spatial-population-motion.test.ts',
  'packages/exojs-spatial/test/browser/webgl2-spatial-texture-lifetime.test.ts',
  'packages/exojs-spatial/test/pbr/browser/webgl2-pbr.test.ts',
  'test/rendering/browser/webgl2-animated-image.test.ts',
  'test/rendering/browser/webgl2-canvas-sizing.test.ts',
  'test/rendering/browser/webgl2-capture-blend.test.ts',
  'test/rendering/browser/webgl2-graphics-stroke.test.ts',
  'test/rendering/browser/webgl2-lightmap-contact.test.ts',
  'test/rendering/browser/webgl2-radiance-medium.test.ts',
  'test/rendering/browser/webgl2-shader-compile.test.ts',
  'test/rendering/browser/webgl2-transport-bounce.test.ts',
  'test/rendering/browser/webgl2-transport-trace.test.ts',
  'test/rendering/browser/webgl2-worker-host.test.ts',
];

// The most expensive WebGPU specs, about half of the suite's running time on a
// software adapter, run on a runner of their own.
const webgpuWorkloads = [
  'test/rendering/browser/webgpu-ktx2-native.test.ts',
  'test/rendering/browser/webgpu-lightmap.test.ts',
  'test/rendering/browser/webgpu-device-lifecycle.test.ts',
  'test/rendering/browser/webgpu-text-effect-units.test.ts',
  'test/rendering/browser/webgpu-transport-bounce.test.ts',
  'test/rendering/browser/webgpu-canvas-presentation.test.ts',
  'test/rendering/browser/webgpu-transport-trace.test.ts',
  'test/rendering/browser/webgpu-graphics-stroke.test.ts',
  'test/rendering/browser/webgpu-spatial-vfx.test.ts',
  'test/rendering/browser/webgpu-radiance-medium.test.ts',
  'test/rendering/browser/webgpu-fluid-pressure.test.ts',
  'test/rendering/browser/webgpu-color-presentation.test.ts',
  'test/rendering/browser/webgpu-fluid-coupling.test.ts',
  'test/rendering/browser/webgpu-animated-image.test.ts',
  'packages/exojs-spatial/test/browser/webgpu-native-renderer.test.ts',
  'packages/exojs-spatial/test/browser/webgpu-spatial-population-motion.test.ts',
];

// WebGPU specs whose ability to run depends on the browser media stack
// (`captureStream`, `HTMLVideoElement` playback, `GPUExternalTexture`). They are
// a project of their own so a media-stack failure cannot make the renderer
// contract look broken, and so they run one file at a time: two concurrent
// `captureStream` pipelines starve each other of decoded frames.
// `test/ci/browser-project-split.test.ts` keeps the glob and the specs that use
// media APIs in step.
const webgpuMediaTests = ['test/rendering/browser/webgpu-*video*.test.ts'];
// These four files account for nearly half the uninstrumented SwiftShader runtime.
const webglWorkloads = [
  'test/rendering/browser/webgl2-lighting-audit.test.ts',
  'test/rendering/browser/webgl2-vfx-fields.test.ts',
  'test/rendering/browser/webgl2-transport-bounce.test.ts',
  'test/rendering/browser/webgl2-ktx2-native.test.ts',
];
const webglLightingVisualTests = ['test/rendering/browser/webgl2-lighting-showcases.test.ts'];
const webgpuLightingVisualTests = ['test/rendering/browser/webgpu-lighting-showcases.test.ts'];
const webgpuRadianceVisualTests = ['test/rendering/browser/webgpu-radiance-rooms-visual.test.ts'];
const webgpuCoreTests = [
  'test/rendering/browser/webgpu-*.test.ts',
  'test/rendering/parity/**/*.test.ts',
  'packages/exojs-spatial/test/**/browser/webgpu-*.test.ts',
];
const webgpuCoreExclude = [...configDefaults.exclude, ...webgpuMediaTests];

const releaseDistTests = [
  'test/release/hybrid-runtime-exports.test.ts',
  'test/release/hybrid-runtime-identity.test.ts',
  'test/release/unified-vfx-package.test.ts',
  'test/release/unified-vfx-asset-types.test.ts',
  'test/release/native-vfx-transition-types.test.ts',
  'test/release/spatial-installed-package.test.ts',
  'test/release/musical-installed-package.test.ts',
  'test/release/spatial-content-installed-package.test.ts',
  'test/release/spatial-lighting-installed-package.test.ts',
  'test/release/spatial-vfx-package.test.ts',
  'test/release/legacy-shims-tarball.test.ts',
];

// Specs that can take a Firefox process down or wedge it on Windows, so they run
// in a browser of their own with a short deadline and cannot cost the whole Core
// run: the device-churn regression (96 create/destroy cycles) crashes the GPU
// process, after which `requestAdapter()` resolves `null` for every later file;
// the OffscreenCanvas surface spec intermittently blocks the page inside native
// WebGPU code, where no test timeout can fire. Chromium keeps both in Core, where
// they pass.
const firefoxIsolatedTests = [
  'test/rendering/browser/webgpu-device-lifecycle.test.ts',
  'test/rendering/browser/webgpu-offscreen-surface.test.ts',
];
const firefoxCoreExclude = [...webgpuCoreExclude, ...firefoxIsolatedTests];

// Options every automated browser project shares. Vitest injects its own UI into
// the page by default outside CI, and tracing costs time and memory that would
// distort a GPU measurement; a qualification run wants neither.
const browserDefaults = { ui: false, trace: 'off' } as const;

/**
 * Worker cap of a WebGPU browser project, read from the environment here rather
 * than from a `--maxWorkers` flag: the CLI value does not reach browser projects
 * in Vitest, a project-level `maxWorkers` does. Every worker is one live browser
 * context with its own GPU device, so this bounds peak GPU and memory use.
 * `undefined` leaves the Vitest default (one worker per core).
 */
const browserWorkers = (variable: string, fallback?: number): { maxWorkers?: number } => {
  const raw = process.env[variable];
  const value = raw === undefined ? fallback : Number.parseInt(raw, 10);

  if (value !== undefined && (!Number.isInteger(value) || value < 1)) {
    throw new Error(`${variable} must be a positive integer.`);
  }

  return value === undefined ? {} : { maxWorkers: value };
};

// Setup run in every browser project to install the `__DEV__` global (see the
// shared Vite options note) before any engine module evaluates.
const browserSetupFiles = ['./test/rendering/browser/_setup-dev-global.ts'];

const renderingBrowserSetupFiles = browserSetupFiles;

// The parity runner executes in the browser and cannot write files, so it hands
// its evidence rows to these node-side commands.
const parityCommands = { writeParityEvidence, resetParityEvidence, writeLightingVisualEvidence, writeLightingGpuProbeEvidence };

// The WebGPU allocation cell runs in the page; V8's allocation sampler is
// reachable only over CDP, which lives on the node side. See the command module.
const allocationCommands = { startHeapSampling, stopHeapSampling, emitAllocationRecord };

/**
 * Worker cap for the jsdom lane.
 *
 * Vitest otherwise sizes its fork pool at one worker per core, which saturates a
 * developer machine for the several minutes the unit lane runs - and the pre-push
 * hook runs it on every push. Half the cores keeps the machine usable and costs
 * little wall time, since the lane is not purely CPU-bound. CI keeps the default:
 * its runners have few cores and nothing else to serve. `EXOJS_TEST_MAX_WORKERS`
 * overrides both (a plain count or a `"50%"`-style share).
 */
const maxWorkers = process.env['EXOJS_TEST_MAX_WORKERS'] ?? (process.env['CI'] ? undefined : '50%');

// Runner options deliberately left at their defaults, because each was measured and
// found unsound here rather than merely unhelpful:
//  - `fsModuleCache` keys a module by its own content, but the worklet and worker
//    plugins bundle their inputs out of Vite's sight, so an edit to a bundled helper
//    would be served stale; a warm run also fails to resolve `?worklet` imports.
//  - `pool: 'vmThreads'` runs specs in a separate realm without the Node web-stream
//    globals (`ReadableStream`, `CompressionStream`) that the container, zlib and codec
//    specs use, and worker threads reject the `--expose-gc` flag the retention specs need.
//  - `isolate: false` would let jsdom state leak between spec files.
export default defineConfig({
  ...sharedViteOptions,
  test: {
    ...(maxWorkers === undefined ? {} : { maxWorkers }),
    // A root-only option in Vitest (it cannot be set per project). The default
    // 300 ms flags nearly every browser test: one GPU device, pipeline, render and
    // readback per test costs a few hundred milliseconds on a healthy run, Firefox
    // more. It only changes what the reporter marks slow, never a timeout or a verdict.
    slowTestThreshold: 1_000,
    // Call history and implementations reset before every test, so a spec cannot
    // inherit a spy's state from an earlier test or a `beforeAll`.
    clearMocks: true,
    coverage: {
      provider: 'istanbul',
      reporter: ['lcov', 'clover', 'text-summary'],
      // Core plus every extension package with a vitest project in
      // `test:coverage` - all packages have suites, so they all count.
      include: [
        'src/**/*.ts',
        'packages/exojs-particles/src/**/*.ts',
        'packages/exojs-tilemap/src/**/*.ts',
        'packages/exojs-tilemap-physics/src/**/*.ts',
        'packages/exojs-lighting/src/**/*.ts',
        'packages/exojs-pathfinding/src/**/*.ts',
        'packages/exojs-vfx/src/**/*.ts',
        'packages/exojs-spatial/src/**/*.ts',
        'packages/exojs-tiled/src/**/*.ts',
        'packages/exojs-physics/src/**/*.ts',
        'packages/exojs-audio-fx/src/**/*.ts',
        'packages/exojs-aseprite/src/**/*.ts',
        'packages/exojs-skeleton/src/**/*.ts',
        'packages/exojs-ldtk/src/**/*.ts',
        'packages/exojs-react/src/**/*.tsx',
        'packages/exojs-react/src/**/*.ts',
      ],
      exclude: ['src/**/*.d.ts', 'packages/*/src/**/*.d.ts'],
      // The local coverage command and the hosted merge enforce the same floor.
      // Codecov project and patch statuses are informational.
      //
      // A ratchet floor, not a target: set a few points below the measured
      // baseline (statements 86.61%, branches 81.95%, functions 90.31%, lines
      // 86.73% as of 2026-07-04 after the fleet-4 pass over the extension
      // packages - physics/audio-fx/tilemap/particles/tiled/ldtk/aseprite/
      // react; remaining gaps are almost entirely GPU renderer files covered
      // by the browser lanes) so normal test-suite churn doesn't flake the
      // gate, while still catching a real regression. Raise the floor as
      // coverage grows - never lower it without an explicit reason recorded
      // here.
      thresholds: {
        statements: 84,
        branches: 79,
        functions: 88,
        lines: 84,
      },
    },
    projects: [
      // ── jsdom unit/integration projects (Core + extensions) ──────────────
      // Every project loads shader sources as their real text - the same loader
      // the production build uses. An earlier stub blanked `.vert`/`.frag` to
      // `""`, which ran the biggest test project (`test:core`) against blank
      // shaders and made GLSL regressions invisible outside the 3 browser lanes
      // and `rendering-perf`; it also forced per-path `vi.mock` workarounds
      // wherever `Shader`'s non-empty-string validation ran at module
      // scope. jsdom has no WebGL2 context to actually compile against (that is
      // what the browser lanes are for), so
      // `test/rendering/shader-source-structure.test.ts` adds a GPU-free
      // structural check instead.
      createJsdomTestProject({
        name: 'exojs',
        include: ['test/**/*.test.ts', 'test/**/*.test.tsx'],
        // The parity matrix runs in `browser-webgpu`: its runner imports the
        // browser context module, which throws on import under jsdom. The
        // WebGPU allocation cell is the same story one project further down
        // (`browser-webgpu-alloc`) - it needs a real adapter and a CDP session.
        exclude: [
          'test/rendering/browser/**/*.test.ts',
          'test/rendering/parity/**/*.test.ts',
          'test/perf/rendering/**/*.test.ts',
          'test/perf/webgpu/**/*.test.ts',
          // The asset browser suite needs a real IndexedDB and runs in the
          // browser-assets-chromium project; jsdom implements none of it.
          'test/assets/browser/**/*.test.ts',
          // `InlineWorker` needs a real Worker and a real object URL, neither
          // of which jsdom has; browser-core-chromium runs this suite.
          'test/core/browser/**/*.test.ts',
          // Source progress needs actual k-rate rendering, not the jsdom audio mock.
          'test/audio/browser/**/*.test.ts',
          ...releaseDistTests,
        ],
      }),
      // Packs and installs the built Core, so it runs in the CI build job right
      // after `pnpm build`, where `EXOJS_REQUIRE_PRODUCTION_BUILD=1` turns a
      // missing dist into a failure. Inside the parallel suite these files
      // could only skip, and a skip verifies nothing.
      {
        test: {
          ...createJsdomTestProject({ name: 'release-dist', include: releaseDistTests }).test,
          // Concurrent npm extractions on Windows can spend the entire install deadline contending for disk.
          ...(process.platform === 'win32' ? { maxWorkers: 2 } : {}),
        },
      },
      createJsdomTestProject({
        name: 'exojs-assets',
        include: ['packages/exojs-assets/test/**/*.test.ts'],
      }),
      createJsdomTestProject({
        name: 'exojs-particles',
        include: ['packages/exojs-particles/test/**/*.test.ts'],
      }),
      createJsdomTestProject({
        name: 'exojs-tilemap',
        include: ['packages/exojs-tilemap/test/**/*.test.ts'],
        // The test/browser/** suite needs a real Worker + URL.createObjectURL and
        // runs in the browser-tilemap-chromium project; exclude it from jsdom.
        exclude: ['packages/exojs-tilemap/test/browser/**'],
      }),
      createJsdomTestProject({
        name: 'exojs-tiled',
        include: ['packages/exojs-tiled/test/**/*.test.ts'],
      }),
      createJsdomTestProject({
        name: 'exojs-aseprite',
        include: ['packages/exojs-aseprite/test/**/*.test.ts'],
      }),
      createJsdomTestProject({
        name: 'exojs-skeleton',
        include: ['packages/exojs-skeleton/test/**/*.test.ts'],
        // Allocation is measured without coverage in the rendering-alloc project.
        exclude: ['packages/exojs-skeleton/test/allocation.test.ts'],
      }),
      createJsdomTestProject({
        name: 'exojs-ldtk',
        include: ['packages/exojs-ldtk/test/**/*.test.ts'],
      }),
      createJsdomTestProject({
        name: 'exojs-physics',
        include: ['packages/exojs-physics/test/**/*.test.ts'],
        // The sleeping gate is its own project - see `physics-perf`.
        exclude: ['packages/exojs-physics/test/sleeping-perf.test.ts'],
      }),

      // -- physics-perf - the sleeping-vs-awake step-time gate ---------------
      // Separate project for exactly one reason: this is the only physics
      // assertion that reads wall-clock time, and wall-clock is load-dependent.
      // Run inside the parallel suite, the light sleeping arm loses more to
      // scheduling gaps than the heavy awake arm and the ratio collapses (3.4x
      // measured alone, 1.8x under the suite) - a failing push with nothing
      // regressed. Kept out of `test` and run by `test:physics-perf` after it,
      // so the measurement has the machine to itself.
      createJsdomTestProject({
        name: 'physics-perf',
        include: ['packages/exojs-physics/test/sleeping-perf.test.ts'],
      }),
      createJsdomTestProject({
        name: 'exojs-tilemap-physics',
        include: ['packages/exojs-tilemap-physics/test/**/*.test.ts'],
      }),
      createJsdomTestProject({
        name: 'exojs-lighting',
        include: ['packages/exojs-lighting/test/**/*.test.ts'],
      }),
      createJsdomTestProject({
        name: 'exojs-pathfinding',
        include: ['packages/exojs-pathfinding/test/**/*.test.ts'],
        exclude: ['packages/exojs-pathfinding/test/allocation.test.ts'],
      }),
      createJsdomTestProject({
        name: 'exojs-spatial',
        include: ['packages/exojs-spatial/test/**/*.test.ts'],
        exclude: ['packages/exojs-spatial/test/**/browser/**'],
      }),
      createJsdomTestProject({
        name: 'exojs-vfx',
        include: ['packages/exojs-vfx/test/**/*.test.ts'],
      }),
      createJsdomTestProject({
        name: 'exojs-audio-fx',
        include: ['packages/exojs-audio-fx/test/**/*.test.ts'],
        // The test/browser/** suite needs a real OfflineAudioContext + AudioWorklet
        // and runs in the browser-audio-chromium project; exclude it from jsdom.
        exclude: ['packages/exojs-audio-fx/test/browser/**'],
      }),

      // ── exojs-react - jsdom + React Testing Library (OXC JSX) ────────────
      // The shared jsdom factory is reused unchanged; the only addition is the
      // OXC automatic JSX runtime so `.tsx` test files need no React import.
      // It is set at the project level so the other jsdom projects keep OXC's
      // defaults byte-for-byte; the project therefore runs its own Vite server.
      {
        ...createJsdomTestProject({
          name: 'exojs-react',
          include: ['packages/exojs-react/test/**/*.{test.ts,test.tsx}'],
          setupFiles: ['./packages/exojs-react/test/setup.ts'],
        }),
        oxc: { jsx: { runtime: 'automatic', importSource: 'react' } },
      },

      // ── exojs-bench - cross-library benchmark harness unit tests ─────────
      // The benchmark package's pure unit tests (timing, mutation-determinism,
      // structural probes, archetype matrix). Its `#*` engine-source imports are
      // aliased to `<repo>/src` here - the package deliberately defines no
      // `imports` map (Node forbids a `../`-escaping target), mirroring the Vite
      // alias the driver installs at runtime (see rendering/driver.ts). The
      // browser-driving smoke test self-skips without a real GPU. Deliberately
      // NOT added to the default `test`/`test:coverage` gate: per the bench
      // methodology (CI tiering), competitor arms must never red a contributor
      // PR - run it on demand via `pnpm --filter @codexo/exojs-bench test`.
      {
        ...createJsdomTestProject({
          name: 'exojs-bench',
          include: ['packages/exojs-bench/test/**/*.test.ts'],
          // Launches Chromium; runs in the bench lane, which provisions it.
          exclude: [...configDefaults.exclude, 'packages/exojs-bench/test/**/*.browser.test.ts'],
        }),
        plugins: [benchEngineHashImports()],
      },
      {
        ...createJsdomTestProject({
          name: 'bench-browser',
          include: ['packages/exojs-bench/test/**/*.browser.test.ts'],
        }),
        plugins: [benchEngineHashImports()],
      },

      // ── exojs-build: the published build-tooling package ───────────────
      // Plain Node, no jsdom and none of the shader/worklet/worker plugins: the
      // subject under test IS those plugins, so installing them here would test
      // the transform through itself. The external-consumer spec packs the
      // package and drives real Vite and Rollup builds against the tarball,
      // which is why the timeout is minutes rather than seconds. The browser
      // fixtures under `test/browser` need a real Worker/AudioWorklet and run in
      // `browser-build-chromium` instead.
      {
        ...standaloneProject,
        test: {
          ...standaloneTestOptions,
          name: 'exojs-build',
          environment: 'node',
          globals: true,
          include: ['packages/exojs-build/test/**/*.test.ts'],
          exclude: ['packages/exojs-build/test/browser/**'],
          testTimeout: 300_000,
          hookTimeout: 300_000,
        },
      },

      // ── eslint-plugin-exojs: the published lint rules ─────────────────
      // Plain Node, no jsdom and no engine aliases: every spec runs a rule
      // through ESLint's own `RuleTester` against fixture source strings, so
      // the only thing under test is the rule's view of a parsed file.
      {
        ...standaloneProject,
        test: {
          ...standaloneTestOptions,
          name: 'exojs-eslint-plugin',
          environment: 'node',
          globals: true,
          include: ['packages/eslint-plugin-exojs/test/**/*.test.ts'],
        },
      },

      // ── exojs-cli: the published command line package ──────────────────
      // Plain Node, because the subject under test is a Node CLI: an HTTP
      // server, a scaffolder and a file packer, none of which want a jsdom
      // window. The engine aliases and the real-shader loader are wired in for
      // one spec - the `assets pack` round trip reads a packed container back
      // through Core's own `Loader.loadContainer`, which is what proves the
      // writer in `@codexo/exojs-build` and the reader in Core cannot drift.
      {
        test: {
          name: 'exojs-cli',
          environment: 'node',
          globals: true,
          include: ['packages/exojs-cli/test/**/*.test.ts'],
          testTimeout: 30_000,
        },
      },

      // ── rendering-perf - Node renderer benchmark harness (real shaders) ──
      // Runs the real WebGL2 renderers against a recording fake GL context for
      // deterministic, GPU-free structural metrics. Uses the real-shader loader
      // instead of the stub so GLSL reflection resolves. Structural regression
      // tests run in normal CI; the opt-in sweep self-skips unless EXOJS_PERF_PROFILE.
      createJsdomTestProject({
        name: 'rendering-perf',
        include: ['test/perf/rendering/**/*.test.ts'],
        // The allocation gate is its own project - see `rendering-alloc`.
        exclude: ['test/perf/rendering/allocation.test.ts'],
      }),

      // ── rendering-alloc - the steady-state allocation gate ───────────────
      // Allocation measurements must never run under coverage instrumentation.
      // Istanbul rewrites every statement, which defeats V8's escape analysis,
      // and the numbers stop describing the code we ship - `mesh/1000` reads
      // 71 KB/frame instrumented against 0.65 KB/frame plain, a 100x gap on one
      // machine with one Node build. Kept out of `test:coverage` and run by
      // `test:alloc` instead; the suites reject instrumented source, so this
      // split cannot be undone silently.
      {
        test: {
          ...createJsdomTestProject({
            name: 'rendering-alloc',
            include: [
              'test/perf/rendering/allocation.test.ts',
              'packages/exojs-skeleton/test/allocation.test.ts',
              'packages/exojs-pathfinding/test/allocation.test.ts',
            ],
          }).test,
          // Background compilation can outlast the warm-up on a busy runner and leave the measured loop boxing numbers.
          execArgv: ['--expose-gc', '--no-concurrent-recompilation'],
          // The allocation samplers must not compete with one another.
          fileParallelism: false,
        },
      },

      // ── browser-webgl-chromium - WebGL2 via Chromium headless ────────────
      ...[
        {
          name: 'browser-webgl-chromium',
          include: ['test/rendering/browser/webgl2-*.test.ts', 'packages/exojs-spatial/test/**/browser/webgl2-*.test.ts'],
          exclude: [...configDefaults.exclude, ...webglLightingVisualTests, ...webglWorkloads],
        },
        { name: 'browser-webgl-workloads', include: webglWorkloads },
      ].map(project => ({
        plugins: [assetLibrary()],
        test: {
          ...project,
          globals: true,
          setupFiles: renderingBrowserSetupFiles,
          // `--use-angle=swiftshader` renders on the CPU, so several Chromium
          // instances racing for the same cores contend rather than gain
          // anything: 78 files at default (parallel) concurrency measured no
          // faster than sequential on an otherwise-loaded machine (~72s vs
          // ~80s), and under that same load one file's timing-sensitive test
          // missed its 15s timeout at 4x its isolated run time - reproduced
          // twice, and the file passed clean every time run alone or as part
          // of the sequential suite. `fileParallelism: false` trades the
          // (near-zero) parallel speedup for not flaking under load.
          fileParallelism: false,
          browser: {
            ...browserDefaults,
            enabled: true,
            commands: { prepareGuideMedia, startGuideMotion, stopGuideMotion, writeLightingVisualEvidence, writeLightingGpuProbeEvidence },
            headless: webgl2Headless,
            provider: playwright({
              launchOptions: { channel: 'chromium', args: [...CHROMIUM_WEBGL2_ARGS] },
            }),
            instances: [{ browser: 'chromium' as const }],
          },
        },
      })),

      // Recording every native frame has a separate required deadline. Runtime,
      // shader and timer contracts remain in the Chromium Core project.
      {
        test: {
          name: 'browser-webgl-lighting-visual',
          globals: true,
          setupFiles: renderingBrowserSetupFiles,
          include: webglLightingVisualTests,
          fileParallelism: false,
          browser: {
            ...browserDefaults,
            enabled: true,
            commands: { writeLightingVisualEvidence },
            headless: webgl2Headless,
            provider: playwright({
              launchOptions: { channel: 'chromium', args: [...CHROMIUM_WEBGL2_ARGS] },
            }),
            instances: [{ browser: 'chromium' }],
          },
        },
      },

      // ── browser-webgl-firefox - WebGL2 via Firefox headless ──────────────
      // On Linux this lane failed every file on `getContext('webgl2') === null`
      // - "This browser or hardware does not support WebGL" - while
      // `continue-on-error` kept the check green. The cause is not configuration
      // but Firefox itself: it disables WebGL in headless mode, and no
      // preference overrides that (playwright#1032, vitest#21783 - still current). A
      // window is the only configuration with a context, so CI runs this headed
      // against xvfb's virtual display, the same recipe the Chromium WebGPU lane
      // uses. Locally it stays headless: Windows and macOS need no X server and
      // hand out a context either way, which is exactly why the CI gap went
      // unnoticed for so long.
      //
      // The prefs are belt-and-braces for the runner: `webgl.force-enabled`
      // overrides the driver blocklist that rejects unknown CI hardware, and
      // `gfx.webrender.software` selects the software backend - the counterpart
      // to Chromium's `--use-angle=swiftshader`. (`webgl.out-of-process: false`
      // was tried and rejected: it kills the browser connection mid-run.)
      //
      // `webgl.disable-angle` only matters on Windows, the one platform where
      // Firefox translates WebGL to Direct3D through ANGLE; Linux and macOS
      // run native OpenGL either way. Through ANGLE, every new context spends
      // ~5s compiling the lighting shaders, which pushes the tests that build
      // several contexts past their timeout, and its WARP rasterizer has no
      // MSAA for the antialiasing cases to observe. Native OpenGL is also what
      // the Linux runner uses, so a local run compares like with like.
      ...[
        {
          name: 'browser-webgl-firefox',
          include: ['test/rendering/browser/webgl2-*.test.ts', 'packages/exojs-spatial/test/**/browser/webgl2-*.test.ts'],
          exclude: [...configDefaults.exclude, ...firefoxWebglWorkloads],
        },
        { name: 'browser-webgl-firefox-workloads', include: firefoxWebglWorkloads },
      ].map(project => ({
        plugins: [assetLibrary()],
        test: {
          ...project,
          globals: true,
          setupFiles: renderingBrowserSetupFiles,
          // Firefox serves WebGL for every file from one GPU process, so
          // parallel files queue behind each other's GPU work there: a worker's
          // first synchronous WebGL query stalled for ~10s behind its
          // neighbours. The whole lane took twice as long in parallel as it
          // does sequentially (~330s vs ~160s) and ran 32 tests past their
          // 15s timeout; sequentially none.
          fileParallelism: false,
          browser: {
            ...browserDefaults,
            enabled: true,
            headless: !firefoxCiHeaded,
            commands: { prepareGuideMedia, writeLightingVisualEvidence, writeLightingGpuProbeEvidence },
            provider: playwright({
              launchOptions: {
                firefoxUserPrefs: { ...FIREFOX_WEBGL2_PREFS },
              },
            }),
            instances: [{ browser: 'firefox' as const }],
          },
        },
      })),

      // ── browser-webgpu - WebGPU Core via Chromium ────────────────────────
      // The renderer contract on a real WebGPU adapter: adapter and device
      // setup, textures and render targets, sprite/mesh/text/shader/filter
      // renderers, blending, colour, readback, device lifecycle and the parity
      // matrix. CI runs it headed under Xvfb on Chromium's bundled SwiftShader
      // software adapter (so WGSL compilation, pipelines, bind groups and pixel
      // results are real; NVIDIA/AMD/Intel behaviour and throughput are not
      // covered). Locally it uses whatever GPU the machine has. The launch
      // recipe is in `scripts/ci/browser-profiles.ts`; the media specs are the
      // `browser-webgpu-media` project below.
      ...[
        {
          name: 'browser-webgpu',
          include: webgpuCoreTests,
          exclude: [...webgpuCoreExclude, ...webgpuLightingVisualTests, ...webgpuRadianceVisualTests, ...webgpuWorkloads],
        },
        { name: 'browser-webgpu-workloads', include: webgpuWorkloads },
      ].map(project => ({
        test: {
          ...project,
          globals: true,
          setupFiles: renderingBrowserSetupFiles,
          ...browserWorkers('EXOJS_CHROMIUM_WEBGPU_WORKERS', 4),
          browser: {
            ...browserDefaults,
            enabled: true,
            commands: parityCommands,
            headless: !webgpuCiHeaded,
            provider: playwright({
              launchOptions: { channel: 'chromium', args: [...CHROMIUM_WEBGPU_ARGS] },
            }),
            instances: [{ browser: 'chromium' as const }],
          },
        },
      })),

      // Full native recordings have their own required row. Runtime contracts,
      // shader compilation and GPU timestamp transport stay in Core.
      {
        test: {
          name: 'browser-webgpu-lighting-visual',
          globals: true,
          setupFiles: renderingBrowserSetupFiles,
          include: webgpuLightingVisualTests,
          fileParallelism: false,
          browser: {
            ...browserDefaults,
            enabled: true,
            commands: parityCommands,
            headless: !webgpuCiHeaded,
            provider: playwright({
              launchOptions: { channel: 'chromium', args: [...CHROMIUM_WEBGPU_ARGS] },
            }),
            instances: [{ browser: 'chromium' }],
          },
        },
      },

      // The software-adapter Radiance check has its own supervisor and browser lifetime.
      {
        test: {
          name: 'browser-webgpu-radiance-visual',
          globals: true,
          setupFiles: renderingBrowserSetupFiles,
          include: webgpuRadianceVisualTests,
          fileParallelism: false,
          browser: {
            ...browserDefaults,
            enabled: true,
            commands: parityCommands,
            headless: !webgpuCiHeaded,
            provider: playwright({
              launchOptions: { channel: 'chromium', args: [...CHROMIUM_WEBGPU_ARGS] },
            }),
            instances: [{ browser: 'chromium' }],
          },
        },
      },

      // ── browser-webgpu-media - WebGPU video through Chromium's media stack ─
      // The `Video` drawable end to end: a `captureStream` fixture decoded by a
      // real `<video>`, sampled through `GPUExternalTexture` and through the
      // `copyExternalImageToTexture` fallback. Serial by construction (see
      // `webgpuMediaTests`).
      {
        test: {
          name: 'browser-webgpu-media',
          globals: true,
          setupFiles: renderingBrowserSetupFiles,
          include: webgpuMediaTests,
          fileParallelism: false,
          browser: {
            ...browserDefaults,
            enabled: true,
            headless: !webgpuCiHeaded,
            provider: playwright({
              launchOptions: { channel: 'chromium', args: [...CHROMIUM_WEBGPU_ARGS] },
            }),
            instances: [{ browser: 'chromium' }],
          },
        },
      },

      // ── browser-webgpu-alloc - the WebGPU allocation audit harness ───────
      // Never part of `pnpm test`: it is driven one scene per invocation by
      // `test/perf/webgpu/run-webgpu-allocation.ts`, because a steady-state
      // allocation number is only a source of truth when nothing else rendered
      // in the same process first (the lesson `scrolling-world/10000` records in
      // `allocationScenes.ts`). The scene and the window shape arrive as
      // build-time defines rather than as test names so the run stays a single
      // test with a single browser.
      //
      // Same launch recipe as `browser-webgpu` on purpose - a measurement lane
      // that configured the adapter differently from the lane that proves
      // correctness would be measuring a renderer nobody ships.
      {
        define: {
          __EXOJS_ALLOC_ID__: JSON.stringify(process.env['EXOJS_ALLOC_ID'] ?? ''),
          __EXOJS_ALLOC_MODE__: JSON.stringify(process.env['EXOJS_ALLOC_MODE'] ?? 'alloc'),
          __EXOJS_ALLOC_FRAMES__: JSON.stringify(Number(process.env['EXOJS_ALLOC_FRAMES'] ?? 200)),
          __EXOJS_ALLOC_WARMUP__: JSON.stringify(Number(process.env['EXOJS_ALLOC_WARMUP'] ?? 0)),
          __EXOJS_ALLOC_TOP__: JSON.stringify(Number(process.env['EXOJS_ALLOC_TOP'] ?? 0)),
          __EXOJS_ALLOC_REPEATS__: JSON.stringify(Number(process.env['EXOJS_ALLOC_REPEATS'] ?? 1)),
        },
        test: {
          name: 'browser-webgpu-alloc',
          globals: true,
          setupFiles: renderingBrowserSetupFiles,
          include: ['test/perf/webgpu/webgpu-allocation-cell.test.ts'],
          testTimeout: 600_000,
          hookTimeout: 600_000,
          browser: {
            ...browserDefaults,
            enabled: true,
            commands: allocationCommands,
            headless: !webgpuCiHeaded,
            provider: playwright({
              launchOptions: { channel: 'chromium', args: [...CHROMIUM_WEBGPU_ARGS] },
            }),
            instances: [{ browser: 'chromium' }],
          },
        },
      },

      // ── browser-webgpu-firefox - WebGPU Core via Firefox, headed ─────────
      // `headless: false` is load-bearing: Firefox exposes `navigator.gpu`
      // either way, but `requestAdapter()` resolves to `null` headless whatever
      // the prefs say (`dom.webgpu.enabled`, `gfx.webgpu.force-enabled`, ...).
      // A window is the only configuration with an adapter, so this needs a real
      // display: Windows and macOS have one, Linux CI supplies Xvfb. Firefox on
      // Linux may still expose no adapter at all; `pnpm qualify` probes that
      // first and reports UNSUPPORTED HOST instead of running the suite. Not a
      // blocking contract - the second-engine gate is `browser-webgl-firefox`.
      //
      // Files run in parallel on purpose. Serial files were measured against the
      // same 12 specs and were worse: one long-lived page accumulates GPUDevices
      // until Firefox answers `Not enough memory left` (440 s and 20 failures
      // against 112 s and none). The complete project still does not finish in
      // 12 minutes on a Windows host with a physical GPU, in either mode.
      {
        test: {
          name: 'browser-webgpu-firefox',
          globals: true,
          setupFiles: renderingBrowserSetupFiles,
          include: webgpuCoreTests,
          exclude: firefoxCoreExclude,
          ...browserWorkers('EXOJS_FIREFOX_WEBGPU_WORKERS', 4),
          browser: {
            ...browserDefaults,
            enabled: true,
            commands: parityCommands,
            headless: false,
            provider: playwright(),
            instances: [{ browser: 'firefox' }],
          },
        },
      },

      // ── browser-webgpu-firefox-stock - the Core specs on an unmodified Firefox ─
      // Local and opt-in: it is in no CI lane, because Firefox ships WebGPU only on
      // Windows and Apple Silicon and the Linux runner has none. The same specs run
      // through WebDriver (geckodriver) against a stock Firefox release instead of
      // Playwright's patched build. The Playwright build is the less trustworthy
      // instrument for these specs: its Core run fails intermittently with
      // "Not enough memory left" and can lose the GPU process, while a stock release
      // completes the same set. Point `EXOJS_FIREFOX_BINARY` and
      // `EXOJS_GECKODRIVER_BINARY` at a Firefox and a geckodriver, or leave them
      // unset to use the ones on PATH. Like the Playwright project it is headed,
      // because Firefox resolves `requestAdapter()` to `null` headless.
      {
        test: {
          name: 'browser-webgpu-firefox-stock',
          globals: true,
          setupFiles: renderingBrowserSetupFiles,
          include: webgpuCoreTests,
          exclude: firefoxCoreExclude,
          ...browserWorkers('EXOJS_FIREFOX_WEBGPU_WORKERS', 4),
          browser: {
            ...browserDefaults,
            enabled: true,
            commands: parityCommands,
            headless: false,
            provider: webdriverio({
              capabilities: {
                'moz:firefoxOptions': { ...(process.env['EXOJS_FIREFOX_BINARY'] ? { binary: process.env['EXOJS_FIREFOX_BINARY'] } : {}) },
                'wdio:geckodriverOptions': {
                  ...(process.env['EXOJS_GECKODRIVER_BINARY'] ? { binary: process.env['EXOJS_GECKODRIVER_BINARY'] } : {}),
                },
              },
            }),
            instances: [{ browser: 'firefox' }],
          },
        },
      },

      // ── browser-webgpu-firefox-isolated - the specs that can wedge Firefox ─
      {
        test: {
          name: 'browser-webgpu-firefox-isolated',
          globals: true,
          setupFiles: renderingBrowserSetupFiles,
          include: firefoxIsolatedTests,
          fileParallelism: false,
          browser: {
            ...browserDefaults,
            enabled: true,
            headless: false,
            provider: playwright(),
            instances: [{ browser: 'firefox' }],
          },
        },
      },

      // ── browser-webgpu-firefox-media - the video specs on Firefox ────────
      {
        test: {
          name: 'browser-webgpu-firefox-media',
          globals: true,
          setupFiles: renderingBrowserSetupFiles,
          include: webgpuMediaTests,
          fileParallelism: false,
          browser: {
            ...browserDefaults,
            enabled: true,
            headless: false,
            provider: playwright(),
            instances: [{ browser: 'firefox' }],
          },
        },
      },

      // ── browser-parity-safari - matrix rows from Safari itself ───────────
      // macOS only, optional diagnostic. Playwright has no WebKit build with
      // WebGPU, so real Safari via safaridriver is the sole producer of
      // `webkit` evidence rows; there is no Playwright WebKit lane to collide
      // with it. Safari is not a guaranteed release browser, so this project
      // never blocks `release:cut` or the guaranteed-browser matrix.
      //
      // Prerequisites on the Mac, once: `safaridriver --enable`, plus
      // Develop ▸ Allow Remote Automation in Safari's menu.
      //
      {
        test: {
          name: 'browser-parity-safari',
          globals: true,
          setupFiles: browserSetupFiles,
          include: ['test/rendering/parity/**/*.test.ts'],
          browser: {
            ...browserDefaults,
            enabled: true,
            commands: parityCommands,
            headless: false,
            provider: webdriverio(),
            instances: [{ browser: 'safari' }],
          },
        },
      },

      // ── browser-webgpu-firefox-dark - same as above, dark colour scheme ──
      {
        test: {
          name: 'browser-webgpu-firefox-dark',
          globals: true,
          setupFiles: renderingBrowserSetupFiles,
          include: ['test/rendering/browser/webgpu-*.test.ts'],
          exclude: webgpuCoreExclude,
          browser: {
            ...browserDefaults,
            enabled: true,
            headless: false,
            provider: playwright({ contextOptions: { colorScheme: 'dark' } }),
            instances: [{ browser: 'firefox' }],
          },
        },
      },

      // ── browser-audio-chromium - real OfflineAudioContext + AudioWorklet ──
      // Native source progress and audio-fx DSP need real Web Audio rendering;
      // jsdom audio mocks cannot establish either contract. Selected in CI for
      // core audio, audio-fx, their tests, or shared configuration changes.
      {
        test: {
          name: 'browser-audio-chromium',
          // Competing real-time contexts can starve MediaStream loopback even with contiguous worklet packets.
          fileParallelism: false,
          globals: true,
          setupFiles: browserSetupFiles,
          include: ['packages/exojs-audio-fx/test/browser/**/*.test.ts', 'test/audio/browser/**/*.test.ts'],
          browser: {
            ...browserDefaults,
            enabled: true,
            headless: true,
            provider: playwright({ launchOptions: { channel: 'chromium' } }),
            instances: [{ browser: 'chromium' }],
          },
        },
      },

      // ── browser-tilemap-chromium - real Worker for WorkerSampledChunkSource ──
      // Runs the worker-backed procedural chunk provider through a real Worker in
      // headless Chromium (jsdom implements neither Worker nor
      // URL.createObjectURL). Path-gated in CI so it only runs when exojs-tilemap
      // changes.
      {
        test: {
          name: 'browser-tilemap-chromium',
          globals: true,
          setupFiles: browserSetupFiles,
          include: ['packages/exojs-tilemap/test/browser/**/*.test.ts'],
          browser: {
            ...browserDefaults,
            enabled: true,
            headless: true,
            provider: playwright({ launchOptions: { channel: 'chromium' } }),
            instances: [{ browser: 'chromium' }],
          },
        },
      },

      // ── browser-assets-chromium - a real IndexedDB, not a hand-written fake ──
      // Structured clone, transaction commit ordering and key ranges are the
      // three things the asset cache leans on and a fake can only imitate: a
      // stand-in confirms that the store calls the API the way this repository
      // decided it would, never that a browser agrees. jsdom ships no
      // IndexedDB at all, so this is the only lane where the persistent store
      // is exercised as such.
      {
        test: {
          name: 'browser-assets-chromium',
          globals: true,
          include: ['test/assets/browser/**/*.test.ts'],
          // The offline round trip drives a real `Loader`, which reaches engine
          // modules that read the bare build-flag globals - see the setup file.
          setupFiles: browserSetupFiles,
          browser: {
            ...browserDefaults,
            enabled: true,
            headless: true,
            provider: playwright({ launchOptions: { channel: 'chromium' } }),
            instances: [{ browser: 'chromium' }],
          },
        },
      },

      // ── browser-animated-images-webkit - the animated image specs on WebKit ──
      // The decoding spec also runs in browser-assets-chromium (the required
      // lane). WebKit ships an ImageDecoder that composes disposal and blend
      // incorrectly, so these specs are the ones that exercise the software
      // compositor as the selected decoder. Not part of the CI lanes.
      {
        test: {
          name: 'browser-animated-images-webkit',
          globals: true,
          include: ['test/assets/browser/animated-image-decoding.test.ts', 'test/rendering/browser/webgl2-animated-image.test.ts'],
          setupFiles: browserSetupFiles,
          browser: {
            ...browserDefaults,
            enabled: true,
            headless: true,
            provider: playwright(),
            instances: [{ browser: 'webkit' }],
          },
        },
      },

      // Real Safari through safaridriver (macOS, optional diagnostic): the engine
      // whose ImageDecoder composition the other two projects can only approximate.
      {
        test: {
          name: 'browser-animated-images-safari',
          globals: true,
          include: ['test/assets/browser/animated-image-decoding.test.ts', 'test/rendering/browser/webgl2-animated-image.test.ts'],
          setupFiles: browserSetupFiles,
          browser: {
            ...browserDefaults,
            enabled: true,
            headless: false,
            provider: webdriverio(),
            instances: [{ browser: 'safari' }],
          },
        },
      },

      // ── browser-core-chromium - core surfaces jsdom cannot host ──────────
      // `InlineWorker` owns a Blob URL and a real `Worker`, and jsdom provides
      // neither. The node lane stubs both to pin the lifetime and error
      // contract; only a browser can show that a `?worker` source string
      // actually runs, imports and all.
      {
        test: {
          name: 'browser-core-chromium',
          globals: true,
          setupFiles: browserSetupFiles,
          include: ['test/core/browser/**/*.test.ts'],
          browser: {
            ...browserDefaults,
            enabled: true,
            headless: true,
            provider: playwright({ launchOptions: { channel: 'chromium' } }),
            instances: [{ browser: 'chromium' }],
          },
        },
      },

      // ── browser-build-chromium: the inlined strings, actually executed ──
      // The `?worklet`/`?worker` transforms only pay off if the string they
      // emit runs where it is meant to. jsdom implements neither
      // `audioWorklet.addModule` nor `Worker`/`URL.createObjectURL`, so the
      // node lane can prove the bundle's shape but not that a real engine
      // accepts it. These specs take the emitted source through the production
      // path - Blob, object URL, real AudioWorklet and real Worker - which is
      // also the DX a consumer of `@codexo/exojs-build` writes by hand.
      {
        test: {
          name: 'browser-build-chromium',
          globals: true,
          include: ['packages/exojs-build/test/browser/**/*.test.ts'],
          browser: {
            ...browserDefaults,
            enabled: true,
            headless: true,
            provider: playwright({ launchOptions: { channel: 'chromium' } }),
            instances: [{ browser: 'chromium' }],
          },
        },
      },
    ],
    // Nested under `test`, which is where Vitest reads it. As a sibling of
    // `test` the key has no effect and the run falls back to the default
    // include, which matches any `*.bench.ts` anywhere below the root -
    // including a nested checkout or worktree holding its own copy of these
    // same files.
    benchmark: {
      include: ['test/bench/**/*.bench.ts'],
    },
  },
});
