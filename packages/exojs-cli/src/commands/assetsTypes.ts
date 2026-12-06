import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, watch as watchFileSystem, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, relative, resolve } from 'node:path';

import { flag, type OptionSpec, parseArgs, text } from '../args.js';
import { type AssetTypesProblem, generateAssetTypes } from '../assetTypes.js';
import { CliError } from '../CliError.js';

export const ASSETS_TYPES_USAGE = `Usage: exo assets types <asset-root> --out <file> [--check] [--watch]

Generate a TypeScript module that names what the authored asset files under
<asset-root> contain, with one typed descriptor per file to pass to load():

  *.tmj              Tiled map: tile, image and object layers, tilesets, and
                     each object type's properties
  *.ldtk             LDtk project: worlds, levels, layers, tilesets, and each
                     entity's fields
  *.aseprite.json    Aseprite JSON export: tags, layers and slices
  *.skeleton.json    Skeleton definition: bones, slots, skins, attachments,
                     constraints and animations
  <name>.json        Sound sprite sidecar beside <name>.ogg (or .mp3, .wav,
                     .m4a, .webm, .opus, .flac): sprite names

Descriptor sources are relative to <asset-root>, which should be the loader's
base path. Directories starting with "." and node_modules are skipped. The
module holds only types and plain descriptor objects, so importing it loads
nothing.

Options:
  --out <file>           The module to write. It is rewritten only when its
                         content changes.
  --check                Write nothing; exit 1 when <file> is missing or differs
                         from what would be generated. For CI.
  --watch                Regenerate whenever a file under <asset-root> changes,
                         until interrupted. Malformed files are reported and
                         the previous module is kept.`;

const OPTIONS: OptionSpec = new Map([
  ['out', 'value'],
  ['check', 'boolean'],
  ['watch', 'boolean'],
]);

/** Every file under `root`, root-relative with `/` separators, skipping dot-directories and node_modules. */
export const listAssetFiles = (root: string): string[] => {
  const files: string[] = [];

  const visit = (directory: string, prefix: string): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (!entry.name.startsWith('.') && entry.name !== 'node_modules') {
          visit(resolve(directory, entry.name), `${prefix}${entry.name}/`);
        }
      } else if (entry.isFile()) {
        files.push(`${prefix}${entry.name}`);
      }
    }
  };

  visit(root, '');

  return files;
};

/** The generated module for `root` as it would be written to `out`, plus every file that could not be typed. */
export const generateAssetTypesModule = (
  root: string,
  out: string,
): { readonly code: string; readonly problems: readonly AssetTypesProblem[] } => {
  // Relative to the module, so the header is the same on every machine and from every working directory.
  const label = relative(dirname(out), root).replaceAll('\\', '/') || '.';

  return generateAssetTypes({
    files: listAssetFiles(root),
    read: path => readFileSync(resolve(root, path), 'utf8'),
    rootLabel: isAbsolute(label) ? basename(root) : label,
  });
};

// A checkout with core.autocrlf turns the committed LF module into CRLF; that is not staleness.
const readExisting = (out: string): string | undefined =>
  existsSync(out) ? readFileSync(out, 'utf8').replaceAll('\r\n', '\n') : undefined;

const reportProblems = (problems: readonly AssetTypesProblem[]): void => {
  for (const problem of problems) {
    console.error(`${problem.path}: ${problem.reason}`);
  }
};

/**
 * Generate once and write `out` when its content changed.
 *
 * @returns The problems found; `out` is left untouched when there are any.
 */
const regenerate = (root: string, out: string): readonly AssetTypesProblem[] => {
  const { code, problems } = generateAssetTypesModule(root, out);

  if (problems.length > 0) {
    return problems;
  }

  if (readExisting(out) !== code) {
    try {
      mkdirSync(dirname(out), { recursive: true });
      writeFileSync(out, code);
    } catch (error: unknown) {
      throw new CliError(`cannot write "${out}"`, { hint: 'Check the path and its permissions.', cause: error });
    }

    console.log(`Wrote ${out}`);
  }

  return problems;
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
  /** Starts watching `root` recursively and calls `onChange` for every event. */
  readonly watch?: (root: string, onChange: () => void) => { close(): void };
  /** Quiet period after the last event before regenerating. Default 100 ms. */
  readonly debounceMs?: number;
}

/**
 * Generate `out` from `root`, then regenerate after every burst of file
 * changes under `root`. Problems are reported on stderr and keep the previous
 * module; they never stop the loop.
 */
export const watchAssetTypes = (root: string, out: string, options: AssetTypesWatchOptions = {}): AssetTypesWatcher => {
  const watch = options.watch ?? ((directory, onChange) => watchFileSystem(directory, { recursive: true }, onChange));
  const debounceMs = options.debounceMs ?? 100;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const run = (): void => {
    timer = undefined;

    try {
      reportProblems(regenerate(root, out));
    } catch (error: unknown) {
      // A burst can delete the root or race a write; report and keep watching.
      console.error(`exo: ${error instanceof Error ? error.message : String(error)}`);
    }
  };

  run();

  const watcher = watch(root, () => {
    clearTimeout(timer);
    timer = setTimeout(run, debounceMs);
  });

  return {
    regenerate: run,
    close: () => {
      clearTimeout(timer);
      timer = undefined;
      watcher.close();
    },
  };
};

/**
 * Generate typed asset descriptors, check them, or keep them current.
 *
 * @returns `0` on success; with `--watch`, once interrupted. Every failure is a
 * {@link CliError}, after the files that could not be typed are listed on stderr.
 */
export const runAssetsTypes = async (argv: readonly string[]): Promise<number> => {
  const args = parseArgs(argv, OPTIONS);
  const rootArg = args.positionals[0];
  const outArg = text(args, 'out', '');

  if (rootArg === undefined || outArg === '') {
    throw new CliError('an asset root and --out are required', { hint: 'Run `exo assets types <asset-root> --out <file>`.' });
  }

  if (flag(args, 'check') && flag(args, 'watch')) {
    throw new CliError('--check and --watch cannot be combined');
  }

  const root = resolve(rootArg);
  const out = resolve(outArg);

  if (!existsSync(root) || !statSync(root).isDirectory()) {
    throw new CliError(`asset root "${rootArg}" is not a directory`);
  }

  if (flag(args, 'watch')) {
    const watcher = watchAssetTypes(root, out);

    console.log(`Watching ${root} - press Ctrl+C to stop.`);

    return new Promise<number>(settle => {
      process.once('SIGINT', () => {
        watcher.close();
        settle(0);
      });
    });
  }

  if (flag(args, 'check')) {
    const { code, problems } = generateAssetTypesModule(root, out);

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
  }

  const problems = regenerate(root, out);

  reportProblems(problems);

  if (problems.length > 0) {
    throw new CliError(`${problems.length} asset file(s) could not be typed; "${outArg}" was not written`);
  }

  return 0;
};
