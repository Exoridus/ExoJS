import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  PUBLISH_ORDER,
  type ReleaseManifest,
  renderChecksums,
  serializeManifest,
  sha256File,
  verifyFullReleaseZip,
  verifyManifestArtifacts,
} from '../../scripts/release/manifest';

let dir: string;
let manifest: ReleaseManifest;
const resolveArtifact = (file: string): string => join(dir, file);

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'exo-manifest-'));
  const packages = PUBLISH_ORDER.map((name, i) => {
    const file = `${name.replace('@', '').replace('/', '-')}-0.13.0.tgz`;
    writeFileSync(join(dir, file), `content-${name}-${i}`);
    const { sha256, bytes } = sha256File(join(dir, file));

    return { name, version: '0.13.0', file, sha256, bytes };
  });
  manifest = {
    version: '0.13.0',
    revision: 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2',
    shortRevision: 'a1b2c3d',
    tag: 'v0.13.0',
    generatedAt: '2026-06-08T00:00:00.000Z',
    publishOrder: [...PUBLISH_ORDER],
    packages,
  };
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('verifyManifestArtifacts — build-once drift detection', () => {
  it('reports no drift when tarballs are byte-identical to the manifest', () => {
    expect(verifyManifestArtifacts(manifest, resolveArtifact)).toEqual([]);
  });

  it('detects a content change (same size, different bytes) as hash-mismatch', () => {
    // Same length, flipped byte → only the hash changes.
    writeFileSync(join(dir, manifest.packages[0].file), 'content-@codexo/exojs-X');
    const issues = verifyManifestArtifacts(manifest, resolveArtifact);
    expect(issues).toHaveLength(1);
    expect(issues[0].reason).toBe('hash-mismatch');
    expect(issues[0].file).toBe(manifest.packages[0].file);
  });

  it('detects a regenerated (different size) tarball as size-mismatch', () => {
    writeFileSync(join(dir, manifest.packages[1].file), 'a-totally-different-and-longer-tarball-body');
    const issues = verifyManifestArtifacts(manifest, resolveArtifact);
    expect(issues).toHaveLength(1);
    expect(issues[0].reason).toBe('size-mismatch');
  });

  it('detects a deleted tarball as missing', () => {
    rmSync(join(dir, manifest.packages[2].file));
    const issues = verifyManifestArtifacts(manifest, resolveArtifact);
    expect(issues[0].reason).toBe('missing');
  });

  it('ignores the fullZip record (a GitHub asset, not an npm tarball)', () => {
    const withZip: ReleaseManifest = {
      ...manifest,
      fullZip: { file: 'exojs-v0.13.0-full.zip', sha256: 'deadbeef', bytes: 1 },
    };
    // The zip is not on disk in `dir`, but the drift check must not fail on it.
    expect(verifyManifestArtifacts(withZip, resolveArtifact)).toEqual([]);
  });

  it('refuses an empty, duplicated or escaping inventory before resolving any file', () => {
    const resolveForbidden = (): string => {
      throw new Error('must not resolve unsafe paths');
    };

    for (const packages of [
      [],
      [...manifest.packages, manifest.packages[0]],
      manifest.packages.map((pkg, index) => (index === 0 ? { ...pkg, file: '../outside.tgz' } : pkg)),
    ]) {
      const issues = verifyManifestArtifacts({ ...manifest, packages }, resolveForbidden);
      expect(issues.length).toBeGreaterThan(0);
      expect(issues.every(issue => issue.reason === 'invalid-manifest')).toBe(true);
    }
  });
});

describe('renderChecksums', () => {
  it('emits one sorted `<hex>  <file>` line per tarball, no fullZip', () => {
    const body = renderChecksums({
      ...manifest,
      fullZip: { file: 'exojs-v0.13.0-full.zip', sha256: 'zzz', bytes: 1 },
    });
    const lines = body.trimEnd().split('\n');
    expect(lines).toHaveLength(PUBLISH_ORDER.length);
    expect(body).not.toContain('full.zip');

    // Every published tarball is named after its npm package with the `@codexo/`
    // scope flattened to a `codexo-` prefix. `create-exo-app` carries no scope, so its
    // archive is the bare package name.
    for (const line of lines) {
      expect(line).toMatch(/^[a-f0-9]{64} {2}(?:codexo-)?[a-z]/);
    }
  });

  it('applies a path prefix so checksums resolve from the tree root', () => {
    const body = renderChecksums(manifest, 'npm/');
    expect(body.split('\n').every(l => l === '' || l.includes('  npm/'))).toBe(true);
  });
});

describe('full release assets before publication', () => {
  const complete = (): ReleaseManifest => {
    const file = 'exojs-v0.13.0-full.zip';
    writeFileSync(resolveArtifact(file), 'prepared full archive');
    const digest = sha256File(resolveArtifact(file));
    writeFileSync(resolveArtifact(`${file}.sha256`), `${digest.sha256}  ${file}\n`);

    return { ...manifest, fullZip: { file, ...digest } };
  };

  it('accepts the exact complete ZIP and checksum', () => {
    expect(verifyFullReleaseZip(complete(), resolveArtifact)).toEqual([]);
  });

  it('refuses missing assets before an npm release can become partial', () => {
    expect(verifyFullReleaseZip(manifest, resolveArtifact)).toEqual([{ file: '(full release ZIP)', reason: 'missing' }]);
    const prepared = complete();
    rmSync(resolveArtifact(`${prepared.fullZip!.file}.sha256`));
    expect(verifyFullReleaseZip(prepared, resolveArtifact)[0]?.reason).toBe('missing');
  });

  it('refuses changed archive bytes or a mismatched sidecar', () => {
    const prepared = complete();
    writeFileSync(resolveArtifact(`${prepared.fullZip!.file}.sha256`), 'unrelated digest');
    expect(verifyFullReleaseZip(prepared, resolveArtifact)[0]?.reason).toBe('hash-mismatch');
    writeFileSync(resolveArtifact(prepared.fullZip!.file), 'changed');
    expect(verifyFullReleaseZip(prepared, resolveArtifact)[0]?.reason).toBe('size-mismatch');
  });
});

describe('serializeManifest', () => {
  it('is deterministic and ends with a trailing newline', () => {
    const a = serializeManifest(manifest);
    const b = serializeManifest(JSON.parse(serializeManifest(manifest)) as ReleaseManifest);
    expect(a).toBe(b);
    expect(a.endsWith('\n')).toBe(true);
  });
});
