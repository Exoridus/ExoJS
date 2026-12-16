import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { posix, resolve } from 'node:path';

export const packageRoot = resolve(import.meta.dirname, '..');

export type AssetTypeName = 'texture' | 'json' | 'text' | 'binary' | 'sound' | 'music' | 'video' | 'font' | 'bmFont' | 'svg';

export interface ProvenanceRecord {
  readonly title: string;
  readonly author: string;
  readonly license: string;
  readonly licenseUrl: string;
  readonly source: string;
  readonly attribution?: string;
  readonly note?: string;
  readonly licenseFile?: string;
}

type OptionValue = string | number | boolean | { readonly $path: string } | { readonly colorSpace: 'none' | 'srgb' };

export interface CatalogEntry {
  readonly key: string;
  readonly type: AssetTypeName;
  readonly path: string;
  readonly category: string;
  readonly provenance: string;
  readonly title?: string;
  readonly description?: string;
  readonly preview?: string;
  readonly valueType?: 'SpritesheetData';
  readonly options?: Readonly<Record<string, OptionValue>>;
}

interface AssetProperties {
  readonly width?: number;
  readonly height?: number;
  readonly durationSeconds?: number;
  readonly video?: { readonly width?: number; readonly height?: number; readonly codec?: string };
  readonly [property: string]: unknown;
}

export interface CatalogSource {
  readonly sourceRoot: string;
  readonly provenance: Readonly<Record<string, ProvenanceRecord>>;
  readonly media: Readonly<Record<string, AssetProperties>>;
  readonly fileProvenance?: Readonly<Record<string, string>>;
  readonly entries: readonly CatalogEntry[];
  readonly blocked: ReadonlyArray<{ readonly path: string; readonly reason: string }>;
}

export interface ResolvedFile {
  readonly path: string;
  readonly bytes: number;
  readonly sha256: string;
  readonly role: 'entry' | 'transitive' | 'license' | 'preview';
  readonly provenance: string;
}

export interface ResolvedEntry extends CatalogEntry {
  readonly sha256: string;
  readonly bytes: number;
  readonly transitive: readonly string[];
}

export interface ResolvedCatalog {
  readonly source: CatalogSource;
  readonly sourceRoot: string;
  readonly entries: readonly ResolvedEntry[];
  readonly files: readonly ResolvedFile[];
}

const TYPES: ReadonlySet<string> = new Set(['texture', 'json', 'text', 'binary', 'sound', 'music', 'video', 'font', 'bmFont', 'svg']);
const PATH = /^(?:[\w.-]+\/)*[\w.-]+$/;
const KEY = /^[a-z][A-Za-z0-9]*$/;
const MEDIA_SUFFIX =
  /\.(png|jpe?g|webp|avif|gif|ktx2|svg|ogg|mp3|wav|m4a|mp4|webm|json|tmj|tsj|tj|tmx|tsx|tx|ldtk|ldtkl|fnt|ttf|otf|woff2?|vtt|srt)$/i;

export const sha256Of = (file: string): string => createHash('sha256').update(readFileSync(file)).digest('hex');

export const readCatalogSource = (): CatalogSource =>
  JSON.parse(readFileSync(resolve(packageRoot, 'catalog.json'), 'utf8')) as CatalogSource;

/**
 * Files an asset names relative to itself: tilesets and images of a Tiled or
 * LDtk map, external glTF resources, bitmap-font pages and JSON atlas images.
 */
const referencedFiles = (sourceRoot: string, path: string): string[] => {
  const absolute = resolve(sourceRoot, path);
  const directory = posix.dirname(path);
  const lower = path.toLowerCase();
  const names: string[] = [];

  if (/\.(tmj|tsj|tj|ldtk|ldtkl)$/.test(lower)) {
    const walk = (value: unknown): void => {
      if (typeof value === 'string') {
        if (MEDIA_SUFFIX.test(value)) {
          names.push(value);
        }
      } else if (Array.isArray(value)) {
        value.forEach(walk);
      } else if (value !== null && typeof value === 'object') {
        Object.values(value).forEach(walk);
      }
    };

    walk(JSON.parse(readFileSync(absolute, 'utf8')));
  } else if (lower.endsWith('.json')) {
    const document = JSON.parse(readFileSync(absolute, 'utf8')) as {
      meta?: { image?: string };
      frames?: unknown;
      format?: string;
      resources?: Record<string, { source?: string }>;
      effects?: Array<{ file: string }>;
    };

    if (document.frames && typeof document.meta?.image === 'string') {
      names.push(document.meta.image);
    }

    if (document.format === 'exojs.vfx') {
      names.push(...Object.values(document.resources ?? {}).flatMap(resource => (resource.source ? [resource.source] : [])));
    }

    if (lower.endsWith('/pixelfx-transitions.json')) {
      names.push(...(document.effects ?? []).map(effect => effect.file));
    }
  } else if (lower.endsWith('.gltf') || lower.endsWith('.glb')) {
    const bytes = readFileSync(absolute);
    const json = lower.endsWith('.glb') ? bytes.toString('utf8', 20, 20 + bytes.readUInt32LE(12)) : bytes.toString('utf8');
    const document = JSON.parse(json) as {
      readonly buffers?: ReadonlyArray<{ readonly uri?: string }>;
      readonly images?: ReadonlyArray<{ readonly uri?: string }>;
    };

    for (const resource of [...(document.buffers ?? []), ...(document.images ?? [])]) {
      if (resource.uri === undefined || resource.uri.startsWith('data:')) {
        continue;
      }

      if (/^(?:[a-z][a-z\d+.-]*:|\/)/i.test(resource.uri)) {
        throw new Error(`${path}: packaged glTF dependencies must use local relative URIs.`);
      }

      names.push(decodeURIComponent(resource.uri.split(/[?#]/)[0] ?? ''));
    }
  } else if (/\.(fnt|tsx|tx|tmx)$/.test(lower)) {
    const text = readFileSync(absolute, 'utf8');

    for (const match of text.matchAll(/(?:file|source)="([^"]+)"/g)) {
      names.push(match[1]!);
    }
  }

  return names.map(name => {
    if (name.startsWith('/') || /^[a-z][a-z\d+.-]*:/i.test(name) || name.includes('\\')) {
      throw new Error(`${path}: dependencies must use local relative paths: ${name}`);
    }

    return posix.normalize(posix.join(directory, name));
  });
};

/** Validates the authored catalog and resolves its file sets. Throws listing every problem found. */
export const resolveCatalog = (source: CatalogSource = readCatalogSource()): ResolvedCatalog => {
  const sourceRoot = resolve(packageRoot, source.sourceRoot);
  const problems: string[] = [];
  const seenKeys = new Set<string>();
  const seenPaths = new Map<string, string>();
  const blocked = new Set(source.blocked.map(item => item.path));
  const files = new Map<string, ResolvedFile>();

  const confined = (path: string): boolean => PATH.test(path) && !path.split('/').some(part => part === '.' || part === '..');

  const validatePath = (path: string): boolean => {
    if (!confined(path) || blocked.has(path)) {
      problems.push(`${path}: invalid or blocked catalog path`);

      return false;
    }

    return true;
  };

  const addFile = (path: string, role: ResolvedFile['role'], provenance: string): void => {
    if (files.has(path) || !validatePath(path)) {
      return;
    }

    const absolute = resolve(sourceRoot, path);

    if (!existsSync(absolute)) {
      problems.push(`${path}: file does not exist under ${source.sourceRoot}`);

      return;
    }

    const sha256 = sha256Of(absolute);
    files.set(path, {
      path,
      bytes: statSync(absolute).size,
      sha256,
      role,
      provenance,
    });
  };

  const entries: ResolvedEntry[] = [];

  for (const entry of source.entries) {
    const key = `${entry.category}.${entry.key}`;

    if (!KEY.test(entry.key) || !KEY.test(entry.category)) {
      problems.push(`${entry.key}: keys are lower camelCase identifiers`);
    }

    if (seenKeys.has(key)) {
      problems.push(`${entry.key}: duplicate key`);
    }

    seenKeys.add(key);

    if (!TYPES.has(entry.type)) {
      problems.push(`${entry.key}: unknown type "${entry.type}"`);
    }

    if (blocked.has(entry.path)) {
      problems.push(`${entry.key}: ${entry.path} is blocked from publication`);
    }

    const previous = seenPaths.get(entry.path);

    if (previous !== undefined) {
      problems.push(`${entry.key}: ${entry.path} is already published as ${previous}`);
    }

    seenPaths.set(entry.path, entry.key);

    const provenance = source.provenance[entry.provenance];

    if (provenance === undefined) {
      problems.push(`${entry.key}: unknown provenance "${entry.provenance}"`);
      continue;
    }

    addFile(entry.path, 'entry', entry.provenance);

    if (entry.preview !== undefined) {
      addFile(entry.preview, 'preview', source.fileProvenance?.[entry.preview] ?? entry.provenance);
    }

    const entryFile = files.get(entry.path);

    if (entryFile === undefined) {
      continue;
    }

    const transitive: string[] = [];
    const pending = [
      entry.path,
      ...Object.values(entry.options ?? {}).flatMap(value => (typeof value === 'object' && '$path' in value ? [value.$path] : [])),
    ];
    const visited = new Set<string>();

    while (pending.length > 0) {
      const next = pending.shift()!;

      if (visited.has(next) || !validatePath(next)) {
        continue;
      }

      visited.add(next);

      if (next !== entry.path) {
        transitive.push(next);

        if (blocked.has(next)) {
          problems.push(`${entry.key}: depends on blocked ${next}`);
        }

        const owner = source.fileProvenance?.[next] ?? entry.provenance;
        addFile(next, 'transitive', owner);
      }

      if (existsSync(resolve(sourceRoot, next))) {
        pending.push(...referencedFiles(sourceRoot, next));
      }
    }

    const resolvedEntryFile = files.get(entry.path)!;
    entries.push({ ...entry, sha256: resolvedEntryFile.sha256, bytes: resolvedEntryFile.bytes, transitive });
  }

  for (const [path, provenance] of Object.entries(source.fileProvenance ?? {})) {
    if (!files.has(path)) {
      problems.push(`${path}: provenance override does not name a published file`);
    }

    if (source.provenance[provenance] === undefined) {
      problems.push(`${path}: unknown provenance "${provenance}"`);
    }
  }

  const provenanceUsed = new Set([...files.values()].map(file => file.provenance));

  for (const id of provenanceUsed) {
    const licenseFile = source.provenance[id]?.licenseFile;

    if (licenseFile !== undefined) {
      addFile(licenseFile, 'license', id);
    }
  }

  for (const id of Object.keys(source.provenance)) {
    if (!provenanceUsed.has(id)) {
      problems.push(`provenance "${id}" is not used by any entry`);
    }
  }

  for (const path of Object.keys(source.media)) {
    if (!files.has(path)) {
      problems.push(`media metadata for ${path}, which no entry publishes`);
    }
  }

  if (problems.length > 0) {
    throw new Error(`catalog.json is invalid:\n  ${problems.join('\n  ')}`);
  }

  return {
    source,
    sourceRoot,
    entries,
    files: [...files.values()].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)),
  };
};

export const bytesOf = (files: readonly ResolvedFile[]): number => files.reduce((sum, file) => sum + file.bytes, 0);
