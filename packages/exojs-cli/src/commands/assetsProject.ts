import { existsSync, readdirSync, watch } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { basename, dirname, relative, resolve } from 'node:path';

import {
  type AssetDefinitionsReport,
  AssetPipeline,
  type AssetPipelineBuildReport,
  type AssetPipelineWatcher,
  loadProjectConfig,
} from '@codexo/exojs-build';

import { flag, type OptionSpec, parseArgs, text } from '../args.js';
import { CliError } from '../CliError.js';
import { ASSET_SECURITY_OPTIONS, assetSecurity } from './assetsSecurity.js';
import { loadAssetFormats } from './assetsTypes.js';

export const ASSETS_PROJECT_USAGE = `Usage: exo assets pack [--config <file>] [--target <name>] [--watch] [--json]
                       [--previous <deployment-manifest>] [--formats <module>]
                       [--key-file <file> --key-id <id> --nonce-dir <directory>]
                       [--sign-key-file <file> --sign-key-id <id>]

Discover configured asset roots, validate dependencies, generate definitions,
cook changed representations and publish .exopack content groups. The default
includes every asset under ./assets, including dynamically addressed content.
Groups are immutable, content-addressed files; assets.manifest.json is replaced
only after all groups succeed. Secrets are read from files, never JSON config.

Project configuration is exo.config.ts (or .json); a standalone exopack config
uses the same { assets: { ... } } model. Use --config if several files exist.
The legacy explicit .exoa description remains accepted for migration only.`;

export const ASSETS_PROJECT_TYPES_USAGE = `Usage: exo assets types [--config <file>] [--target <name>] [--check] [--watch] [--json]
                        [--formats <module>]

Generate project asset path completion/types, import declarations and an optional
descriptor catalog from configured roots. No cooking or packing is performed.
--check writes nothing and exits 1 when generated files are missing or stale.
--watch follows additions, edits, renames, deletions and configuration changes.
Legacy <asset-root> --out/--declarations commands remain available.`;

export const ASSETS_INIT_USAGE = `Usage: exo assets init [project-directory] [--config <file>] [--root <directory>] [--json]

Create a minimal typed project configuration and initial asset definitions.
Existing configuration and authored files are never overwritten. The default
asset root is ./assets; use --config exo.config.json for a JSON-only project.`;

const OPTIONS: OptionSpec = new Map([
  ['config', 'value'],
  ['target', 'value'],
  ['formats', 'value'],
  ['previous', 'value'],
  ['check', 'boolean'],
  ['watch', 'boolean'],
  ['json', 'boolean'],
  ...ASSET_SECURITY_OPTIONS,
]);

const report = (result: AssetDefinitionsReport | AssetPipelineBuildReport, json: boolean): void => {
  if (json) {
    console.log(
      JSON.stringify('manifest' in result ? { ...result, packs: result.packs.map(({ manifest: _manifest, ...pack }) => pack) } : result),
    );
  } else if ('manifest' in result) {
    console.log(
      `Packed ${result.assets} assets into ${result.packs.length} ExoPack(s); ${result.cacheHits} cached, ${result.cacheMisses} cooked.`,
    );
    console.log(`Manifest: ${result.manifestPath}`);

    for (const pack of result.packs) {
      console.log(`${pack.path}: ${pack.byteLength} bytes, ${pack.reusedBlocks} reused blocks`);
    }
  } else {
    console.log(`Asset definitions: ${result.assets} paths, ${result.changed.length} changed, ${result.removed.length} removed.`);
  }
};

const analyze = async (pipeline: AssetPipeline, json: boolean): Promise<number> => {
  const { assets, cacheHits, cacheMisses, durationMs, sourceBytes, cookedBytes } = await pipeline.cook();
  const details = assets.map(asset => asset.details);

  if (json) {
    console.log(JSON.stringify({ details, cacheHits, cacheMisses, durationMs, sourceBytes, cookedBytes }));
  } else {
    console.log(`${sourceBytes} -> ${cookedBytes} bytes, ${cacheHits} cached, ${cacheMisses} cooked in ${durationMs.toFixed(1)} ms`);

    for (const item of details) {
      const stats = item.analysis?.cooked;
      console.log(`${item.key} ${item.sourceBytes} -> ${item.byteLength} bytes, ${item.durationMs.toFixed(1)} ms`);

      if (stats) {
        console.log(
          `  Estimated GPU bytes ${item.analysis.source.estimatedGpuBytes} -> ${stats.estimatedGpuBytes}, triangles ${stats.triangles ?? 0}, materials ${stats.materials ?? 0}, textures ${stats.textures ?? 1}`,
        );
      }

      for (const message of item.analysis?.diagnostics ?? []) {
        console.log(`  ${message}`);
      }
    }
  }

  return 0;
};

/** Configuration-driven project operations, also reusable by a future exo dev/build command. */
export const runProjectAssets = async (task: 'types' | 'pack' | 'analyze', argv: readonly string[]): Promise<number> => {
  const args = parseArgs(argv, OPTIONS);

  if (args.positionals.length > 0 || (flag(args, 'check') && (flag(args, 'watch') || task !== 'types'))) {
    throw new CliError(
      'Use --config for a project configuration. --check is only available for types and cannot be combined with --watch.',
    );
  }

  const explicitConfig = text(args, 'config', '');
  const formatsPath = text(args, 'formats', '');
  const json = flag(args, 'json');
  const controller = new AbortController();
  let pipeline: AssetPipeline | undefined;
  let watcher: AssetPipelineWatcher | undefined;

  const create = async (): Promise<{ readonly pipeline: AssetPipeline; readonly path: string }> => {
    const loaded = await loadProjectConfig(process.cwd(), explicitConfig === '' ? undefined : explicitConfig);
    const formats = await loadAssetFormats(loaded.projectRoot, formatsPath === '' ? undefined : formatsPath);
    const security = await assetSecurity(args, task === 'pack');

    return {
      path: loaded.path,
      pipeline: new AssetPipeline(loaded.config, {
        projectRoot: loaded.projectRoot,
        target: text(args, 'target', 'default'),
        formats,
        packOptions: security.build,
      }),
    };
  };

  try {
    const initial = await create();

    pipeline = initial.pipeline;

    if (task === 'analyze') {
      if (flag(args, 'watch')) {
        throw new CliError('assets analyze does not support --watch or --check.');
      }

      return await analyze(pipeline, json);
    }

    if (!flag(args, 'watch')) {
      const previous = text(args, 'previous', '');
      const result =
        task === 'types'
          ? pipeline.generateTypes({ check: flag(args, 'check') })
          : await pipeline.pack({ ...(previous === '' ? {} : { previous: resolve(previous) }) });

      report(result, json);

      return task === 'types' && flag(args, 'check') && (result as AssetDefinitionsReport).stale ? 1 : 0;
    }

    const errorReport = (error: unknown): void => {
      console.error(
        json
          ? JSON.stringify({ error: error instanceof Error ? error.message : String(error) })
          : `exo: ${error instanceof Error ? error.message : String(error)}`,
      );
    };

    const start = async (): Promise<void> => {
      if (pipeline === undefined) {
        throw new Error('No asset pipeline is configured.');
      }

      watcher = await pipeline.watch({ task, signal: controller.signal, onResult: result => report(result, json), onError: errorReport });
    };

    await start();

    let timer: ReturnType<typeof setTimeout> | undefined;
    let reloading = Promise.resolve();
    const configurationWatcher = watch(dirname(initial.path), (_event, file) => {
      if (file !== null && file.toString() !== basename(initial.path)) {
        return;
      }

      clearTimeout(timer);
      timer = setTimeout(() => {
        reloading = reloading
          .then(async () => {
            if (controller.signal.aborted) {
              return;
            }

            const next = await create();

            watcher?.close();
            await pipeline?.close();
            pipeline = next.pipeline;
            await start();
          })
          .catch(errorReport);
      }, 100);
    });

    if (!json) {
      console.log(`Watching assets and ${initial.path}; press Ctrl+C to stop.`);
    }

    await new Promise<void>(settle => {
      const stop = (): void => {
        controller.abort();
        clearTimeout(timer);
        configurationWatcher.close();
        process.removeListener('SIGINT', stop);
        process.removeListener('SIGTERM', stop);
        settle();
      };

      process.once('SIGINT', stop);
      process.once('SIGTERM', stop);
    });

    await reloading;

    return 0;
  } catch (error: unknown) {
    if (error instanceof CliError) {
      throw error;
    }

    throw new CliError(error instanceof Error ? error.message : String(error), { cause: error });
  } finally {
    watcher?.close();
    await pipeline?.close();
  }
};

export const runAssetsInit = async (argv: readonly string[]): Promise<number> => {
  const args = parseArgs(
    argv,
    new Map([
      ['config', 'value'],
      ['root', 'value'],
      ['json', 'boolean'],
    ]),
  );

  if (args.positionals.length > 1) {
    throw new CliError('assets init accepts at most one project directory.');
  }

  const projectRoot = resolve(args.positionals[0] ?? '.');

  // Detect existing canonical configurations without evaluating project code.
  // An explicit --config intentionally selects a standalone destination.
  if (!args.options.has('config') && existsSync(projectRoot)) {
    const existing = readdirSync(projectRoot)
      .sort()
      .find(name => /^(?:exo\.config\.(?:ts|mts|js|mjs|json)|exopack\.config\.(?:ts|json))$/.test(name));

    if (existing !== undefined) {
      throw new CliError(`Project configuration already exists at "${resolve(projectRoot, existing)}".`, {
        hint: 'Edit its assets settings, or pass --config to intentionally create a separate standalone configuration.',
      });
    }
  }

  const path = resolve(projectRoot, text(args, 'config', 'exo.config.ts'));
  const root = text(args, 'root', './assets');
  const config = { assets: { root, pack: true } } as const;
  const code = path.endsWith('.json')
    ? `${JSON.stringify(config, null, 2)}\n`
    : `import { defineConfig } from '@codexo/exojs-build';\n\nexport default defineConfig(${JSON.stringify(config, null, 2)});\n`;
  let pipeline: AssetPipeline | undefined;

  try {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, code, { flag: 'wx' });
    await mkdir(resolve(dirname(path), root), { recursive: true });
    pipeline = new AssetPipeline(config, { projectRoot: dirname(path), formats: await loadAssetFormats(projectRoot) });
    const generated = pipeline.generateTypes();
    const declaration = resolve(projectRoot, existsSync(resolve(projectRoot, 'src')) ? 'src/exo-assets.d.ts' : 'exo-env.d.ts');
    const definitions = relative(dirname(declaration), resolve(dirname(path), '.exo/assets.d.ts')).replaceAll('\\', '/');

    if (!existsSync(declaration)) {
      await writeFile(declaration, `// Generated by @codexo/exojs-build.\n/// <reference path=${JSON.stringify(definitions)} />\n`, {
        flag: 'wx',
      });
    }

    console.log(
      flag(args, 'json')
        ? JSON.stringify({ config: path, declarations: declaration, ...generated })
        : `Created ${path} and asset definitions. Include ${declaration} in your TypeScript project. Run exo assets types --watch during development and exo assets pack for production.`,
    );

    return 0;
  } catch (error: unknown) {
    throw new CliError(`Cannot initialize assets: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
  } finally {
    await pipeline?.close();
  }
};
