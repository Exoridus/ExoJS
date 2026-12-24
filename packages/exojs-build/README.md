# @codexo/exojs-build

Build-time Vite and Rollup plugins that let you author shaders as real `.vert`/`.frag`/`.wgsl` files, and AudioWorklet processors and Web Workers as real TypeScript modules, then consume all of them as plain source strings. The preset also lowers standard TypeScript decorators for runtimes that cannot execute decorator syntax. An optional Vite integration reloads local assets during development.

No shader in a template literal. No hand-written JavaScript in one either. No separate shader, worklet or worker asset. No extra request at runtime.

```bash
npm install --save-dev @codexo/exojs-build
```

Keep this package in `devDependencies`. The source transforms produce self-contained strings, and the optional asset reload client belongs inside Vite's `import.meta.hot` guard so production builds remove it. ExoJS itself does not depend on this package.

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

## Native content pipeline

Use `defineConfig` and the asset CLI to discover assets, generate types and cook ExoPack files. For static opaque geometry, `cookGeometryLods` returns independent levels with error estimates and original bounds.

```ts
import { cookGeometryLods, writeAssetPack } from '@codexo/exojs-build';

const levels = await cookGeometryLods('district/roof', geometry, { ratios: [0.5, 0.125] });
await writeAssetPack(
  'district.exopack',
  levels.map(level => level.asset),
);
```

Keep the original level for unsupported geometry. Browser code reads the pack through `@codexo/exojs/exopack` and can opt into `GeometryLod` from `@codexo/exojs/spatial/lod`.

## Typed asset imports

Register file formats in the preset's `assetTypes` option. Imports produce typed descriptors for the Loader. Enable `allowArbitraryExtensions` for generated declarations.

The [full build guide](https://github.com/Exoridus/ExoJS/blob/next/packages/exojs-build/GUIDE.md) covers typed imports, ExoPack, asset reload, standard decorators, shaders, AudioWorklets, workers and the plugin API.

## Licence

MIT
