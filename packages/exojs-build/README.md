# @codexo/exojs-build

Prepare typed assets and ExoPack files for ExoJS. The Vite and Rollup plugins bundle shaders, TypeScript AudioWorklets and Web Workers. The preset also lowers standard decorators and supports local asset reload in Vite.

Use Node.js 24 or newer in a project with your bundler installed.

```bash
npm install --save-dev @codexo/exojs-build
```

Guard asset reload with `import.meta.hot` to keep it out of production builds.

## Setup

Choose the configuration for your bundler. See [typed shaders with Vite](https://exoridus.github.io/ExoJS/next/guide/shipping/typed-shaders/) and [workers and worklets](https://exoridus.github.io/ExoJS/next/guide/shipping/typed-worklets-and-workers/) for complete browser examples.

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

This Node.js helper takes a static opaque mesh in the native `Geometry3D` layout. Each vertex has 12 floats. Indices must describe complete triangles. The ratios are decreasing targets. A locked border can prevent a reduction.

```ts
import { cookGeometryLods, writeAssetPack } from '@codexo/exojs-build';

export async function packRoof(vertices: Float32Array, indices: Uint16Array | Uint32Array) {
  const levels = await cookGeometryLods('district/roof', { vertices, indices }, { ratios: [0.5, 0.125] });

  return writeAssetPack(
    'district.exopack',
    levels.map(level => level.asset),
  );
}
```

See the [content pipeline](https://github.com/Exoridus/ExoJS/blob/next/docs/architecture/exopack-pipeline.md) for publishing and loading packs.

Keep the original level for unsupported geometry. Browser code reads the pack through `@codexo/exojs/exopack` and can opt into `GeometryLod` from `@codexo/exojs/rendering/3d`.

## Typed asset imports

Register file formats in the preset's `assetTypes` option. Imports produce typed descriptors for the Loader. Enable `allowArbitraryExtensions` for generated declarations.

The [full build guide](https://github.com/Exoridus/ExoJS/blob/next/packages/exojs-build/GUIDE.md) covers typed imports, ExoPack, asset reload, standard decorators, shaders, AudioWorklets, workers and the plugin API.

## License

MIT
