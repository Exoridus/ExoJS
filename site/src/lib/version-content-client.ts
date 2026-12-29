import {
  parseVersionManifest,
  parseVersionRegistry,
  parseVersionSearchIndex,
  resolveVersion,
  resolveVersionResource,
  resourceBlobPath,
  searchVersionRecords,
  VERSION_CONTENT_ROOT,
  type VersionContentManifest,
  type VersionEntry,
  type VersionRegistry,
  type VersionSearchHit,
  type VersionSearchRecord,
  type VersionSearchScope,
} from './version-content';

/** Fetch only from the chosen store; no latest-version fallback, npm fetch or arbitrary manifest URLs. */
export class VersionContentClient {
  private registryPromise: Promise<VersionRegistry> | null = null;
  private readonly indexes = new Map<string, Promise<VersionSearchRecord[]>>();
  private readonly manifests = new Map<string, Promise<VersionContentManifest>>();

  constructor(
    private readonly root = VERSION_CONTENT_ROOT,
    private readonly request: typeof fetch = (input, init) => fetch(input, init),
  ) {}

  async registry(): Promise<VersionRegistry> {
    this.registryPromise ??= this.request(`${this.root}registry.json`)
      .then(async response => {
        if (!response.ok) {
          throw new Error(`Version registry unavailable (${response.status})`);
        }

        return parseVersionRegistry(await response.json());
      })
      .catch(error => {
        this.registryPromise = null;

        throw error;
      });

    return this.registryPromise;
  }

  private async blob(hash: string, size?: number): Promise<ArrayBuffer> {
    const response = await this.request(this.root + resourceBlobPath(hash));

    if (!response.ok) {
      throw new Error(`Version resource unavailable (${response.status})`);
    }

    const bytes = await response.arrayBuffer();

    return this.verify(bytes, hash, size);
  }

  private async verify(bytes: ArrayBuffer, hash: string, size?: number): Promise<ArrayBuffer> {
    const actual = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), value =>
      value.toString(16).padStart(2, '0'),
    ).join('');

    if ((size !== undefined && bytes.byteLength !== size) || actual !== hash) {
      throw new Error('Version resource integrity check failed');
    }

    return bytes;
  }

  async manifest(entry: VersionEntry): Promise<VersionContentManifest> {
    let pending = this.manifests.get(entry.manifest);

    if (!pending) {
      pending = this.blob(entry.manifest).then(bytes => parseVersionManifest(JSON.parse(new TextDecoder().decode(bytes))));
      this.manifests.set(entry.manifest, pending);
      void pending.catch(() => this.manifests.delete(entry.manifest));
    }

    const manifest = await pending;

    if (
      manifest.id !== entry.id ||
      manifest.sourceSha !== entry.sourceSha ||
      manifest.packageVersion !== entry.packageVersion ||
      manifest.applicationBase !== entry.applicationBase
    ) {
      throw new Error('Version manifest identity mismatch');
    }

    return manifest;
  }

  async resolve(id: string): Promise<VersionEntry> {
    const entry = resolveVersion(await this.registry(), id);

    if (!entry) {
      throw new Error(`Version not available: ${id}`);
    }

    return entry;
  }

  async searchIndex(entry: VersionEntry): Promise<VersionSearchRecord[]> {
    let pending = this.indexes.get(entry.manifest);

    if (!pending) {
      pending = this.json<unknown>(entry, 'indexes/search.json').then(parseVersionSearchIndex);
      this.indexes.set(entry.manifest, pending);
      void pending.catch(() => this.indexes.delete(entry.manifest));
    }

    return pending;
  }

  /** Only publicly routed source readers: releases and the exact qualified Next snapshot. */
  async searchArchives(selected: string | null, query: string, scope: VersionSearchScope): Promise<VersionSearchHit[]> {
    const registry = await this.registry();
    const target = scope === 'stable' ? registry.stable : selected;

    if (scope !== 'all' && !target) {
      throw new Error('Requested search version is not available');
    }

    const entries = registry.versions.filter(
      entry => (entry.id.startsWith('v') || entry.id === registry.next) && (scope === 'all' || entry.id === target),
    );

    if (scope !== 'all' && entries.length !== 1) {
      throw new Error('Requested search version is not available');
    }

    const indexes = new Map<string, readonly VersionSearchRecord[]>(
      await Promise.all(entries.map(async entry => [entry.id, await this.searchIndex(entry)] as const)),
    );

    return searchVersionRecords(indexes, target ?? '', query, scope === 'all' ? 'all' : 'selected');
  }

  async text(entry: VersionEntry, path: string): Promise<string> {
    const reference = resolveVersionResource(await this.manifest(entry), path);

    if (!reference) {
      throw new Error(`Resource not available in ${entry.id}: ${path}`);
    }

    const bytes = await this.blob(reference.sha256, reference.size);

    if (!reference.gzip) {
      return new TextDecoder().decode(bytes);
    }

    const decoded = new Uint8Array(reference.gzip.size);
    const reader = new Response(bytes).body!.pipeThrough(new DecompressionStream('gzip')).getReader();
    let offset = 0;

    for (;;) {
      const { done, value } = await reader.read();

      if (done) {
        break;
      }

      if (offset + value.length > decoded.length) {
        await reader.cancel();

        throw new Error('Version resource exceeds its declared size');
      }

      decoded.set(value, offset);
      offset += value.length;
    }

    return new TextDecoder().decode(await this.verify(decoded.buffer, reference.gzip.sha256, offset));
  }

  async json<T>(entry: VersionEntry, path: string): Promise<T> {
    return JSON.parse(await this.text(entry, path)) as T;
  }
}

export const versionContent = new VersionContentClient();
