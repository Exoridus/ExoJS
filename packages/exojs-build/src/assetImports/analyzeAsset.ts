import type { AssetAnalysis, AssetAnalysisContext, AssetImportFormat, AssetSchemaType } from './contract.js';
import type { FormatTable } from './formatTable.js';

/** Root-relative file access for analysis; paths use `/` and may climb above the root. */
export interface AssetFileSystem {
  /** Reads a file as UTF-8 text. Throws when it cannot. */
  read(path: string): string;
  /** Required only for formats that analyze binary files. */
  bytes?(path: string): Uint8Array;
  exists(path: string): boolean;
}

/** A file that could not be described, reported as `<path>: <reason>`. */
export interface AssetProblem {
  readonly path: string;
  readonly reason: string;
}

/** One descriptor a file contributes: the default export, or a named one. */
export interface AssetDescriptorEntry {
  readonly format: AssetImportFormat;
  /** `undefined` for the default export. */
  readonly exportName: string | undefined;
  /** Root-relative descriptor source. */
  readonly source: string;
  /** Further string fields of the descriptor. */
  readonly options: Readonly<Record<string, string>>;
  /** The analyzed schema, when the format analyzes content and declares a resource type. */
  readonly schema: AssetSchemaType | undefined;
}

/** Everything a file contributes, and every other file its description read. */
export interface AssetDescription {
  readonly path: string;
  /** The path without the claimed suffix. */
  readonly stem: string;
  readonly entries: readonly AssetDescriptorEntry[];
  /** Root-relative files read while describing it, besides itself. */
  readonly dependencies: readonly string[];
}

class AssetFormatProblem extends Error {}

const dirname = (path: string): string => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '');

/** Resolves `reference` against the directory of `from`, both root-relative. May climb above the root. */
export const resolveAssetPath = (from: string, reference: string): string => {
  const parts = dirname(from) === '' ? [] : dirname(from).split('/');

  for (const segment of reference.replaceAll('\\', '/').split('/')) {
    if (segment === '' || segment === '.') {
      continue;
    }

    if (segment === '..' && parts.length > 0 && parts.at(-1) !== '..') {
      parts.pop();
    } else {
      parts.push(segment);
    }
  }

  return parts.join('/');
};

const analyze = (
  analyzer: NonNullable<AssetImportFormat['analyze']>,
  path: string,
  files: AssetFileSystem,
  dependencies: Set<string>,
): AssetAnalysis => {
  const fail = (reason: string): never => {
    throw new AssetFormatProblem(reason);
  };

  const read = (target: string): string => {
    if (target !== path) {
      dependencies.add(target);
    }

    return files.read(target);
  };

  const context: AssetAnalysisContext = {
    path,
    read,
    bytes(target = path) {
      if (target !== path) {
        dependencies.add(target);
      }

      return files.bytes?.(target) ?? fail('the asset file system does not support binary reads');
    },
    exists: target => files.exists(target),
    resolve: reference => resolveAssetPath(path, reference),
    json(target = path) {
      const text = read(target);

      try {
        return JSON.parse(text) as unknown;
      } catch (error: unknown) {
        return fail(
          `${target === path ? '' : `"${target}" is `}not valid JSON (${error instanceof Error ? error.message : String(error)})`,
        );
      }
    },
    fail,
  };

  return analyzer(context);
};

/**
 * Describes one file through the formats that claim it, or returns
 * `undefined` when none does. A format that analyzes content is run once per
 * file; a malformed file is reported as a problem rather than thrown.
 */
export const describeAsset = (table: FormatTable, path: string, files: AssetFileSystem): AssetDescription | AssetProblem | undefined => {
  const match = table.match(path);

  if (match === undefined) {
    return undefined;
  }

  const dependencies = new Set<string>();
  const entries: AssetDescriptorEntry[] = [];
  const formats = [...(match.default === undefined ? [] : [match.default]), ...match.named];

  try {
    for (const format of formats) {
      const analysis = format.analyze === undefined ? undefined : analyze(format.analyze, path, files, dependencies);

      entries.push({
        format,
        exportName: format.exportName,
        source: analysis?.source ?? path,
        options: analysis?.options ?? {},
        schema: format.resource === undefined ? undefined : analysis?.schema,
      });
    }
  } catch (error: unknown) {
    const reason =
      error instanceof AssetFormatProblem ? error.message : `cannot be read (${error instanceof Error ? error.message : String(error)})`;

    return { path, reason };
  }

  return { path, stem: path.slice(0, -(match.suffix.length + 1)), entries, dependencies: [...dependencies].sort() };
};

/** Whether a {@link describeAsset} result is a problem. */
export const isAssetProblem = (value: AssetDescription | AssetProblem): value is AssetProblem => 'reason' in value;
