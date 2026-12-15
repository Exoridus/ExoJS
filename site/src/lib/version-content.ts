/** Portable content contract. Executable applications keep their own origin and base. */
export const VERSION_CONTENT_ROOT = '/ExoJS/_versions/';
export type ResourceKind = 'api' | 'guide' | 'snippet' | 'example' | 'asset' | 'media' | 'catalog' | 'search' | 'application';

export interface ResourceRef {
  path: string;
  kind: ResourceKind;
  sha256: string;
  size: number;
}

export interface VersionEntry {
  id: string;
  sourceSha: string;
  packageVersion: string;
  /** Source-only snapshots have no executable application route. */
  applicationBase: string | null;
  manifest: string;
}

export interface VersionContentManifest extends Omit<VersionEntry, 'manifest'> {
  schemaVersion: 1;
  profile: 'source' | 'reader' | 'application';
  resources: ResourceRef[];
}

export interface VersionRegistry {
  schemaVersion: 1;
  stable: string | null;
  next: string | null;
  versions: VersionEntry[];
}

export const SHA256 = /^[a-f0-9]{64}$/;
const SHA = /^[a-f0-9]{40}$/;
const VERSION = /^\d+\.\d+\.\d+(?:-[\w.-]+)?$/;
const ID = /^(?:v\d+\.\d+\.\d+(?:-[\w.-]+)?|next-[a-f0-9]{40}|pr-[1-9]\d*-[a-f0-9]{40})$/;
const KINDS: ReadonlySet<string> = new Set(['api', 'guide', 'snippet', 'example', 'asset', 'media', 'catalog', 'search', 'application']);
// Reject drive/stream separators, backslashes, controls and ambiguous segments.
// eslint-disable-next-line no-control-regex
const BAD_PATH = /[\u0000-\u001F\u007F\\:]/;

export const isVersionId = (id: string): boolean => ID.test(id);
export const isResourcePath = (path: string): boolean =>
  path.length > 0 && path.length <= 2048 && !BAD_PATH.test(path) && path.split('/').every(part => part && part !== '.' && part !== '..');

const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

const identity = (value: Record<string, unknown>): boolean => {
  const { id, sourceSha, packageVersion, applicationBase } = value;

  if (
    typeof id !== 'string' ||
    !ID.test(id) ||
    typeof sourceSha !== 'string' ||
    !SHA.test(sourceSha) ||
    typeof packageVersion !== 'string' ||
    !VERSION.test(packageVersion)
  ) {
    return false;
  }

  if (id.startsWith('v')) {
    return id === `v${packageVersion}` && (applicationBase === null || applicationBase === `/ExoJS/${id}/`);
  }

  if (!id.endsWith(`-${sourceSha}`)) {
    return false;
  }

  return (
    applicationBase === null ||
    (id.startsWith('next-') ? applicationBase === '/ExoJS/next/' : applicationBase === `/ExoJS/pr/${id.split('-')[1]}/${sourceSha}/`)
  );
};

export const parseVersionManifest = (value: unknown): VersionContentManifest => {
  if (
    !record(value) ||
    value.schemaVersion !== 1 ||
    !identity(value) ||
    !['source', 'reader', 'application'].includes(String(value.profile)) ||
    !Array.isArray(value.resources)
  ) {
    throw new Error('Invalid version content manifest');
  }

  let previous = '';

  for (const ref of value.resources) {
    if (
      !record(ref) ||
      typeof ref.path !== 'string' ||
      !isResourcePath(ref.path) ||
      ref.path <= previous ||
      typeof ref.kind !== 'string' ||
      !KINDS.has(ref.kind) ||
      typeof ref.sha256 !== 'string' ||
      !SHA256.test(ref.sha256) ||
      typeof ref.size !== 'number' ||
      !Number.isSafeInteger(ref.size) ||
      ref.size < 0
    ) {
      throw new Error('Invalid or duplicate resource reference');
    }

    previous = ref.path;
  }

  return value as unknown as VersionContentManifest;
};

export const parseVersionRegistry = (value: unknown): VersionRegistry => {
  if (!record(value) || value.schemaVersion !== 1 || !Array.isArray(value.versions)) {
    throw new Error('Invalid version registry');
  }

  const ids = new Set<string>();

  for (const entry of value.versions) {
    if (
      !record(entry) ||
      !identity(entry) ||
      typeof entry.manifest !== 'string' ||
      !SHA256.test(entry.manifest) ||
      ids.has(entry.id as string)
    ) {
      throw new Error('Invalid or duplicate version entry');
    }

    ids.add(entry.id as string);
  }

  const versions = value.versions as VersionEntry[];

  if (
    !(value.stable === null || versions.some(entry => entry.id === value.stable && entry.id.startsWith('v'))) ||
    !(value.next === null || versions.some(entry => entry.id === value.next && entry.id.startsWith('next-')))
  ) {
    throw new Error('Invalid version alias');
  }

  return value as unknown as VersionRegistry;
};

/** Unknown explicit versions stay unknown, never fall back to current. */
export const resolveVersion = (registry: VersionRegistry, requested: string): VersionEntry | null => {
  let id: string | null = requested;

  if (requested === 'latest' || requested === 'stable') {
    id = registry.stable;
  } else if (requested === 'next') {
    id = registry.next;
  }

  return registry.versions.find(entry => entry.id === id) ?? null;
};

export const resourceBlobPath = (hash: string): string => {
  if (!SHA256.test(hash)) {
    throw new Error('Invalid content digest');
  }

  return `blobs/${hash.slice(0, 2)}/${hash}`;
};

export const resolveVersionResource = (manifest: VersionContentManifest, path: string): ResourceRef | null =>
  manifest.resources.find(ref => ref.path === path) ?? null;

/** A version change to another application is normal navigation, not a runtime swap. */
export const versionNavigationHref = (
  entry: VersionEntry,
  currentBase: string,
  pathname: string,
  search = '',
  hash = '',
): string | null => {
  if (!entry.applicationBase || !identity(entry as unknown as Record<string, unknown>) || !pathname.startsWith(currentBase)) {
    return null;
  }

  const suffix = pathname.slice(currentBase.length);

  if (suffix && !/^(?:en|de)(?:\/|$)/.test(suffix)) {
    return null;
  }

  return entry.applicationBase + suffix + search + hash;
};

export type SearchKind = 'api' | 'guide' | 'example' | 'tool' | 'blog';
export interface VersionSearchRecord {
  id: string;
  kind: SearchKind;
  title: string;
  text: string;
  route: string;
}

export interface VersionSearchHit extends VersionSearchRecord {
  versions: string[];
  available: boolean;
}

/** Group revisions, not just logical IDs: changed signatures/descriptions do not inherit old availability. */
export const searchVersionRecords = (
  indexes: ReadonlyMap<string, readonly VersionSearchRecord[]>,
  selected: string,
  query: string,
  scope: 'selected' | 'all' = 'selected',
): VersionSearchHit[] => {
  const terms = query.toLowerCase().trim().split(/\s+/).filter(Boolean);

  if (terms.length === 0) {
    return [];
  }

  const hits = new Map<string, VersionSearchHit>();

  for (const [version, entries] of indexes) {
    if (scope === 'selected' && version !== selected) {
      continue;
    }

    for (const entry of entries) {
      if (!terms.every(term => `${entry.title} ${entry.text}`.toLowerCase().includes(term))) {
        continue;
      }

      const key = JSON.stringify([entry.id, entry.kind, entry.title, entry.text, entry.route]);
      const existing = hits.get(key);

      if (existing) {
        existing.versions.push(version);
        existing.available ||= version === selected;
      } else {
        hits.set(key, { ...entry, versions: [version], available: version === selected });
      }
    }
  }

  return [...hits.values()].sort((a, b) => Number(b.available) - Number(a.available) || a.title.localeCompare(b.title));
};
