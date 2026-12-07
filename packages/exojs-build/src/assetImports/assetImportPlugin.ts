import { existsSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { isAbsolute, relative, resolve, sep } from 'node:path';

import { describeAsset, isAssetProblem } from './analyzeAsset.js';
import { nodeAssetFileSystem, syncAssetDeclarations } from './assetDeclarations.js';
import { DECLARATION_HEADER, renderAssetImportModule } from './assetImportModule.js';
import type { AssetImportFormat } from './contract.js';
import { createFormatTable, type FormatTable } from './formatTable.js';

/** Options for typed asset imports; see {@link assetImportPlugin}. */
export interface AssetImportPluginOptions {
  /** The formats whose files import as typed descriptors. */
  readonly formats: readonly AssetImportFormat[];
  /**
   * The directory descriptor sources are relative to, which the application's
   * loader serves as its base path. Defaults to Vite's `publicDir`; required
   * under Rollup. Relative paths resolve against the project root.
   */
  readonly root?: string;
  /**
   * What happens to the declaration beside each asset (`world.d.tmj.ts`) at
   * build start and, in a dev server, after every change: `'write'` (default)
   * keeps them current, `'check'` fails the build when one is missing or out of
   * date, and `false` leaves them alone.
   */
  readonly declarations?: 'write' | 'check' | false;
}

interface PluginContext {
  resolve(
    source: string,
    importer?: string,
    options?: { skipSelf?: boolean },
  ): Promise<{ readonly id: string; readonly external?: unknown } | null>;
  addWatchFile?(id: string): void;
  error(message: string): never;
  warn(message: string): void;
}

interface ResolvedConfig {
  readonly root: string;
  readonly publicDir: string;
  readonly command?: string;
}

interface DevServer {
  readonly config: { readonly logger: { warn(message: string): void; error(message: string): void } };
  readonly watcher: {
    add(paths: string | readonly string[]): unknown;
    on(event: 'add' | 'change' | 'unlink', listener: (file: string) => void): unknown;
  };
}

/** The bundler plugin {@link assetImportPlugin} returns: structurally a Vite and a Rollup plugin. */
export interface AssetImportPlugin {
  readonly name: string;
  readonly enforce: 'pre';
  configResolved(config: ResolvedConfig): void;
  buildStart(this: PluginContext): void;
  resolveId(this: PluginContext, source: string, importer: string | undefined): Promise<string | null>;
  load(this: PluginContext, id: string): string | null;
  configureServer(server: DevServer): void;
  writeBundle(options: { readonly dir?: string | undefined }): void;
}

const PREFIX = '\0exojs-asset:';
// The suffix keeps JSON plugins, which claim ids ending in ".json", off the generated module.
const SUFFIX = '.exojs-asset.js';

const toPosix = (path: string): string => path.split(sep).join('/');

const real = (path: string): string => (existsSync(path) ? realpathSync(path) : path);

/** `file` relative to `root` in `/` form, comparing real paths so symbolic links resolve alike, or `undefined` outside it. */
const insideRoot = (root: string, file: string): string | undefined => {
  const path = toPosix(relative(real(root), real(file)));

  return path === '' || path === '..' || path.startsWith('../') || isAbsolute(path) ? undefined : path;
};

/**
 * Typed asset imports: `import world from './assets/world.tmj'` resolves to a
 * frozen descriptor `{ type, source }` for a file a configured format claims,
 * with a declaration beside the file that types it from its content.
 *
 * - Importing a descriptor loads nothing and creates no handle. Pass it to an
 *   application's loader, which acquires, caches and releases the asset as for
 *   any descriptor. One descriptor may be loaded by several applications.
 * - The descriptor's `source` is the file's path relative to {@link AssetImportPluginOptions.root},
 *   the same source a handwritten descriptor would use, so the asset itself is
 *   never inlined, hashed or relocated, and the relative references of
 *   multi-file formats keep working. The root must therefore be served as is,
 *   which Vite's `publicDir` is.
 * - Only claimed suffixes are affected. Ordinary `.json` imports, and imports
 *   with a query such as `?raw` or `?url`, keep their usual meaning.
 *
 * TypeScript finds the declarations through `allowArbitraryExtensions`.
 */
export const assetImportPlugin = ({ formats, root: rootOption, declarations = 'write' }: AssetImportPluginOptions): AssetImportPlugin => {
  const table: FormatTable = createFormatTable(formats);
  let projectRoot = process.cwd();
  let publicDir: string | undefined;
  let root: string | undefined = rootOption === undefined ? undefined : resolve(rootOption);
  let generated: readonly string[] = [];
  let dependencies = new Set<string>();

  const requireRoot = (context: PluginContext): string =>
    root ?? context.error('exojs asset imports need an asset root: set the "assetRoot" option, or a Vite publicDir.');

  /** Brings the declarations up to date (or checks them), and learns which exist and what they depend on. */
  const sync = (report: (message: string) => void, fail: (message: string) => never): void => {
    if (root === undefined || !existsSync(root)) {
      return;
    }

    const assetRoot = root;
    // Leaving declarations alone still needs their list, to keep them out of the output.
    const result = syncAssetDeclarations(assetRoot, formats, declarations !== 'write');

    generated = result.declarations;
    dependencies = new Set(result.dependencies.map(path => resolve(assetRoot, path)));

    if (declarations === false) {
      return;
    }

    for (const problem of result.problems) {
      report(`${problem.path}: ${problem.reason}`);
    }

    if (declarations === 'check' && (result.problems.length > 0 || result.changed.length > 0 || result.orphaned.length > 0)) {
      const stale = [...result.changed, ...result.orphaned];

      fail(
        stale.length > 0
          ? `Asset declarations are out of date: ${stale.join(', ')}. Run the build without "check", or \`exo assets types --declarations\`.`
          : `${result.problems.length} asset file(s) could not be typed.`,
      );
    }
  };

  return {
    name: 'exojs-asset-imports',
    enforce: 'pre',
    configResolved(config) {
      projectRoot = config.root;
      publicDir = config.publicDir === '' ? undefined : config.publicDir;
      root = rootOption === undefined ? publicDir : resolve(projectRoot, rootOption);
    },
    buildStart() {
      if (formats.length === 0) {
        return;
      }

      requireRoot(this);
      sync(
        message => this.warn(message),
        message => this.error(message),
      );
    },
    async resolveId(source, importer) {
      if (source.startsWith('\0') || source.includes('?') || table.match(source) === undefined) {
        return null;
      }

      const resolved = await this.resolve(source, importer, { skipSelf: true });

      if (resolved === null || resolved.external === true || resolved.id.includes('?') || resolved.id.startsWith('\0')) {
        return null;
      }

      const assetRoot = requireRoot(this);

      if (insideRoot(assetRoot, resolved.id) === undefined) {
        return this.error(
          `"${source}" is a typed asset import outside the asset root ${toPosix(relative(projectRoot, assetRoot)) || '.'}; ` +
            'its descriptor source would not be served. Move the file under the root, or import it with "?url".',
        );
      }

      // Project-relative, so module ids, and the comments a bundler derives from them, hold no machine path.
      return `${PREFIX}${toPosix(relative(projectRoot, resolved.id))}${SUFFIX}`;
    },
    load(id) {
      if (!id.startsWith(PREFIX) || !id.endsWith(SUFFIX)) {
        return null;
      }

      const file = resolve(projectRoot, id.slice(PREFIX.length, -SUFFIX.length));
      const assetRoot = requireRoot(this);
      const path = insideRoot(assetRoot, file) ?? this.error(`${file} is outside the asset root.`);
      const description = describeAsset(table, path, nodeAssetFileSystem(assetRoot));

      this.addWatchFile?.(file);

      if (description === undefined) {
        return this.error(`${path} is not claimed by any asset import format.`);
      }

      if (isAssetProblem(description)) {
        return this.error(`${description.path}: ${description.reason}`);
      }

      for (const dependency of description.dependencies) {
        this.addWatchFile?.(resolve(assetRoot, dependency));
      }

      return renderAssetImportModule(description);
    },
    configureServer(server) {
      if (formats.length === 0 || root === undefined) {
        return;
      }

      const assetRoot = root;
      let timer: ReturnType<typeof setTimeout> | undefined;

      const { logger } = server.config;

      const onChange = (file: string): void => {
        const absolute = resolve(file);

        // Only claimed files and what they reference change a declaration.
        if (!dependencies.has(absolute) && (insideRoot(assetRoot, absolute) === undefined || table.match(absolute) === undefined)) {
          return;
        }

        clearTimeout(timer);
        timer = setTimeout(() => {
          try {
            sync(
              message => logger.warn(`[exojs-asset-imports] ${message}`),
              message => {
                throw new Error(message);
              },
            );
          } catch (error: unknown) {
            logger.error(`[exojs-asset-imports] ${error instanceof Error ? error.message : String(error)}`);
          }
        }, 50);
      };

      server.watcher.add(assetRoot);

      for (const event of ['add', 'change', 'unlink'] as const) {
        server.watcher.on(event, onChange);
      }
    },
    writeBundle(options) {
      // Vite copies its public directory into the output as is; the
      // declarations beside the assets are for the compiler only.
      if (options.dir === undefined || root === undefined || publicDir === undefined || resolve(root) !== resolve(publicDir)) {
        return;
      }

      for (const declaration of generated) {
        const target = resolve(options.dir, declaration);

        if (existsSync(target) && readFileSync(target, 'utf8').startsWith(DECLARATION_HEADER)) {
          rmSync(target);
        }
      }
    },
  };
};
