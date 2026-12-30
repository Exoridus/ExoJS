import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import {
  BUILD_ARTIFACT_PATH,
  createBuildArtifact,
  measuredPublication,
  measuredRevision,
  verifyBuildArtifact,
} from '../../scripts/ci/build-artifact.ts';

const temporary: string[] = [];

const fixture = (): string => {
  const root = mkdtempSync(join(tmpdir(), 'exo-build-artifact-'));
  temporary.push(root);
  mkdirSync(join(root, 'packages/tool/dist'), { recursive: true });
  mkdirSync(join(root, 'dist/esm'), { recursive: true });
  writeFileSync(join(root, 'package.json'), JSON.stringify({ packageManager: 'pnpm@11.15.0' }));
  writeFileSync(join(root, 'pnpm-lock.yaml'), 'lockfileVersion: 9.0\n');
  writeFileSync(join(root, '.gitignore'), 'dist/\n');
  writeFileSync(join(root, 'dist/esm/index.js'), 'export const value = 1;\n');
  writeFileSync(join(root, 'packages/tool/dist/index.js'), 'export {};\n');
  execFileSync('git', ['init', '--quiet', root]);
  execFileSync('git', ['add', '.'], { cwd: root });
  execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.test', 'commit', '-qm', 'fixture'], { cwd: root });

  return root;
};

afterEach(() => {
  for (const root of temporary.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

describe('same-workflow build artifact', () => {
  it('accepts a complete unchanged artifact, including package outputs', () => {
    const root = fixture();
    const media = 'packages/exojs-assets/media/images/ship.png';
    mkdirSync(join(root, 'packages/exojs-assets/media/images'), { recursive: true });
    writeFileSync(join(root, '.git/info/exclude'), '/packages/exojs-assets/media/\n');
    writeFileSync(join(root, media), 'asset bytes');
    const recorded = createBuildArtifact(root);
    expect(verifyBuildArtifact(root)).toEqual(recorded);
    expect(recorded.files.map(file => file.path)).toEqual(['dist/esm/index.js', media, 'packages/tool/dist/index.js']);
    writeFileSync(join(root, media), 'changed asset bytes');
    expect(() => verifyBuildArtifact(root)).toThrow('inventory or SHA-256 differs');
  });

  it('promotes only an unchanged production tree and still verifies its bytes', () => {
    const root = fixture();
    const recorded = createBuildArtifact(root);

    const commit = (): void => {
      execFileSync('git', ['add', '.'], { cwd: root });
      execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.test', 'commit', '-qm', 'change'], { cwd: root });
    };

    mkdirSync(join(root, 'packages/exojs-bench/results'), { recursive: true });
    writeFileSync(join(root, 'packages/exojs-bench/results/release.json'), '{}');
    commit();

    expect(() => verifyBuildArtifact(root)).toThrow('revision differs');
    expect(verifyBuildArtifact(root, recorded.revision)).toEqual(recorded);
    writeFileSync(join(root, 'dist/esm/index.js'), 'tampered');
    expect(() => verifyBuildArtifact(root, recorded.revision)).toThrow('inventory or SHA-256 differs');
    writeFileSync(join(root, 'pnpm-lock.yaml'), 'lockfileVersion: 9.0\n# changed\n');
    commit();
    expect(() => verifyBuildArtifact(root, recorded.revision)).toThrow('Production inputs changed');
  });

  it.each(['changed', 'missing', 'extra'])('rejects %s output bytes', failure => {
    const root = fixture();
    createBuildArtifact(root);

    if (failure === 'missing') {
      rmSync(join(root, 'dist/esm/index.js'));
    } else {
      writeFileSync(join(root, failure === 'extra' ? 'dist/extra.js' : 'dist/esm/index.js'), 'changed');
    }

    expect(() => verifyBuildArtifact(root)).toThrow('inventory or SHA-256 differs');
  });

  it('rejects a modified source checkout even when outputs retain their hashes', () => {
    const root = fixture();
    createBuildArtifact(root);
    writeFileSync(join(root, 'pnpm-lock.yaml'), 'different');
    expect(() => verifyBuildArtifact(root)).toThrow('clean source tree');
  });

  it('rejects untracked source inputs before stamping the artifact', () => {
    const root = fixture();
    writeFileSync(join(root, 'untracked.ts'), 'export const extra = 1;');
    expect(() => createBuildArtifact(root)).toThrow('clean source tree');
  });

  it.each(['revision', 'tree', 'lockfile', 'node', 'platform', 'arch', 'packageManager'])('rejects incompatible %s identity', field => {
    const root = fixture();
    const recorded = createBuildArtifact(root);
    writeFileSync(join(root, BUILD_ARTIFACT_PATH), JSON.stringify({ ...recorded, [field]: 'other' }));
    expect(() => verifyBuildArtifact(root)).toThrow(`artifact ${field} differs`);
  });

  it('does not trust paths supplied by the manifest', () => {
    const root = fixture();
    createBuildArtifact(root);
    const recorded = JSON.parse(readFileSync(join(root, BUILD_ARTIFACT_PATH), 'utf8')) as object;
    writeFileSync(join(root, BUILD_ARTIFACT_PATH), JSON.stringify({ ...recorded, roots: ['../outside'] }));
    expect(() => verifyBuildArtifact(root)).toThrow('output roots');
  });

  it('pins the CI producer independently of the verification host and still checks output bytes', () => {
    const root = fixture();
    const recorded = createBuildArtifact(root);
    const ci = { ...recorded, platform: 'linux', arch: 'x64' };
    const manifest = join(root, BUILD_ARTIFACT_PATH);
    writeFileSync(manifest, JSON.stringify(ci));
    expect(verifyBuildArtifact(root, undefined, 'ci')).toEqual(ci);

    if (process.platform !== 'linux' || process.arch !== 'x64') {
      expect(() => verifyBuildArtifact(root)).toThrow(/artifact (platform|arch) differs/);
    }

    for (const [field, value] of [
      ['platform', 'win32'],
      ['arch', 'arm64'],
    ] as const) {
      writeFileSync(manifest, JSON.stringify({ ...ci, [field]: value }));
      expect(() => verifyBuildArtifact(root, undefined, 'ci')).toThrow(`artifact ${field} differs`);
    }

    writeFileSync(manifest, JSON.stringify(ci));
    writeFileSync(join(root, 'dist/esm/index.js'), 'tampered');
    expect(() => verifyBuildArtifact(root, undefined, 'ci')).toThrow('inventory or SHA-256 differs');
  });

  it.skipIf(process.platform === 'win32')('rejects symlinks before following them', () => {
    const root = fixture();
    symlinkSync(join(root, 'package.json'), join(root, 'dist/link'));
    expect(() => createBuildArtifact(root)).toThrow('link or special file');
  });
});

it('limits publication-only promotion to the measured source, result and exact consumer paths', () => {
  const result = 'ecce7c0adc7d0542ac284bbb98bddc1adf63bfe2';
  const paths = ['packages/exojs-bench/results/release.json', 'scripts/release/github-assets.ts', 'scripts/ci/trust.ts'];
  expect(measuredPublication(measuredRevision, paths, result)).toBe(true);
  expect(measuredPublication('a'.repeat(40), paths, result)).toBe(false);
  expect(measuredPublication(measuredRevision, paths, 'b'.repeat(40))).toBe(false);
  expect(measuredPublication(measuredRevision, paths.slice(1), result)).toBe(false);

  for (const path of [
    'src/BuildInfo.ts',
    'pnpm-lock.yaml',
    'scripts/release/lockstep-packages.ts',
    'packages/exojs-bench/src/index.ts',
    'scripts/source-hash.ts',
    '.github/workflows/release.yml',
    '.github/workflows/ci.yml',
    'scripts/release/prepare.ts',
    'src/README.md',
    'test/new.ts',
  ]) {
    expect(measuredPublication(measuredRevision, [...paths, path], result)).toBe(false);
  }
});
