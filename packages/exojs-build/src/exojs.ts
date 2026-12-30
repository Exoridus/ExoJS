import type { AssetsConfig } from './assetConfig.js';
import { nativeAssetImports } from './assetDiscovery.js';
import { type AssetImportPlugin, assetImportPlugin, type AssetImportPluginOptions } from './assetImports/assetImportPlugin.js';
import type { AssetImportFormat } from './assetImports/contract.js';
import { createDecoratorPlugin, type DecoratorPlugin } from './decoratorPlugin.js';
import type { SourcePlugin } from './pluginTypes.js';
import { createShaderPlugin } from './shaderPlugin.js';
import { createWorkerPlugin } from './workerPlugin.js';
import { createWorkletPlugin } from './workletPlugin.js';

export interface ExojsPluginOptions {
  /**
   * Minify the emitted shader, worklet and worker strings.
   *
   * Off by default, which keeps the inlined source readable in dev servers,
   * tests and stack traces. There is deliberately no automatic production
   * detection: Rollup has no mode of its own, so any inference would make the
   * same config behave differently in the two supported bundlers. Derive it
   * from the surrounding build instead - in Vite, `defineConfig(({ mode }) =>
   * ({ plugins: [exojs({ minify: mode === 'production' })] }))`.
   *
   * For shaders this is comment and whitespace stripping only, never a
   * semantic rewrite; see `createShaderPlugin`.
   */
  minify?: boolean;
  /**
   * Asset formats whose files import as typed descriptors:
   * `import world from './world.tmj'`. Each format package exports its
   * definitions from a `/formats` entry, such as `tileMapImport` from
   * `@codexo/exojs-tiled/formats`. Only the listed formats are claimed, so an
   * explicit list is also how one interpretation is chosen over another.
   * Omitted or empty, no import is affected. See `assetImportPlugin`.
   */
  assetTypes?: readonly AssetImportFormat[];
  /** The directory descriptor sources are relative to; defaults to Vite's `publicDir`, required under Rollup. */
  assetRoot?: string;
  /** Whether asset declarations are written (default), checked, or left alone. */
  assetDeclarations?: AssetImportPluginOptions['declarations'];
  /** Canonical multi-root asset settings. Enables native texture/audio descriptors and project path generation. */
  assets?: AssetsConfig;
  /** Development URL prefix for configured logical roots, default `/`; set Loader.basePath to the same prefix. */
  assetBasePath?: string;
}

/** A plugin {@link exojs} returns. */
export type ExojsPlugin = SourcePlugin | AssetImportPlugin | DecoratorPlugin;

/**
 * The ExoJS build plugins: standard decorator translation plus shader files,
 * typed AudioWorklet modules and typed Web Worker modules inlined as strings.
 *
 * Add it to a Vite or Rollup config and
 *
 *  - `import source from './effect.frag'` (or `.vert`, or `.wgsl`) resolves to
 *    that file's text,
 *  - `import source from './x.worklet.ts?worklet'` (or `'./x.worker.ts?worker'`)
 *    resolves to the bundled source of that module, imports and all,
 *
 * each as a default-exported string. Nothing is emitted as a separate asset
 * and nothing is fetched at runtime.
 *
 * The decorator transform preserves JSX and processes TypeScript modules
 * containing a possible decorator token. Source-import plugins are inert for imports
 * they do not claim. A shader import that carries a query is left to the
 * bundler, so `?raw` and `?url` behave as they would without this preset.
 * Configured asset formats import as typed descriptors.
 */
export function exojs(
  options?: ExojsPluginOptions & { readonly assetTypes?: readonly []; readonly assets?: never },
): Array<SourcePlugin | DecoratorPlugin>;
export function exojs(options: ExojsPluginOptions): ExojsPlugin[];

export function exojs({
  minify = false,
  assetTypes,
  assetRoot,
  assetDeclarations,
  assets,
  assetBasePath,
}: ExojsPluginOptions = {}): ExojsPlugin[] {
  const formats = assetTypes ?? (assets === undefined ? [] : nativeAssetImports);

  return [
    createDecoratorPlugin(),
    createShaderPlugin({ minify }),
    createWorkletPlugin({ minify }),
    createWorkerPlugin({ minify }),
    ...(formats.length === 0
      ? []
      : [
          assetImportPlugin({
            formats,
            ...(assetRoot === undefined ? {} : { root: assetRoot }),
            ...(assetDeclarations === undefined ? {} : { declarations: assetDeclarations }),
            ...(assets === undefined ? {} : { assets }),
            ...(assetBasePath === undefined ? {} : { basePath: assetBasePath }),
          }),
        ]),
  ];
}
