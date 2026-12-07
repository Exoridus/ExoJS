import type { AssetImportFormat } from './contract.js';

/** The formats a file matches: the one providing its default export, and those contributing named exports. */
export interface FormatMatch {
  /** The claimed suffix, without a leading dot. */
  readonly suffix: string;
  readonly default: AssetImportFormat | undefined;
  readonly named: readonly AssetImportFormat[];
}

/** A validated set of import formats, resolving paths the way the runtime resolves bare paths. */
export interface FormatTable {
  readonly formats: readonly AssetImportFormat[];
  /** The formats claiming `path`'s longest claimed suffix, or `undefined` when none does. Query and fragment are ignored. */
  match(path: string): FormatMatch | undefined;
}

// Claiming one of these would reinterpret every ordinary module or data import.
const RESERVED_SUFFIXES = new Set(['cjs', 'css', 'cts', 'html', 'js', 'json', 'jsx', 'mjs', 'mts', 'svelte', 'ts', 'tsx', 'vue']);
const IDENTIFIER = /^[A-Za-z_$][\w$]*$/;

const normalize = (suffix: string): string => suffix.replace(/^\.+/, '').toLowerCase();

/**
 * Validates `formats` and indexes them by suffix.
 *
 * Throws when two formats claim one suffix for the default export, when two
 * contribute the same named export for one suffix, when an id repeats, or when
 * a format claims a bare module or data suffix such as `json`, which would
 * reinterpret every ordinary import of it. Compound suffixes (`quests.json`)
 * are how a format claims files of such a type.
 */
export const createFormatTable = (formats: readonly AssetImportFormat[]): FormatTable => {
  const defaults = new Map<string, AssetImportFormat>();
  const named = new Map<string, AssetImportFormat[]>();
  const ids = new Set<string>();

  for (const format of formats) {
    const label = `asset import format "${format.id}"`;

    if (typeof format.id !== 'string' || format.id === '') {
      throw new Error('An asset import format needs a non-empty id.');
    }

    if (ids.has(format.id)) {
      throw new Error(`The ${label} is listed twice.`);
    }

    ids.add(format.id);

    if (format.exportName !== undefined && (!IDENTIFIER.test(format.exportName) || format.exportName === 'default')) {
      throw new Error(`The ${label} names the export "${format.exportName}", which is not a valid named export.`);
    }

    for (const raw of format.extensions) {
      const suffix = normalize(raw);

      if (suffix === '' || RESERVED_SUFFIXES.has(suffix)) {
        throw new Error(
          `The ${label} claims ".${suffix}", which would reinterpret every ordinary import of such a file. Claim a compound suffix such as "${format.id}.${suffix || 'json'}".`,
        );
      }

      if (format.exportName === undefined) {
        const owner = defaults.get(suffix);

        if (owner !== undefined) {
          throw new Error(`The suffix ".${suffix}" is claimed by both "${owner.id}" and "${format.id}". Select one of them.`);
        }

        defaults.set(suffix, format);
      } else {
        const list = named.get(suffix) ?? [];
        const clash = list.find(other => other.exportName === format.exportName);

        if (clash !== undefined) {
          throw new Error(
            `The export "${format.exportName}" of ".${suffix}" files is contributed by both "${clash.id}" and "${format.id}".`,
          );
        }

        named.set(suffix, [...list, format]);
      }
    }
  }

  return {
    formats,
    match(path) {
      const [withoutQuery = ''] = path.split(/[?#]/, 1);
      const parts = (withoutQuery.replaceAll('\\', '/').split('/').pop() ?? '').split('.');
      let found: FormatMatch | undefined;

      for (let index = 1; index < parts.length && found === undefined; index++) {
        const suffix = parts.slice(index).join('.').toLowerCase();
        const own = defaults.get(suffix);
        const extra = named.get(suffix) ?? [];

        if (own !== undefined || extra.length > 0) {
          found = { suffix, default: own, named: extra };
        }
      }

      return found;
    },
  };
};
