import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';

import {
  isResourcePath,
  parseVersionManifest,
  parseVersionRegistry,
  resourceBlobPath,
  type ResourceKind,
  type ResourceRef,
  SHA256,
  type VersionContentManifest,
  type VersionEntry,
  type VersionRegistry,
} from '../../../site/src/lib/version-content.ts';

export const digest = (bytes: Uint8Array | string): string => createHash('sha256').update(bytes).digest('hex');
export const jsonBytes = (value: unknown): Buffer => Buffer.from(`${JSON.stringify(value)}\n`);
const ordered = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const regular = (file: string): Buffer => {
  if (!lstatSync(file).isFile()) {
    throw new Error(`Not a regular file: ${file}`);
  }

  return readFileSync(file);
};

/** A trusted single-writer content store. Publish the entire registry atomically. */
export class ContentStore {
  readonly root: string;

  constructor(root: string) {
    this.root = resolve(root);
    mkdirSync(this.root, { recursive: true });

    if (!lstatSync(this.root).isDirectory()) {
      throw new Error('Content store root is not a directory');
    }
  }

  put(bytes: Uint8Array): { sha256: string; size: number } {
    const sha256 = digest(bytes);
    const path = join(this.root, resourceBlobPath(sha256));
    mkdirSync(dirname(path), { recursive: true });

    if (existsSync(path)) {
      this.read(sha256, bytes.byteLength);
    } else {
      writeFileSync(path, bytes, { flag: 'wx' });
    }

    return { sha256, size: bytes.byteLength };
  }

  read(sha256: string, size?: number): Buffer {
    const bytes = regular(join(this.root, resourceBlobPath(sha256)));

    if ((size !== undefined && bytes.byteLength !== size) || digest(bytes) !== sha256) {
      throw new Error(`Content integrity failure: ${sha256}`);
    }

    return bytes;
  }

  resource(path: string, kind: ResourceKind, bytes: Uint8Array): ResourceRef {
    if (!isResourcePath(path)) {
      throw new Error(`Unsafe resource path: ${path}`);
    }

    return { path, kind, ...this.put(bytes) };
  }

  /** Keep directly linked media raw. Reader text can use a smaller verified transport. */
  readerResource(path: string, kind: ResourceKind, bytes: Buffer): ResourceRef {
    // Retained channel bundles read archive search indexes as plain JSON.
    if (kind !== 'media' && kind !== 'search' && bytes.length >= 1024) {
      const encoded = gzipSync(bytes);

      if (encoded.length < bytes.length) {
        return { ...this.resource(path, kind, encoded), gzip: { sha256: digest(bytes), size: bytes.length } };
      }
    }

    return this.resource(path, kind, bytes);
  }

  readResource(ref: ResourceRef): Buffer {
    const bytes = this.read(ref.sha256, ref.size);

    if (!ref.gzip) {
      return bytes;
    }

    const decoded = gunzipSync(bytes, { maxOutputLength: ref.gzip.size });

    if (decoded.length !== ref.gzip.size || digest(decoded) !== ref.gzip.sha256) {
      throw new Error(`Decoded content integrity failure: ${ref.path}`);
    }

    return decoded;
  }

  manifest(
    identity: Omit<VersionContentManifest, 'schemaVersion' | 'resources' | 'profile'>,
    resources: ResourceRef[],
    profile: VersionContentManifest['profile'] = 'source',
  ): VersionEntry {
    const manifest = parseVersionManifest({
      schemaVersion: 1,
      profile,
      ...identity,
      resources: [...resources].sort((a, b) => ordered(a.path, b.path)),
    });

    for (const ref of manifest.resources) {
      this.readResource(ref);
    }

    const { sha256 } = this.put(jsonBytes(manifest));

    return {
      id: manifest.id,
      sourceSha: manifest.sourceSha,
      packageVersion: manifest.packageVersion,
      applicationBase: manifest.applicationBase,
      manifest: sha256,
    };
  }

  loadManifest(entry: VersionEntry): VersionContentManifest {
    const manifest = parseVersionManifest(JSON.parse(this.read(entry.manifest).toString('utf8')));

    if (
      manifest.id !== entry.id ||
      manifest.sourceSha !== entry.sourceSha ||
      manifest.packageVersion !== entry.packageVersion ||
      manifest.applicationBase !== entry.applicationBase
    ) {
      throw new Error(`Version identity mismatch: ${entry.id}`);
    }

    return manifest;
  }

  readRegistry(): VersionRegistry {
    return parseVersionRegistry(JSON.parse(regular(join(this.root, 'registry.json')).toString('utf8')));
  }

  /** Verify every referenced byte before changing the registry; release records are immutable. */
  publish(registry: VersionRegistry): void {
    const next = parseVersionRegistry(registry);
    const previous = existsSync(join(this.root, 'registry.json')) ? this.readRegistry() : null;

    for (const entry of previous?.versions ?? []) {
      if (
        entry.id.startsWith('v') &&
        !next.versions.some(candidate => candidate.id === entry.id && candidate.manifest === entry.manifest)
      ) {
        throw new Error(`Refusing to change immutable release ${entry.id}`);
      }
    }

    for (const entry of next.versions) {
      for (const ref of this.loadManifest(entry).resources) {
        this.readResource(ref);
      }
    }

    const temporary = join(this.root, 'registry.json.pending');
    writeFileSync(temporary, jsonBytes({ ...next, versions: [...next.versions].sort((a, b) => ordered(a.id, b.id)) }), { flag: 'wx' });
    renameSync(temporary, join(this.root, 'registry.json'));
  }

  /** Sweep only after validating every live manifest and blob; dry-run is the default. */
  garbageCollect(dryRun = true): string[] {
    const live = new Set<string>();

    for (const entry of this.readRegistry().versions) {
      live.add(entry.manifest);

      for (const ref of this.loadManifest(entry).resources) {
        this.readResource(ref);
        live.add(ref.sha256);
      }
    }

    const blobs = join(this.root, 'blobs');
    const garbage: string[] = [];

    for (const shard of readdirSync(blobs).sort()) {
      if (!/^[a-f0-9]{2}$/.test(shard) || !lstatSync(join(blobs, shard)).isDirectory()) {
        throw new Error(`Invalid content shard: ${shard}`);
      }

      for (const hash of readdirSync(join(blobs, shard)).sort()) {
        if (!SHA256.test(hash) || !hash.startsWith(shard) || !lstatSync(join(blobs, shard, hash)).isFile()) {
          throw new Error(`Invalid content blob: ${hash}`);
        }

        if (!live.has(hash)) {
          garbage.push(hash);
        }
      }
    }

    if (!dryRun) {
      for (const hash of garbage) {
        unlinkSync(join(this.root, resourceBlobPath(hash)));
      }
    }

    return garbage;
  }
}
