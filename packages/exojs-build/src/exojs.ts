import { type AssetImportPlugin, assetImportPlugin, type AssetImportPluginOptions } from './assetImports/assetImportPlugin.js';
import type { AssetImportFormat } from './assetImports/contract.js';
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
}

/** A plugin {@link exojs} returns. */
export type ExojsPlugin = SourcePlugin | AssetImportPlugin;

/**
 * The ExoJS build plugins: shader files, typed AudioWorklet modules and typed
 * Web Worker modules, all inlined as strings.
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
 * Every plugin is inert for a build that never imports what it claims, so
 * including all three costs nothing. A shader import that carries a query is
 * left to the bundler, so `?raw` and `?url` behave as they would without this
 * preset.
 */
export function exojs(options?: ExojsPluginOptions & { readonly assetTypes?: readonly [] }): SourcePlugin[];
export function exojs(options: ExojsPluginOptions): ExojsPlugin[];

export function exojs({ minify = false, assetTypes = [], assetRoot, assetDeclarations }: ExojsPluginOptions = {}): ExojsPlugin[] {
  return [
    createShaderPlugin({ minify }),
    createWorkletPlugin({ minify }),
    createWorkerPlugin({ minify }),
    ...(assetTypes.length === 0
      ? []
      : [
          assetImportPlugin({
            formats: assetTypes,
            ...(assetRoot === undefined ? {} : { root: assetRoot }),
            ...(assetDeclarations === undefined ? {} : { declarations: assetDeclarations }),
          }),
        ]),
  ];
}
