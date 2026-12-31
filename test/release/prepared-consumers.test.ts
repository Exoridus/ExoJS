import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { preparedConsumerTarballs } from '../../scripts/release/external-consumers';
import { LOCKSTEP_PACKAGES } from '../../scripts/release/lockstep-packages';
import { PUBLISH_ORDER, type ReleaseManifest, sha256File } from '../../scripts/release/manifest';

let dir: string;
let manifest: ReleaseManifest;
const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();
const save = () => writeFileSync(join(dir, 'release-manifest.json'), JSON.stringify(manifest));

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'exo-prepared-consumers-'));
  git('init', '--quiet');
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ version: '0.22.0' }));
  git('add', 'package.json');
  git('-c', 'user.name=t', '-c', 'user.email=t@invalid', 'commit', '--quiet', '--no-verify', '-m', 'fixture');
  const revision = git('rev-parse', 'HEAD');
  const packages = LOCKSTEP_PACKAGES.map(pkg => {
    const file = `${pkg.name.replace('@', '').replace('/', '-')}-0.22.0.tgz`;
    writeFileSync(join(dir, file), `verified bytes ${pkg.name}`);

    return { name: pkg.name, version: '0.22.0', file, ...sha256File(join(dir, file)) };
  });
  manifest = {
    version: '0.22.0',
    revision,
    shortRevision: revision.slice(0, 7),
    tag: 'v0.22.0',
    generatedAt: '2026-12-08T00:00:00.000Z',
    publishOrder: [...PUBLISH_ORDER],
    packages,
  };
  save();
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('reuse prepared artifacts for additional consumer coverage', () => {
  it('selects the exact hashed smoke-test tarballs without packing again', () => {
    expect(preparedConsumerTarballs(dir, join(dir, 'release-manifest.json'))).toEqual(
      manifest.packages
        .filter(record => LOCKSTEP_PACKAGES.some(pkg => pkg.inOfflineSmoke && pkg.name === record.name))
        .map(record => join(dir, record.file)),
    );
  });

  it('refuses another checkout identity even when package bytes match', () => {
    manifest = { ...manifest, revision: 'a'.repeat(40), shortRevision: 'a'.repeat(7) };
    save();
    expect(() => preparedConsumerTarballs(dir, join(dir, 'release-manifest.json'))).toThrow('do not match');
  });

  it('refuses changed bytes anywhere in the prepared package inventory', () => {
    writeFileSync(join(dir, manifest.packages[1]!.file), 'contaminated artifact');
    expect(() => preparedConsumerTarballs(dir, join(dir, 'release-manifest.json'))).toThrow('do not match');
  });

  it('refuses a version projection different from the one prepared', () => {
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ version: '0.22.1' }));
    expect(() => preparedConsumerTarballs(dir, join(dir, 'release-manifest.json'))).toThrow('do not match');
  });
});
