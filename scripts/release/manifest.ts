/**
 * Release manifest: the contract between the build-once `prepare` stage and the
 * `publish` stage.
 *
 * `prepare` packs one npm tarball per lockstep package, hashes them, and records the
 * digests here. `publish` re-hashes the on-disk tarballs and refuses to proceed
 * if any digest drifts from the manifest - that is the build-once guarantee:
 * the artifacts that were built, hashed and externally tested are byte-for-byte
 * the artifacts that get published. No build may happen between the two stages.
 */
import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';

import { LEGACY_SHIMS, LOCKSTEP_PACKAGES, type OfficialPackageName } from './lockstep-packages.ts';

/**
 * Publish order - Core first (peer of everything else), then the lockstep
 * packages, then the legacy shims. A release publishes a shim only when it set
 * the shim's version (see `officialPackages`), so most releases publish a
 * prefix of this list.
 */
export const PUBLISH_ORDER: readonly OfficialPackageName[] = [...LOCKSTEP_PACKAGES.map(p => p.name), ...LEGACY_SHIMS.map(p => p.name)];

export type { OfficialPackageName };

export interface TarballRecord {
  name: OfficialPackageName;
  version: string;
  /** Tarball path relative to the manifest's directory (portable across machines). */
  file: string;
  sha256: string;
  bytes: number;
}

export interface FullZipRecord {
  file: string;
  sha256: string;
  bytes: number;
}

export interface ReleaseManifest {
  version: string;
  /** Full source-control revision SHA (40 hex chars). */
  revision: string;
  /** Short revision for display (7 hex chars). Never ends with `-dirty` in a release. */
  shortRevision: string;
  tag: string;
  generatedAt: string;
  publishOrder: readonly OfficialPackageName[];
  packages: TarballRecord[];
  fullZip?: FullZipRecord;
}

export const sha256File = (absolutePath: string): { sha256: string; bytes: number } => {
  const buffer = readFileSync(absolutePath);
  const sha256 = createHash('sha256').update(buffer).digest('hex');

  return { sha256, bytes: statSync(absolutePath).size };
};

/**
 * The Subresource Integrity string npm records for a tarball
 * (`npm view <name>@<version> dist.integrity`).
 */
export const integrityOf = (absolutePath: string): string =>
  `sha512-${createHash('sha512').update(readFileSync(absolutePath)).digest('base64')}`;

export interface DriftIssue {
  file: string;
  reason: 'missing' | 'size-mismatch' | 'hash-mismatch' | 'invalid-manifest';
  expected?: string;
  actual?: string;
}

/** Reject incomplete or redirected artifact inventories before reading files or querying npm. */
export const manifestIssues = (manifest: ReleaseManifest): string[] => {
  const issues: string[] = [];

  if (
    !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(manifest.version) ||
    !/^[0-9a-f]{40}$/.test(manifest.revision) ||
    manifest.shortRevision !== manifest.revision.slice(0, 7) ||
    manifest.tag !== `v${manifest.version}`
  ) {
    issues.push('release version, tag or exact revision identity is invalid');
  }

  if (!Array.isArray(manifest.packages)) {
    return [...issues, 'package inventory is missing'];
  }

  const names = new Set<string>();
  const files = new Set<string>();

  for (const pkg of manifest.packages) {
    if (!PUBLISH_ORDER.includes(pkg.name) || names.has(pkg.name) || pkg.version !== manifest.version) {
      issues.push(`invalid, duplicated or differently versioned package ${pkg.name}`);
    }

    if (typeof pkg.file !== 'string' || !/^[a-z0-9][a-z0-9.+_-]*\.tgz$/i.test(pkg.file) || files.has(pkg.file)) {
      issues.push(`unsafe or duplicated tarball path ${String(pkg.file)}`);
    }

    if (!/^[0-9a-f]{64}$/.test(pkg.sha256) || !Number.isSafeInteger(pkg.bytes) || pkg.bytes < 1) {
      issues.push(`invalid digest or size for ${pkg.name}`);
    }

    names.add(pkg.name);
    files.add(pkg.file);
  }

  for (const pkg of LOCKSTEP_PACKAGES) {
    if (!names.has(pkg.name)) {
      issues.push(`missing lockstep package ${pkg.name}`);
    }
  }

  return issues;
};

/**
 * Re-hashes the npm tarballs referenced by the manifest against the files on
 * disk and reports any drift. An empty array means the tarballs are
 * byte-identical to what `prepare` recorded - the build-once invariant the
 * publish stage relies on. The full-release ZIP is a GitHub release asset (not
 * published to npm) and is excluded here; it carries its own `.sha256` sidecar.
 *
 * @param manifest parsed release manifest
 * @param resolve maps a manifest-relative tarball `file` to an absolute path
 */
export const verifyManifestArtifacts = (manifest: ReleaseManifest, resolve: (relativeFile: string) => string): DriftIssue[] => {
  const issues: DriftIssue[] = manifestIssues(manifest).map(actual => ({ file: '(manifest)', reason: 'invalid-manifest', actual }));

  if (issues.length > 0) {
    return issues;
  }

  for (const record of manifest.packages) {
    const absolutePath = resolve(record.file);
    let actual: { sha256: string; bytes: number };

    try {
      actual = sha256File(absolutePath);
    } catch {
      issues.push({ file: record.file, reason: 'missing' });
      continue;
    }

    if (actual.bytes !== record.bytes) {
      issues.push({
        file: record.file,
        reason: 'size-mismatch',
        expected: String(record.bytes),
        actual: String(actual.bytes),
      });
      continue;
    }

    if (actual.sha256 !== record.sha256) {
      issues.push({ file: record.file, reason: 'hash-mismatch', expected: record.sha256, actual: actual.sha256 });
    }
  }

  return issues;
};

/** GitHub assets must be complete and intact before the first npm publication. */
export const verifyFullReleaseZip = (manifest: ReleaseManifest, resolve: (relativeFile: string) => string): DriftIssue[] => {
  const zip = manifest.fullZip;

  if (!zip) {
    return [{ file: '(full release ZIP)', reason: 'missing' }];
  }

  if (
    zip.file !== `exojs-v${manifest.version}-full.zip` ||
    !/^[a-f0-9]{64}$/.test(zip.sha256) ||
    !Number.isSafeInteger(zip.bytes) ||
    zip.bytes < 1
  ) {
    return [{ file: '(full release ZIP)', reason: 'invalid-manifest' }];
  }

  try {
    const actual = sha256File(resolve(zip.file));

    if (actual.bytes !== zip.bytes) {
      return [{ file: zip.file, reason: 'size-mismatch' }];
    }

    if (actual.sha256 !== zip.sha256) {
      return [{ file: zip.file, reason: 'hash-mismatch' }];
    }
  } catch {
    return [{ file: zip.file, reason: 'missing' }];
  }

  const sidecar = `${zip.file}.sha256`;

  try {
    if (readFileSync(resolve(sidecar), 'utf8').trim() !== `${zip.sha256}  ${zip.file}`) {
      return [{ file: sidecar, reason: 'hash-mismatch' }];
    }
  } catch {
    return [{ file: sidecar, reason: 'missing' }];
  }

  return [];
};

/** Serialises a manifest deterministically (sorted package order, trailing LF). */
export const serializeManifest = (manifest: ReleaseManifest): string => `${JSON.stringify(manifest, null, 2)}\n`;

/**
 * Renders a `checksums.sha256` file body (`<hex>  <file>` per line, sorted) for
 * the npm tarballs - the same format `sha256sum -c` consumes. The full-release
 * ZIP is intentionally NOT included here: it lives in a different directory than
 * the tarballs (and would be self-referential inside the archive), so it ships
 * its own `<zip>.sha256` sidecar instead.
 *
 * @param pathPrefix prepended to each `file` so the checksums resolve from the
 *   directory they are written into (e.g. `'npm/'` inside the release tree).
 */
export const renderChecksums = (manifest: ReleaseManifest, pathPrefix = ''): string =>
  `${[...manifest.packages]
    .map(p => ({ sha256: p.sha256, file: `${pathPrefix}${p.file}` }))
    .sort((a, b) => a.file.localeCompare(b.file))
    .map(line => `${line.sha256}  ${line.file}`)
    .join('\n')}\n`;
