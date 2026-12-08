import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { LOCKSTEP_PACKAGES } from '../../scripts/release/lockstep-packages';
import {
  applyProjection,
  blockingFindings,
  type ManifestFacts,
  nextVersions,
  type ProjectionInput,
  projectRelease,
  readProjectionInput,
  satisfiesRange,
  type ShimFacts,
} from '../../scripts/release/projection';

const repoRoot = join(import.meta.dirname, '..', '..');

/** The manifests as `next` carried them before the v0.21 cut, at `line`. */
const fixture = (
  version: string,
  options: { demoPeer?: string; shimVersion?: string; forwarderChanged?: boolean } = {},
): Omit<ProjectionInput, 'version'> => {
  const line = version.split('.').slice(0, 2).join('.');
  const adapter = (name: string): ManifestFacts => ({
    name,
    dir: `packages/${name.slice('@codexo/'.length)}`,
    role: 'adapter',
    version,
    peerDependencies: { '@codexo/exojs': `${line}.x` },
  });
  const shimVersion = options.shimVersion ?? '0.20.0';
  const shim = (name: string): ShimFacts => ({
    name,
    dir: `packages/legacy/${name.slice('@codexo/'.length)}`,
    role: 'legacy-shim',
    version: shimVersion,
    peerDependencies: { '@codexo/exojs': `${shimVersion.split('.').slice(0, 2).join('.')}.x` },
    line: '0.20',
    forwarderChanged: options.forwarderChanged ?? false,
  });

  return {
    lockstep: [
      { name: '@codexo/exojs', dir: '.', role: 'core', version },
      adapter('@codexo/exojs-tiled'),
      adapter('@codexo/exojs-react'),
      { name: 'create-exo-app', dir: 'packages/create-exo-app', role: 'tooling', version },
    ],
    shims: [shim('@codexo/exojs-tilemap'), shim('@codexo/exojs-physics')],
    independent: [
      { name: '@codexo/exojs-build', dir: 'packages/exojs-build', role: 'tooling', version: '0.1.0' },
      {
        name: '@codexo/exojs-cli',
        dir: 'packages/exojs-cli',
        role: 'tooling',
        version: '0.1.0',
        dependencies: { '@codexo/exojs-build': 'workspace:*', 'create-exo-app': 'workspace:*' },
      },
      {
        name: '@codexo/exojs-demo-assets',
        dir: 'packages/exojs-demo-assets',
        role: 'content',
        version: '0.1.0',
        peerDependencies: { '@codexo/exojs': options.demoPeer ?? `${line}.x` },
      },
    ],
  };
};

const codes = (findings: ReadonlyArray<{ code: string }>): string[] => findings.map(finding => finding.code);

describe('projectRelease - the v0.20 to v0.21 transition', () => {
  const projection = projectRelease({ ...fixture('0.20.0'), version: '0.21.0' });

  it('moves every lockstep package and every extension peer to the new line', () => {
    const lockstep = projection.packages.filter(pkg => pkg.role !== 'legacy-shim');

    expect(projection.kind).toBe('minor');
    expect(lockstep.map(pkg => pkg.to)).toEqual(['0.21.0', '0.21.0', '0.21.0', '0.21.0']);
    expect(lockstep.find(pkg => pkg.name === '@codexo/exojs-tiled')?.peers).toEqual({ '@codexo/exojs': { from: '0.20.x', to: '0.21.x' } });
    expect(lockstep.find(pkg => pkg.name === 'create-exo-app')?.peers).toEqual({});
  });

  it('keeps the legacy shims on 0.20 and reports that they cannot be installed next to the release Core', () => {
    const shims = projection.packages.filter(pkg => pkg.role === 'legacy-shim');

    expect(shims.every(pkg => pkg.to === '0.20.0' && !pkg.publish && Object.keys(pkg.peers).length === 0)).toBe(true);

    const offLine = projection.findings.find(finding => finding.code === 'legacy-shim-off-line');

    expect(offLine?.severity).toBe('info');
    expect(offLine?.message).toContain('@codexo/exojs-tilemap@0.20.0 (0.20.x)');
    expect(offLine?.action).toMatch(/published Core on their own line/);
  });

  it('requires the independent demo assets to admit the new Core before the cut', () => {
    const blockers = blockingFindings(projection.findings);

    expect(codes(blockers)).toEqual(['independent-peer-excludes-release']);
    expect(blockers[0]?.package).toBe('@codexo/exojs-demo-assets');
    expect(blockers[0]?.action).toContain('"0.20.x || 0.21.x"');
  });

  it('names the exact versions the CLI packs for its workspace dependencies', () => {
    const messages = projection.findings
      .filter(finding => finding.code === 'independent-workspace-dependency')
      .map(finding => finding.message);

    expect(messages).toEqual([expect.stringContaining('@codexo/exojs-build@0.1.0'), expect.stringContaining('create-exo-app@0.21.0')]);
  });

  it('passes once the peer is widened, as the release staging did', () => {
    const widened = projectRelease({ ...fixture('0.20.0', { demoPeer: '0.20.x || 0.21.x' }), version: '0.21.0' });

    expect(blockingFindings(widened.findings)).toEqual([]);
  });
});

describe('projectRelease - patch and the following minor', () => {
  it('a patch rewrites no peer and publishes no shim', () => {
    const patch = projectRelease({ ...fixture('0.21.0', { demoPeer: '0.20.x || 0.21.x' }), version: '0.21.1' });

    expect(patch.kind).toBe('patch');
    expect(patch.packages.every(pkg => Object.keys(pkg.peers).length === 0)).toBe(true);
    expect(patch.packages.filter(pkg => pkg.publish).map(pkg => pkg.name)).toEqual([
      '@codexo/exojs',
      '@codexo/exojs-tiled',
      '@codexo/exojs-react',
      'create-exo-app',
    ]);
    expect(blockingFindings(patch.findings)).toEqual([]);
  });

  it('the next minor requires the widened peer to be widened again', () => {
    const minor = projectRelease({ ...fixture('0.21.1', { demoPeer: '0.20.x || 0.21.x' }), version: '0.22.0' });

    expect(codes(blockingFindings(minor.findings))).toEqual(['independent-peer-excludes-release']);
    expect(minor.packages.find(pkg => pkg.name === '@codexo/exojs-react')?.peers['@codexo/exojs']).toEqual({
      from: '0.21.x',
      to: '0.22.x',
    });
  });
});

describe('projectRelease - legacy shim lines', () => {
  it('opens the shim line on the first 0.20 cut', () => {
    const projection = projectRelease({ ...fixture('0.19.1', { shimVersion: '0.19.1' }), version: '0.20.0' });
    const shim = projection.packages.find(pkg => pkg.name === '@codexo/exojs-tilemap');

    expect(shim).toMatchObject({ to: '0.20.0', publish: true, peers: { '@codexo/exojs': { from: '0.19.x', to: '0.20.x' } } });
  });

  it('republishes a shim on its line only when its forwarders changed', () => {
    const unchanged = projectRelease({ ...fixture('0.20.0'), version: '0.20.1' });
    const changed = projectRelease({ ...fixture('0.20.0', { forwarderChanged: true }), version: '0.20.1' });

    expect(unchanged.packages.find(pkg => pkg.name === '@codexo/exojs-physics')?.publish).toBe(false);
    expect(changed.packages.find(pkg => pkg.name === '@codexo/exojs-physics')).toMatchObject({ to: '0.20.1', publish: true });
  });

  it('after the cut, the shim it set is still due for publication', () => {
    const current = projectRelease({ ...fixture('0.20.0'), version: '0.20.0' });

    expect(current.kind).toBe('current');
    expect(current.packages.filter(pkg => pkg.role === 'legacy-shim').every(pkg => pkg.publish)).toBe(true);
  });
});

describe('projectRelease - invalid targets', () => {
  it.each([
    ['0.19.0', 'version-backwards'],
    ['0.21', 'version-invalid'],
    ['0.21.0-rc.1', 'version-invalid'],
  ])('%s is an error', (version, code) => {
    const projection = projectRelease({ ...fixture('0.20.0'), version });

    expect(projection.findings.find(finding => finding.severity === 'error')?.code).toBe(code);
  });

  it('warns about a skipped version without blocking it', () => {
    const projection = projectRelease({ ...fixture('0.20.0', { demoPeer: '*' }), version: '0.22.0' });

    expect(projection.findings.find(finding => finding.code === 'version-skips')?.severity).toBe('warning');
    expect(blockingFindings(projection.findings)).toEqual([]);
  });
});

describe('projection fingerprint', () => {
  it('is stable for equal input and moves with any manifest change the cut writes', () => {
    const a = projectRelease({ ...fixture('0.20.0'), version: '0.21.0' });
    const b = projectRelease({ ...fixture('0.20.0'), version: '0.21.0' });
    const peerAlreadyMoved = fixture('0.20.0');
    const tiled = peerAlreadyMoved.lockstep[1]!;
    const c = projectRelease({
      ...peerAlreadyMoved,
      lockstep: [
        peerAlreadyMoved.lockstep[0]!,
        { ...tiled, peerDependencies: { '@codexo/exojs': '0.21.x' } },
        ...peerAlreadyMoved.lockstep.slice(2),
      ],
      version: '0.21.0',
    });

    expect(a.fingerprint).toBe(b.fingerprint);
    expect(c.fingerprint).not.toBe(a.fingerprint);
    expect(projectRelease({ ...fixture('0.20.0'), version: '0.21.1' }).fingerprint).not.toBe(a.fingerprint);
  });
});

describe('satisfiesRange', () => {
  it.each([
    ['0.21.0', '0.21.x', true],
    ['0.22.0', '0.21.x', false],
    ['0.21.3', '0.20.x || 0.21.x', true],
    ['0.22.0', '0.20.x || 0.21.x', false],
    ['1.4.0', '1.x', true],
    ['0.21.0', '0.21.0', true],
    ['0.21.1', '0.21.0', false],
    ['9.0.0', '>=9', true],
    ['8.9.9', '>=9', false],
    ['0.21.0', '*', true],
    ['0.21.0', '^0.21.0', undefined],
  ] as const)('%s in %s is %s', (version, range, expected) => {
    expect(satisfiesRange(version, range)).toBe(expected);
  });
});

describe('nextVersions', () => {
  it('derives the next patch and minor', () => {
    expect(nextVersions('0.21.4')).toEqual({ patch: '0.21.5', minor: '0.22.0' });
  });
});

describe('applyProjection', () => {
  let dir: string | undefined;

  afterEach(() => {
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('writes exactly the projected versions and peers, preserving every other field, and is idempotent', () => {
    dir = mkdtempSync(join(tmpdir(), 'exo-projection-'));
    const input = fixture('0.20.0', { demoPeer: '0.20.x || 0.21.x' });

    for (const pkg of [...input.lockstep, ...input.shims, ...input.independent]) {
      mkdirSync(join(dir, pkg.dir), { recursive: true });
      writeFileSync(
        join(dir, pkg.dir, 'package.json'),
        `${JSON.stringify({ name: pkg.name, version: pkg.version, description: 'kept', ...(pkg.peerDependencies ? { peerDependencies: pkg.peerDependencies } : {}) }, null, 2)}\n`,
      );
    }

    const projection = projectRelease({ ...input, version: '0.21.0' });
    const written = applyProjection(dir, projection);

    expect(written).toEqual([
      'package.json',
      'packages/exojs-tiled/package.json',
      'packages/exojs-react/package.json',
      'packages/create-exo-app/package.json',
    ]);

    const tiled = JSON.parse(readFileSync(join(dir, 'packages/exojs-tiled/package.json'), 'utf8')) as Record<string, unknown>;

    expect(tiled).toEqual({
      name: '@codexo/exojs-tiled',
      version: '0.21.0',
      description: 'kept',
      peerDependencies: { '@codexo/exojs': '0.21.x' },
    });
    expect(JSON.parse(readFileSync(join(dir, 'packages/legacy/exojs-tilemap/package.json'), 'utf8'))).toMatchObject({ version: '0.20.0' });

    const reprojected = projectRelease({
      ...input,
      lockstep: input.lockstep.map(pkg => ({ ...pkg, version: '0.21.0' })),
      version: '0.21.0',
    });

    expect(reprojected.kind).toBe('current');
  });
});

describe('readProjectionInput on this repository', () => {
  it('projects every lockstep package of the release matrix', () => {
    const version = (JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8')) as { version: string }).version;
    const projection = projectRelease(readProjectionInput(repoRoot, nextVersions(version).patch));

    expect(projection.packages.filter(pkg => pkg.role !== 'legacy-shim').map(pkg => pkg.name)).toEqual(
      LOCKSTEP_PACKAGES.map(pkg => pkg.name),
    );
    expect(projection.findings.filter(finding => finding.severity === 'error')).toEqual([]);
  });
});
