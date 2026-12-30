# @codexo/exojs-build

Build-time Vite and Rollup plugins that let you author shaders as real `.vert`/`.frag`/`.wgsl` files, and AudioWorklet processors and Web Workers as real TypeScript modules, then consume all of them as plain source strings. The preset also lowers standard TypeScript decorators for runtimes that cannot execute decorator syntax. An optional Vite integration reloads local assets during development.

No shader in a template literal. No hand-written JavaScript in one either. No separate shader, worklet or worker asset. No extra request at runtime.

```bash
npm install --save-dev @codexo/exojs-build
```

Keep this package in `devDependencies`. The source transforms produce self-contained strings, and the optional asset reload client belongs inside Vite's `import.meta.hot` guard so production builds remove it. ExoJS itself does not depend on this package.

## Native content pipeline

The optional asset pipeline discovers complete asset roots, generates passive typed descriptors and project path definitions, cooks selected representations, and writes independently addressable `.exopack` content through the existing Loader architecture. Loose assets remain supported without this package.

```ts
// exo.config.ts
import { defineConfig } from '@codexo/exojs-build';

export default defineConfig({
  assets: { root: './assets', pack: true },
});
```

The existing CLI consumes this same configuration:

```sh
exo assets types
exo assets types --watch
exo assets types --check
exo assets pack
```

Every asset under the root is included by default, including dynamically addressed assets. Multiple roots can have explicit logical prefixes; ordered glob rules select processors and options, and groups assign each asset to one pack. `AssetPipeline` exposes `discover()`, `generateTypes()`, `cook()`, `pack()` and `watch()` for build scripts and future tooling. `pack()` publishes complete content-addressed pack files before atomically replacing `assets.manifest.json`.

The default cook preserves source bytes. The JSON processor compacts existing JSON, and the optional `Ktx2AssetProcessor` invokes installed Khronos KTX Software for explicit semantic KTX2 recipes. ImageMagick 7 adds optional JPEG, WebP, AVIF and JPEG XL source conversion. The `gltf` processor validates and repacks models with optional meshopt and embedded texture conversion. Compare cache timings and GPU estimates with `exo assets analyze --json`. Cooking preserves the logical key and resource type: `textures/player.png` can contain KTX2 while the Loader still returns a texture. Processor caches incorporate source and dependency hashes, settings, processor/tool identity and relevant format versions.

Use the same asset configuration with Vite for ordinary relative descriptor imports and logical source routing:

```ts
// vite.config.ts
import { exojs } from '@codexo/exojs-build';
import { defineConfig } from 'vite';
import project from './exo.config';

export default defineConfig({ plugins: exojs({ assets: project.assets }) });
```

Generated declarations augment the existing `Loader`; `assets.types.strict: true` rejects unknown string paths and requires an explicit descriptor for dynamic or external sources. No application, network request, ownership claim or GPU allocation is created by importing a descriptor. Asset declarations use TypeScript's `allowArbitraryExtensions`; include the generated `.exo/assets.d.ts` in the project. `exo assets init` creates the initial reference file.

The [configuration, cooking, imports, security and update guide](../../docs/architecture/exopack-pipeline.md), [binary specification](../../docs/architecture/exopack-format.md) and [pipeline qualification report](../../docs/architecture/exopack-pipeline-qualification.md) define supported behavior and limits. Programmatic subpaths are `asset-pipeline`, `asset-config`, `asset-pack`, `asset-pack-tools` and `asset-pack-security`. Browser applications import the optional reader from `@codexo/exojs/exopack`; no build-time module belongs in their runtime bundle.

## Standard decorators

`exojs()` includes a standard-decorator transform. It lowers candidate `.ts`/`.tsx` modules using the existing esbuild dependency, keeps modern decorator contexts and auto-accessor initialization, and preserves JSX for the application's chosen automatic JSX transform. It does not enable legacy `experimentalDecorators` or `emitDecoratorMetadata`. A conservative token scan selects candidates; an `@` annotation in a comment may also cause TypeScript syntax lowering. Modules without a possible decorator token and `?raw`/`?url`/`?worker`/`?worklet` inputs stay with their existing pipeline.

Use `createDecoratorPlugin()` alone if the application needs decorator lowering without shader/worker tooling. A standard TypeScript compilation step is another supported choice. Uncompiled standard decorator syntax is not assumed to run natively in browsers; the checked Vite/OXC version leaves that syntax intact without this step. No ExoJS-specific JSX expression rewriting is performed.

## Setup

### Vite

```ts
import { defineConfig } from 'vite';

import { exojs } from '@codexo/exojs-build';

export default defineConfig(({ mode }) => ({
  plugins: [exojs({ minify: mode === 'production' })],
}));
```

### Rollup

```js
import { exojs } from '@codexo/exojs-build';

export default {
  input: 'src/main.js',
  output: { dir: 'dist', format: 'es' },
  plugins: [exojs()],
};
```

The `.ts` modules behind the import queries are bundled by esbuild, so Rollup needs no TypeScript plugin for them.

### TypeScript

Add the published ambient declarations so the shader imports and the import queries type-check:

```json
{
  "compilerOptions": {
    "types": ["@codexo/exojs-build/client"]
  }
}
```

## Live asset changes in Vite

This integration requires a Core version that provides `Loader.reload()`.

Add the development-only watcher explicitly alongside the source plugins:

```ts
import { defineConfig } from 'vite';

import { assetReloadPlugin, exojs } from '@codexo/exojs-build';

export default defineConfig({
  plugins: [exojs(), assetReloadPlugin()],
});
```

Connect the loader with the same plain descriptors your application loads. Native `load()` accepts a flat named group or array of entries. The original descriptors, including their options, are passed to `Loader.reload()`:

```ts
import { connectAssetReload } from '@codexo/exojs-build/asset-reload';

const assets = {
  hero: { type: 'texture', source: '/assets/hero.png' },
  level: { type: 'json', source: '/assets/level.json' },
} as const;

await loader.load(assets);

if (import.meta.hot) {
  connectAssetReload(loader, assets, import.meta.hot);
}
```

Watcher registration also accepts nested collections. Load each flat group separately, then register their containing object with `connectAssetReload(loader, { sprites, data }, import.meta.hot)` inside the same guard. This nesting organizes notifications; it does not change the native loading contract.

Use the browser-safe `asset-reload` subpath for the client and the package root for the Vite config. The `if (import.meta.hot)` guard lets Vite remove the client from production output. The watcher has `apply: 'serve'` and is not included in the `exojs()` preset.

The watcher observes additions, changes and removals in Vite's `publicDir`, as well as assets under the project root. Root assets include Vite's recognized asset formats and common data formats such as JSON, text, atlas, font metadata and `.exoa` containers. Add other root formats through Vite's `assetsInclude`. File notifications are debounced for 50 ms by default; `assetReloadPlugin({ debounceMs: 100 })` adjusts this interval. Notifications use browser URL paths, with the public directory removed and Vite's `base` included. Normal JavaScript HMR and page reload handling continue to work.

The client uses `Loader.identify()` to match the selected variant and loader base path. It reloads only registered, same-origin URL assets; direct values, data URLs and remote assets are ignored. Descriptors resolving to the same resource are deduplicated. Configure the loader's base path and variants before connecting, and reconnect if those settings or the descriptor group change.

The runtime's reload contract applies: assets must already be resident and owned. Static textures preserve their existing object identity and accept replacements with matching dimensions and layout. Value assets update `AssetRef.value`; raw values returned from loading remain snapshots. Unsupported asset types report a reload error.

Edits during an active reload queue one more reload after it completes. A failed reload logs the asset locator and original error, and the next file change retries it. The returned function unsubscribes; Vite's module disposal calls it automatically. Disposal cancels queued work while allowing an active `Loader.reload()` to finish.

## Typed asset imports

List asset formats and files of those formats import as typed descriptors: frozen `{ type, source }` objects whose loaded resource is typed with the names in the file. Importing one loads nothing; the application's loader does.

```ts
// vite.config.ts
import { asepriteSheetImport } from '@codexo/exojs-aseprite/formats';
import { exojs } from '@codexo/exojs-build';
import { tileMapImport } from '@codexo/exojs-tiled/formats';
import { defineConfig } from 'vite';

export default defineConfig({ plugins: exojs({ assetTypes: [tileMapImport, asepriteSheetImport] }) });
```

```ts
import hero from '../public/sprites/hero.aseprite.json';
import world from '../public/maps/world.tmj';

const assets = await scene.assets.load({ world, hero });
assets.world.getTileLayer('Ground'); // a layer the map lacks is a compile error
```

- Descriptor sources are relative to the asset root, Vite's `publicDir` by default (`assetRoot` under Rollup), which is served and copied as is: multi-file formats keep their relative references, and nothing is inlined or hashed. A claimed import outside the root fails the build.
- Only listed formats claim files, each suffix has one default export, and ordinary `.json`, `?url` and `?raw` imports are untouched. A second interpretation of a file is a named export, such as `project` for a streaming LDtk project.
- The plugin writes a declaration beside each asset (`world.d.tmj.ts`), keeps it current in builds and dev servers, and strips it from the output. Enable `allowArbitraryExtensions` in `tsconfig.json`. Commit the declarations, or generate them before `tsc` with `exo assets types <root> --declarations`; `assetDeclarations: 'check'` fails a build on stale ones.
- Project formats implement `AssetImportFormat` from `@codexo/exojs/assets/formats`: an id, suffixes, the runtime type a descriptor names, and optionally an analyzer that types the content.

## Shaders as files

ExoJS takes shader source as a `string` everywhere - `ShaderFilter`, `Shader`, `MeshMaterial`, `SpriteMaterial`, the WebGPU compute pipeline. This plugin is what lets that string live in a real shader file, where an editor's language service, a formatter and every shader-aware tool can reach it.

```glsl
/* effect.frag */
#version 300 es

precision mediump float;

in vec2 vUv;
uniform float u_time;

out vec4 fragColor;

void main() {
  fragColor = vec4(vUv, abs(sin(u_time)), 1.0);
}
```

```ts
import { ShaderFilter } from '@codexo/exojs/rendering';

import fragment from './effect.frag';
import wgsl from './effect.wgsl';

const filter = new ShaderFilter({ glsl: { fragment }, wgsl, uniforms: { u_time: 0 } });
```

The text is inlined into the bundle, so nothing is fetched at runtime.

Only a bare import is claimed. `./effect.frag?raw`, `?url` and any other query are left to the bundler, so Vite's asset handling keeps working next to this plugin.

Under `minify` the emitted text loses its comments and layout whitespace and nothing else. Layout whitespace includes a space beside punctuation (`a = f(x, y);` ships as `a=f(x,y);`), except between two operator characters and on preprocessor lines, so code that searches shader text at runtime must not depend on spacing. No identifier is renamed, no expression rewritten, no statement reordered, and every line that still has content keeps its own line, which is what keeps `#version` and the other preprocessor directives valid. This is not a shader optimizer and there is deliberately no option that would make it one: the driver already has one, and it is the only one that knows the target GPU.

## Typed AudioWorklet

```ts
// dsp.ts - an ordinary module
export const saturate = (sample: number, drive: number): number => Math.tanh(sample * drive) / Math.tanh(drive);
```

```ts
// saturator.worklet.ts - real TypeScript, with real imports
import { saturate } from './dsp';

class SaturatorProcessor extends AudioWorkletProcessor {
  process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    const input = inputs[0]?.[0];
    const output = outputs[0]?.[0];

    if (output) {
      for (let i = 0; i < output.length; i++) output[i] = saturate(input?.[i] ?? 0, 4);
    }

    return true;
  }
}

registerProcessor('saturator', SaturatorProcessor);
```

```ts
// main thread
import processorSource from './saturator.worklet.ts?worklet';

const url = URL.createObjectURL(new Blob([processorSource], { type: 'text/javascript' }));

try {
  await context.audioWorklet.addModule(url);
} finally {
  URL.revokeObjectURL(url);
}

const node = new AudioWorkletNode(context, 'saturator');
```

## Typed inline worker

```ts
// generator.worker.ts
import { fibonacci } from './shared';

self.onmessage = (event: MessageEvent<number>): void => {
  self.postMessage(fibonacci(event.data));
};
```

```ts
// main thread
import workerSource from './generator.worker.ts?worker';

const url = URL.createObjectURL(new Blob([workerSource], { type: 'text/javascript' }));
const worker = new Worker(url);
```

The emitted source is classic-script compatible, so a plain `new Worker(url)` works and `{ type: 'module' }` is never required. ExoJS itself ships `InlineWorker`, which wraps those two lines together with URL revocation and termination.

## API

| Export                    | Purpose                                                                  |
| ------------------------- | ------------------------------------------------------------------------ |
| `exojs(options?)`         | Decorator lowering and all three source plugins. The normal entry point. |
| `createDecoratorPlugin()` | Standard decorator lowering; preserves JSX for the normal transform.     |
| `createShaderPlugin()`    | Only the `.vert`/`.frag`/`.wgsl` loader.                                 |
| `createWorkletPlugin()`   | Only the `?worklet` transform.                                           |
| `createWorkerPlugin()`    | Only the `?worker` transform.                                            |
| `assetReloadPlugin()`     | Opt-in Vite development asset notifications.                             |

The source plugins take `{ minify?: boolean }`, off by default so the inlined source stays readable in dev servers and stack traces. There is no automatic production detection for those transforms: Rollup has no mode of its own, and inferring one would make the same config behave differently in the two supported bundlers. `assetReloadPlugin()` is Vite-only and takes `{ debounceMs?: number }`.

`@codexo/exojs-build/shader-strip` exports `stripShaderSource`, the exact transform `minify` applies. Use it on shader text you build at runtime rather than import from a file, so both halves ship on the same terms.

`@codexo/exojs-build/asset-reload` exports `connectAssetReload(loader, descriptors, hot)` and its structural TypeScript contracts. It has no runtime imports or dependency on Core, Vite or Node.

## What the transforms guarantee

- WebGl2Shader files arrive as their own text, byte for byte, unless `minify` is on.
- TypeScript syntax and ordinary relative imports, to any depth.
- No `import` or `export` token in the emitted string - neither an `AudioWorkletGlobalScope` nor a classic worker can resolve one.
- One string per entry point, never a second emitted asset.
- Every file that contributed to a bundle is registered for watch-mode invalidation, so editing a shared helper reloads its worklet.
- Build errors name the offending source file.

## Notes

- Shaders are selected by extension, worklets and workers by import query. The query, not the filename, selects those two transforms: the same `.worklet.ts` or `.worker.ts` file can still be imported as an ordinary module - by a unit test, say - without going through the bundler.
- Worklet and worker code belongs to a global scope your app's program cannot select (`AudioWorkletGlobalScope`; `lib: webworker`). Give those files their own `tsconfig` rather than widening the app's.
- Creating a worker or worklet from a Blob URL needs `blob:` in the `script-src`/`worker-src` Content Security Policy directives.

## Licence

MIT
