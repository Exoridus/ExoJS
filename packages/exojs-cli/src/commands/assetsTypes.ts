import { existsSync, mkdirSync, readFileSync, statSync, watch as watchFileSystem, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, dirname, isAbsolute, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import {
  type AssetImportFormat,
  type AssetModuleResult,
  type AssetProblem,
  generateAssetModule,
  listAssetFiles,
  nodeAssetFileSystem,
  spatialAssetImports,
  syncAssetDeclarations,
} from '@codexo/exojs-build';

import { flag, type OptionSpec, parseArgs, text } from '../args.js';
import { CliError } from '../CliError.js';

export const ASSETS_TYPES_USAGE = `Usage: exo assets types <asset-root> (--out <file> | --declarations)
                       [--formats <module>] [--check] [--watch]

Type the authored asset files under <asset-root> by their content, through the
asset formats of the installed ExoJS packages:

  *.tmj              Tiled map (@codexo/exojs-tiled): tile, image and object
                     layers, tilesets, and each object type's properties
  *.ldtk             LDtk project (@codexo/exojs/ldtk): worlds, levels, layers,
                     tilesets, and each entity's fields; eager map and, as
                     "project", the streaming project
  *.aseprite.json    Aseprite JSON export (@codexo/exojs/aseprite): tags, layers
                     and slices
  *.skeleton.json    Skeleton definition: bones, slots, skins, attachments,
                     constraints and animations
  *.sprites.json     Sound sprite sheet beside <name>.ogg (or .mp3, .wav, .m4a,
                     .aac): sprite names
  *.spritesheet.json Sprite sheet (TexturePacker-style, hash or array): frame
                     and animation names

Descriptor sources are relative to <asset-root>, which should be the loader's
base path. Directories starting with "." and node_modules are skipped. Nothing
here loads an asset.

Options:
  --out <file>           Write one module of schema types and typed descriptor
                         constants, for projects without @codexo/exojs-build's
                         typed imports. Rewritten only when its content changes.
  --declarations         Write the declaration beside each asset that typed
                         imports (\`import world from './world.tmj'\`) resolve
                         to, and remove generated declarations of removed
                         assets. Run it before \`tsc\` when the bundler has not.
  --formats <module>     A module whose default export is the list of asset
                         import formats to use instead of the installed ones,
                         such as the list a Vite config passes to exojs().
  --check                Write nothing; exit 1 when the output is missing or
                         differs from what would be generated. For CI.
  --watch                Regenerate whenever an asset or a file it references
                         changes, until interrupted. Malformed files are
                         reported and the previous output is kept.`;

const OPTIONS: OptionSpec = new Map([
  ['out', 'value'],
  ['declarations', 'boolean'],
  ['formats', 'value'],
  ['check', 'boolean'],
  ['watch', 'boolean'],
]);

/** The format entries of the installed ExoJS packages and the import formats each exports. */
const BUILT_IN_FORMATS: ReadonlyArray<readonly [module: string, exports: readonly string[]]> = [
  ['@codexo/exojs/assets/formats', ['soundSpritesImport', 'spritesheetImport']],
  ['@codexo/exojs/assets/formats', ['skeletonImport']],
  [
    '@codexo/exojs/assets/formats',
    [
      'midiFileImport',
      'audioInstrumentImport',
      'audioInstrumentBankImport',
      'sfzInstrumentImport',
      'musicalSequenceImport',
      'audioTimelineImport',
      'beatMapImport',
    ],
  ],
  ['@codexo/exojs/assets/formats', ['visualEffectImport']],
  ['@codexo/exojs-tiled/formats', ['tileMapImport', 'tileMapXmlImport']],
  ['@codexo/exojs/aseprite/formats', ['asepriteSheetImport', 'asepriteBinaryImport']],
  ['@codexo/exojs/ldtk/formats', ['ldtkMapImport', 'ldtkProjectImport']],
];

const isFormat = (value: unknown): value is AssetImportFormat =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as AssetImportFormat).id === 'string' &&
  Array.isArray((value as AssetImportFormat).extensions);

/**
 * The asset import formats for a project: the default export of `formatsModule`
 * when given, else every built-in format whose package the project at
 * `projectRoot` has installed.
 */
export const loadAssetFormats = async (projectRoot: string, formatsModule?: string): Promise<AssetImportFormat[]> => {
  if (formatsModule !== undefined) {
    const path = resolve(projectRoot, formatsModule);
    const loaded = (await import(pathToFileURL(path).href)) as { readonly default?: unknown };

    if (!Array.isArray(loaded.default) || !loaded.default.every(isFormat)) {
      throw new CliError(`"${formatsModule}" has no default export listing asset import formats`, {
        hint: 'Export the list your bundler config passes to exojs({ assetTypes }) as the default export.',
      });
    }

    return loaded.default;
  }

  const require = createRequire(resolve(projectRoot, 'package.json'));
  const formats: AssetImportFormat[] = [];

  for (const [module, names] of BUILT_IN_FORMATS) {
    let path: string;

    try {
      path = require.resolve(module);
    } catch {
      continue;
    }

    const loaded = (await import(pathToFileURL(path).href)) as Readonly<Record<string, unknown>>;

    for (const name of names) {
      const format = loaded[name];

      if (isFormat(format)) {
        formats.push(format);
      }
    }
  }

  try {
    // Resolution only: spatial runtime modules need a browser, while these
    // structural definitions import no renderer or application in Node.
    require.resolve('@codexo/exojs/rendering/3d');
    formats.push(...spatialAssetImports);
  } catch {
    // Optional native spatial runtime is not installed in this project.
  }

  return formats;
};

/** The generated module for `root` as it would be written to `out`, plus every file that could not be typed. */
export const generateAssetTypesModule = (root: string, out: string, formats: readonly AssetImportFormat[]): AssetModuleResult => {
  // Relative to the module, so the header is the same on every machine and from every working directory.
  const label = relative(dirname(out), root).replaceAll('\\', '/') || '.';

  return generateAssetModule({
    files: listAssetFiles(root),
    formats,
    fileSystem: nodeAssetFileSystem(root),
    rootLabel: isAbsolute(label) ? basename(root) : label,
  });
};

// A checkout with core.autocrlf turns the committed LF module into CRLF; that is not staleness.
const readExisting = (out: string): string | undefined =>
  existsSync(out) ? readFileSync(out, 'utf8').replaceAll('\r\n', '\n') : undefined;

const reportProblems = (problems: readonly AssetProblem[]): void => {
  for (const problem of problems) {
    console.error(`${problem.path}: ${problem.reason}`);
  }
};

/** What one generation pass did. */
interface GenerationResult {
  readonly problems: readonly AssetProblem[];
  /** Absolute paths of files outside the listed assets that the output depends on. */
  readonly dependencies: readonly string[];
}

type Target = { readonly kind: 'module'; readonly out: string } | { readonly kind: 'declarations' };

/** Generate once and write what changed. A module is left untouched while there are problems. */
const regenerate = (root: string, target: Target, formats: readonly AssetImportFormat[]): GenerationResult => {
  if (target.kind === 'declarations') {
    const report = syncAssetDeclarations(root, formats);

    for (const path of report.changed) {
      console.log(`Wrote ${path}`);
    }

    for (const path of report.orphaned) {
      console.log(`Removed ${path}`);
    }

    return { problems: report.problems, dependencies: report.dependencies.map(path => resolve(root, path)) };
  }

  const { code, problems, dependencies } = generateAssetTypesModule(root, target.out, formats);
  const absoluteDependencies = dependencies.map(path => resolve(root, path));

  if (problems.length > 0) {
    return { problems, dependencies: absoluteDependencies };
  }

  if (readExisting(target.out) !== code) {
    try {
      mkdirSync(dirname(target.out), { recursive: true });
      writeFileSync(target.out, code);
    } catch (error: unknown) {
      throw new CliError(`cannot write "${target.out}"`, { hint: 'Check the path and its permissions.', cause: error });
    }

    console.log(`Wrote ${target.out}`);
  }

  return { problems, dependencies: absoluteDependencies };
};

/** A started {@link watchAssetTypes} loop. */
export interface AssetTypesWatcher {
  /** Regenerate now, as a change event would after the debounce. */
  regenerate(): void;
  /** Stop watching and drop a pending regeneration. */
  close(): void;
}

/** Seams for {@link watchAssetTypes}; the defaults watch the real file system. */
export interface AssetTypesWatchOptions {
  /** Starts watching a directory (recursively for the root) and calls `onChange` for every event. */
  readonly watch?: (directory: string, recursive: boolean, onChange: (file: string | null) => void) => { close(): void };
  /** Quiet period after the last event before regenerating. Default 100 ms. */
  readonly debounceMs?: number;
  /** Write declarations beside the assets instead of the module `out`. */
  readonly declarations?: boolean;
}

/**
 * Generate from `root`, then regenerate after every burst of changes under
 * `root` or to a file the output depends on outside it, such as an external
 * tileset. Problems are reported on stderr and keep the previous output; they
 * never stop the loop.
 */
export const watchAssetTypes = (
  root: string,
  out: string,
  formats: readonly AssetImportFormat[],
  options: AssetTypesWatchOptions = {},
): AssetTypesWatcher => {
  const watch =
    options.watch ??
    ((directory, recursive, onChange) =>
      watchFileSystem(directory, { recursive }, (_event, file) => onChange(file === null ? null : resolve(directory, file))));
  const debounceMs = options.debounceMs ?? 100;
  const target: Target = options.declarations === true ? { kind: 'declarations' } : { kind: 'module', out };
  const external = new Map<string, { close(): void }>();
  let dependencies = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | undefined;

  const schedule = (): void => {
    clearTimeout(timer);
    timer = setTimeout(run, debounceMs);
  };

  // Directories outside the root are watched only for the files the output depends on.
  const watchDependencies = (): void => {
    const outside = (path: string): boolean => {
      const fromRoot = relative(root, path);

      return fromRoot.startsWith('..') || isAbsolute(fromRoot);
    };

    const directories = new Set([...dependencies].filter(outside).map(path => dirname(path)));

    for (const [directory, handle] of external) {
      if (!directories.has(directory)) {
        handle.close();
        external.delete(directory);
      }
    }

    for (const directory of directories) {
      if (!external.has(directory) && existsSync(directory)) {
        external.set(
          directory,
          watch(directory, false, file => {
            if (file === null || dependencies.has(resolve(file))) {
              schedule();
            }
          }),
        );
      }
    }
  };

  const run = (): void => {
    timer = undefined;

    try {
      const result = regenerate(root, target, formats);

      dependencies = new Set(result.dependencies);
      reportProblems(result.problems);
      watchDependencies();
    } catch (error: unknown) {
      // A burst can delete the root or race a write; report and keep watching.
      console.error(`exo: ${error instanceof Error ? error.message : String(error)}`);
    }
  };

  run();

  const watcher = watch(root, true, schedule);

  return {
    regenerate: run,
    close: () => {
      clearTimeout(timer);
      timer = undefined;
      watcher.close();

      for (const handle of external.values()) {
        handle.close();
      }

      external.clear();
    },
  };
};

/** Seams for {@link runAssetsTypes}. */
export interface AssetsTypesRunOptions {
  /** Supplies the formats instead of loading them from the project. */
  readonly loadFormats?: (projectRoot: string, formatsModule: string | undefined) => Promise<readonly AssetImportFormat[]>;
}

/**
 * Generate typed asset descriptors or declarations, check them, or keep them current.
 *
 * @returns `0` on success; with `--watch`, once interrupted. Every failure is a
 * {@link CliError}, after the files that could not be typed are listed on stderr.
 */
export const runAssetsTypes = async (argv: readonly string[], options: AssetsTypesRunOptions = {}): Promise<number> => {
  const args = parseArgs(argv, OPTIONS);
  const rootArg = args.positionals[0];
  const outArg = text(args, 'out', '');
  const declarations = flag(args, 'declarations');

  if (rootArg === undefined || (outArg === '') === !declarations) {
    throw new CliError('an asset root and exactly one of --out and --declarations are required', {
      hint: 'Run `exo assets types <asset-root> --out <file>` or `exo assets types <asset-root> --declarations`.',
    });
  }

  if (flag(args, 'check') && flag(args, 'watch')) {
    throw new CliError('--check and --watch cannot be combined');
  }

  const root = resolve(rootArg);
  const out = resolve(outArg === '' ? '.' : outArg);

  if (!existsSync(root) || !statSync(root).isDirectory()) {
    throw new CliError(`asset root "${rootArg}" is not a directory`);
  }

  const formatsArg = text(args, 'formats', '');
  const formats = await (options.loadFormats ?? loadAssetFormats)(process.cwd(), formatsArg === '' ? undefined : formatsArg);

  if (formats.length === 0) {
    throw new CliError('no asset import formats are installed', {
      hint: 'Install an ExoJS format package such as @codexo/exojs-tiled, or pass --formats <module>.',
    });
  }

  if (flag(args, 'watch')) {
    const watcher = watchAssetTypes(root, out, formats, { declarations });

    console.log(`Watching ${root} - press Ctrl+C to stop.`);

    return new Promise<number>(settle => {
      process.once('SIGINT', () => {
        watcher.close();
        settle(0);
      });
    });
  }

  if (flag(args, 'check')) {
    return checkAssetTypes(root, rootArg, declarations ? undefined : { out, outArg }, formats);
  }

  const { problems } = regenerate(root, declarations ? { kind: 'declarations' } : { kind: 'module', out }, formats);

  reportProblems(problems);

  if (problems.length > 0) {
    throw new CliError(
      declarations
        ? `${problems.length} asset file(s) could not be typed; their previous declarations were kept`
        : `${problems.length} asset file(s) could not be typed; "${outArg}" was not written`,
    );
  }

  return 0;
};

/** `--check`: compare without writing; throws a {@link CliError} when anything is stale or cannot be typed. */
const checkAssetTypes = (
  root: string,
  rootArg: string,
  module: { readonly out: string; readonly outArg: string } | undefined,
  formats: readonly AssetImportFormat[],
): number => {
  if (module === undefined) {
    const report = syncAssetDeclarations(root, formats, true);

    reportProblems(report.problems);

    const stale = [...report.changed, ...report.orphaned];

    if (report.problems.length > 0 || stale.length > 0) {
      throw new CliError(
        report.problems.length > 0
          ? `${report.problems.length} asset file(s) could not be typed`
          : `asset declarations are stale: ${stale.join(', ')}`,
        { hint: `Run \`exo assets types ${rootArg} --declarations\` and commit the result.` },
      );
    }

    console.log('Asset declarations are up to date');

    return 0;
  }

  const { out, outArg } = module;
  const { code, problems } = generateAssetTypesModule(root, out, formats);

  reportProblems(problems);

  if (problems.length > 0) {
    throw new CliError(`${problems.length} asset file(s) could not be typed`);
  }

  const existing = readExisting(out);

  if (existing !== code) {
    throw new CliError(existing === undefined ? `"${outArg}" is missing` : `"${outArg}" is stale`, {
      hint: `Run \`exo assets types ${rootArg} --out ${outArg}\` and commit the result.`,
    });
  }

  console.log(`${outArg} is up to date`);

  return 0;
};
