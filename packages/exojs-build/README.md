# @codexo/exojs-build

Prepare typed assets and ExoPack files for ExoJS. The Vite and Rollup plugins bundle shaders, TypeScript AudioWorklets and Web Workers. The preset also lowers standard decorators and supports local asset reload in Vite.

Use Node.js 24 or newer.

```bash
npm install --save-dev @codexo/exojs-build
```

Guard asset reload with `import.meta.hot` to keep it out of production builds.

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

Use `defineConfig` and the asset CLI to discover assets, generate types and cook ExoPack files. The glTF processor preserves transmission and thickness channels. For static opaque geometry, `cookGeometryLods` returns independent levels with error estimates and original bounds.

```ts
import { cookGeometryLods, writeAssetPack } from '@codexo/exojs-build';

const levels = await cookGeometryLods('district/roof', geometry, { ratios: [0.5, 0.125] });
await writeAssetPack(
  'district.exopack',
  levels.map(level => level.asset),
);
```

Keep the original level for unsupported geometry. Browser code reads the pack through `@codexo/exojs/exopack` and can opt into `GeometryLod` from `@codexo/exojs/spatial`.

## Typed asset imports

Register file formats in the preset's `assetTypes` option. Imports produce typed descriptors for the Loader. Enable `allowArbitraryExtensions` for generated declarations.

The [full build guide](https://github.com/Exoridus/ExoJS/blob/main/packages/exojs-build/GUIDE.md) covers typed imports, ExoPack, asset reload, standard decorators, shaders, AudioWorklets, workers and the plugin API.

## Licence

MIT
