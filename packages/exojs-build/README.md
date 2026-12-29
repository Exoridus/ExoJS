# @codexo/exojs-build

Use this build-time plugin in Vite or Rollup to import shaders, AudioWorklets and Web Workers as strings. The preset also lowers standard decorators and supports local asset reload in Vite. Use Node.js 24 or newer in a project with your bundler installed.

```bash
npm install --save-dev @codexo/exojs-build
```

Guard asset reload with `import.meta.hot` to keep it out of production builds.

## Setup

Choose the configuration for your bundler. See [typed shaders](https://exoridus.github.io/ExoJS/guide/shipping/typed-shaders/) and [workers and worklets](https://exoridus.github.io/ExoJS/guide/shipping/typed-worklets-and-workers/) for complete browser examples.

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

Pass indexed source geometry and the desired ratios to `cookGeometryLods`. Supply the resulting assets to `writeAssetPack`. Both functions are exported by `@codexo/exojs-build`. See the [content pipeline](https://github.com/Exoridus/ExoJS/blob/next/docs/architecture/exopack-pipeline.md) for the input contract and output paths.

Keep the original level for unsupported geometry. Browser code reads the pack through `@codexo/exojs/exopack` and can opt into `GeometryLod` from `@codexo/exojs/spatial`.

## Typed asset imports

Register file formats in the preset's `assetTypes` option. Imports produce typed descriptors for the Loader. Enable `allowArbitraryExtensions` for generated declarations.

The [full build guide](https://github.com/Exoridus/ExoJS/blob/next/packages/exojs-build/GUIDE.md) covers typed imports, ExoPack, asset reload, standard decorators, shaders, AudioWorklets, workers and the plugin API.

## License

MIT
