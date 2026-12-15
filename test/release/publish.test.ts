import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { type CommandInvocation, type CommandResult, createRecordingRunner, fail, ok } from '../../scripts/release/command-runner';
import { integrityOf, PUBLISH_ORDER, type ReleaseManifest, sha256File } from '../../scripts/release/manifest';
import {
  classifyPublishFailure,
  defaultPublishOptions,
  npmErrorLine,
  type PublishOptions,
  publishRelease,
  renderPublishSummary,
} from '../../scripts/release/publish';

// ── Fixture: a staging dir with four real tarball files + a coherent manifest ──
let staging: string;
let manifest: ReleaseManifest;

const resolveArtifact = (file: string): string => join(staging, file);

const tarballName = (name: string): string => `${name.replace('@', '').replace('/', '-')}-0.13.0.tgz`;

const writeFixtureTarballs = (): ReleaseManifest => {
  const packages = PUBLISH_ORDER.map((name, i) => {
    const file = tarballName(name);
    // Distinct bytes per package so a swap would change the hash.
    writeFileSync(join(staging, file), `tarball-${name}-${i}-${'x'.repeat(64 + i)}`);
    const { sha256, bytes } = sha256File(join(staging, file));

    return { name, version: '0.13.0', file, sha256, bytes };
  });

  return {
    version: '0.13.0',
    revision: 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2',
    shortRevision: 'a1b2c3d',
    tag: 'v0.13.0',
    generatedAt: new Date().toISOString(),
    publishOrder: [...PUBLISH_ORDER],
    packages,
  };
};

beforeEach(() => {
  staging = mkdtempSync(join(tmpdir(), 'exo-release-'));
  manifest = writeFixtureTarballs();
});

afterEach(() => {
  rmSync(staging, { recursive: true, force: true });
});

// Helpers to read what npm calls happened.
const publishCalls = (invocations: CommandInvocation[]): CommandInvocation[] =>
  invocations.filter(i => i.command === 'npm' && i.args[0] === 'publish');
const distTagCalls = (invocations: CommandInvocation[]): CommandInvocation[] =>
  invocations.filter(i => i.command === 'npm' && i.args[0] === 'dist-tag');
const publishedPackages = (invocations: CommandInvocation[]): string[] => publishCalls(invocations).map(i => i.args[1]); // tarball path
const liveOptions = (): PublishOptions => ({ ...defaultPublishOptions('0.13.0'), dryRun: false, checkExisting: true });

describe('v0.22 publication evidence gate', () => {
  it('refuses real publication before any registry operation without final executable qualification', () => {
    const candidate = {
      ...manifest,
      version: '0.22.0',
      tag: 'v0.22.0',
      packages: manifest.packages.map(pkg => ({ ...pkg, version: '0.22.0' })),
    };
    const runner = createRecordingRunner(() => ok());
    const report = publishRelease(candidate, liveOptions(), runner, resolveArtifact);
    expect(report.ok).toBe(false);
    expect(report.abortReason).toContain('final-tag hardware evidence');
    expect(runner.invocations).toHaveLength(0);
  });

  it('keeps projected package dry runs possible without claiming release qualification', () => {
    const candidate = {
      ...manifest,
      version: '0.22.0',
      tag: 'v0.22.0',
      packages: manifest.packages.map(pkg => ({ ...pkg, version: '0.22.0' })),
    };
    const runner = createRecordingRunner(invocation => (invocation.args[0] === 'view' ? fail('E404') : ok()));
    const report = publishRelease(candidate, defaultPublishOptions('0.22.0'), runner, resolveArtifact);
    expect(report.ok).toBe(true);
    expect(publishCalls(runner.invocations).every(invocation => invocation.args.includes('--dry-run'))).toBe(true);
  });
});

/**
 * A registry that holds `published` at 0.13.0. Their integrity is the prepared
 * tarball's unless `integrity` answers otherwise (`undefined`: unreadable).
 */
const registry = (published: (name: string) => boolean, integrity?: (name: string) => string | undefined) =>
  createRecordingRunner(inv => {
    if (inv.args[0] !== 'view') {
      return ok();
    }

    const name = inv.args[1].slice(0, inv.args[1].lastIndexOf('@'));

    if (!published(name)) {
      return fail('E404');
    }

    if (inv.args[2] === 'dist.integrity') {
      const answer = integrity ? integrity(name) : integrityOf(resolveArtifact(tarballName(name)));

      return answer === undefined ? fail('ETIMEDOUT') : ok(`${answer}\n`);
    }

    return ok('0.13.0');
  });

describe('publishRelease — dry-run', () => {
  it('publishes every package to latest in PUBLISH_ORDER, every call carries --dry-run', () => {
    const runner = createRecordingRunner(inv => (inv.args[0] === 'view' ? fail('E404') : ok()));
    const report = publishRelease(manifest, defaultPublishOptions('0.13.0'), runner, resolveArtifact);

    expect(report.ok).toBe(true);
    expect(report.dryRun).toBe(true);

    const published = publishCalls(runner.invocations);
    expect(published).toHaveLength(PUBLISH_ORDER.length);
    // Tarball order reflects the canonical PUBLISH_ORDER (Core first).
    expect(published.map(i => i.args[1])).toEqual(PUBLISH_ORDER.map(name => resolveArtifact(tarballName(name))));

    for (const call of published) {
      expect(call.args).toContain('--dry-run');
      expect(call.args).toContain('--tag');
      expect(call.args[call.args.indexOf('--tag') + 1]).toBe('latest');
    }

    // No dist-tag calls - we publish directly to latest.
    expect(distTagCalls(runner.invocations)).toHaveLength(0);
  });
});

describe('publishRelease — live happy path', () => {
  it('publishes every package directly to latest', () => {
    const runner = createRecordingRunner(inv => (inv.args[0] === 'view' ? fail('E404') : ok()));
    const report = publishRelease(manifest, liveOptions(), runner, resolveArtifact);

    expect(report.ok).toBe(true);
    expect(report.packages.map(p => p.publish)).toEqual(PUBLISH_ORDER.map(() => 'published'));

    // No dist-tag promotion step - direct publish replaces the former staging→promote flow.
    expect(distTagCalls(runner.invocations)).toHaveLength(0);
  });
});

describe('publishRelease — idempotent resume', () => {
  it('skips versions already on the registry and still publishes the rest', () => {
    // Core already present with the prepared bytes; everything after it not.
    const runner = registry(name => name === '@codexo/exojs');
    const report = publishRelease(manifest, liveOptions(), runner, resolveArtifact);

    expect(report.ok).toBe(true);
    expect(report.packages[0].publish).toBe('already-published');
    expect(report.packages.slice(1).every(p => p.publish === 'published')).toBe(true);
    // Core was NOT re-published; every other package was, in order.
    expect(publishedPackages(runner.invocations)).toEqual(PUBLISH_ORDER.slice(1).map(name => resolveArtifact(tarballName(name))));
  });

  it('a fully-published release re-run publishes nothing', () => {
    const runner = registry(() => true);
    const report = publishRelease(manifest, liveOptions(), runner, resolveArtifact);

    expect(report.ok).toBe(true);
    expect(publishCalls(runner.invocations)).toHaveLength(0);
    expect(report.packages.every(p => p.publish === 'already-published')).toBe(true);
  });

  it('stops at a published version whose bytes differ from the prepared tarball, and publishes nothing after it', () => {
    const runner = registry(
      name => name === '@codexo/exojs' || name === '@codexo/exojs-tiled',
      name => (name === '@codexo/exojs-tiled' ? 'sha512-somethingElseEntirely==' : integrityOf(resolveArtifact(tarballName(name)))),
    );
    const report = publishRelease(manifest, liveOptions(), runner, resolveArtifact);

    expect(report.ok).toBe(false);
    expect(report.packages.slice(0, 3).map(p => p.publish)).toEqual(['already-published', 'conflict', 'not-attempted']);
    expect(report.packages[1].detail).toMatch(/different bytes/);
    expect(publishCalls(runner.invocations)).toHaveLength(0);
  });

  it('treats an unreadable integrity as unproven and retryable, never as identical or as a conflict', () => {
    const runner = registry(
      () => true,
      () => undefined,
    );
    const report = publishRelease(manifest, liveOptions(), runner, resolveArtifact);

    expect(report.ok).toBe(false);
    expect(report.packages[0]).toMatchObject({
      publish: 'failed',
      detail: expect.stringMatching(/cannot be proven identical/),
      failure: { kind: 'registry' },
    });
    expect(runner.invocations.filter(inv => inv.args[2] === 'dist.integrity')).toHaveLength(3);
    expect(publishCalls(runner.invocations)).toHaveLength(0);
  });
});

describe('publishRelease — failure diagnostics', () => {
  it('falls back to the last line when npm printed no error line', () => {
    expect(npmErrorLine('something\nwent wrong')).toBe('went wrong');
  });

  it.each([
    ['npm error code ENEEDAUTH\nnpm error need auth', 'authentication'],
    ['npm error code E403\nnpm error 403 Forbidden - PUT https://registry.npmjs.org/@codexo%2fexojs-tiled', 'permission'],
    ['npm error code E404\nnpm error 404 Not Found - PUT https://registry.npmjs.org/@codexo%2fexojs-new', 'not-found'],
    ['npm error code E403\nnpm error You cannot publish over the previously published versions: 0.13.0.', 'version-exists'],
    ['npm error code ETIMEDOUT\nnpm error network request failed', 'network'],
    ['npm error code E503\nnpm error 503 Service Unavailable', 'registry'],
    ['npm error something new', 'unknown'],
  ])('classifies %j as %s', (output, kind) => {
    expect(classifyPublishFailure(output, '@codexo/exojs-tiled').kind).toBe(kind);
  });

  it.each(['ENEEDAUTH', 'E401'])('preserves uncertainty about the cause of %s', code => {
    const failure = classifyPublishFailure(`npm error code ${code}`, '@codexo/exojs');

    expect(failure.kind).toBe('authentication');
    expect(failure.advice).toContain('could not authenticate');
    expect(failure.advice).not.toContain('received no credentials');
    expect(failure.advice).toContain('Read the full error');
  });

  it('does not infer a missing package name or a publisher cause from a publish E404', () => {
    const output = 'npm error code E404\nnpm error 404 Not Found - PUT https://registry.npmjs.org/@codexo%2fexojs';
    const failure = classifyPublishFailure(output, '@codexo/exojs');

    expect(failure.kind).toBe('not-found');
    expect(failure.advice).toContain('does not establish that the package name is absent');
    expect(failure.advice).toContain('Read the full error');
    expect(failure.advice).toContain('configured registry');
    expect(failure.advice).toContain('Trusted Publisher and permissions');
    expect(failure.advice).toContain('Only after confirming the whole name is absent and obtaining maintainer approval');
    const runner = createRecordingRunner(inv => (inv.args[0] === 'view' ? fail('E404') : fail(output)));
    const report = publishRelease(manifest, liveOptions(), runner, resolveArtifact);

    expect(report.ok).toBe(false);
    expect(report.packages[0]?.detail).toBe('404 Not Found - PUT https://registry.npmjs.org/@codexo%2fexojs');
    expect(report.packages[0]?.failure).toEqual(failure);
    expect(publishCalls(runner.invocations)).toHaveLength(1);
  });

  it("reports npm's own error line rather than its debug-log pointer", () => {
    const runner = createRecordingRunner(inv =>
      inv.args[0] === 'view'
        ? fail('E404')
        : fail(
            'npm notice Publishing to https://registry.npmjs.org/\nnpm error code E403\nnpm error 403 Forbidden - PUT https://registry.npmjs.org/@codexo%2fexojs\nnpm error A complete log of this run can be found in: /home/runner/.npm/_logs/x.log',
          ),
    );
    const report = publishRelease(manifest, liveOptions(), runner, resolveArtifact);

    expect(report.packages[0].detail).toBe('403 Forbidden - PUT https://registry.npmjs.org/@codexo%2fexojs');
  });

  it('attaches the classification to the failed package', () => {
    const runner = createRecordingRunner(inv =>
      inv.args[0] === 'view' ? fail('E404') : fail('npm error code E403\nnpm error 403 Forbidden'),
    );
    const report = publishRelease(manifest, liveOptions(), runner, resolveArtifact);

    expect(report.packages[0]).toMatchObject({
      publish: 'failed',
      failure: { kind: 'permission', advice: expect.stringContaining('Trusted Publisher') },
    });
  });

  it('summarises the run for the workflow, naming the per-package, non-atomic recovery', () => {
    const runner = registry(name => name === '@codexo/exojs');
    const partial = publishRelease(
      manifest,
      liveOptions(),
      createRecordingRunner(inv =>
        inv.args[0] === 'view' ? runner.run(inv) : fail('npm error code ETIMEDOUT\nnpm error network request failed'),
      ),
      resolveArtifact,
    );
    const summary = renderPublishSummary(partial, 'a1b2c3d');

    expect(summary).toContain('### npm publish v0.13.0 from a1b2c3d');
    expect(summary).toContain('| `@codexo/exojs` | 0.13.0 | already-published |');
    expect(summary).toMatch(/\| `@codexo\/exojs-tiled` \| 0\.13\.0 \| failed \| Transient network failure/);
    expect(summary).toMatch(/not atomic\. Re-run the failed jobs/);
  });
});

describe('publishRelease — partial failure stops the chain', () => {
  it('finds an existing later-package conflict before writing the missing Core', () => {
    const runner = createRecordingRunner(invocation => {
      if (invocation.args[1] === '@codexo/exojs-tiled@0.13.0') {
        return ok(invocation.args[2] === 'version' ? '0.13.0' : 'sha512-different');
      }

      return invocation.args[0] === 'view' ? fail('E404') : ok();
    });
    const report = publishRelease(manifest, liveOptions(), runner, resolveArtifact);
    expect(report.ok).toBe(false);
    expect(report.packages[1]?.publish).toBe('conflict');
    expect(report.packages[0]?.publish).toBe('not-attempted');
    expect(publishCalls(runner.invocations)).toHaveLength(0);
  });

  it('finds unreadable metadata for the last target before any publication', () => {
    const last = PUBLISH_ORDER.at(-1)!;
    const runner = createRecordingRunner(invocation =>
      invocation.args[1] === `${last}@0.13.0` ? fail('E503') : invocation.args[0] === 'view' ? fail('E404') : ok(),
    );
    const report = publishRelease(manifest, liveOptions(), runner, resolveArtifact);
    expect(report.ok).toBe(false);
    expect(report.packages.at(-1)?.publish).toBe('failed');
    expect(publishCalls(runner.invocations)).toHaveLength(0);
  });

  const failOn = (failedPkg: string) =>
    createRecordingRunner((inv): CommandResult => {
      if (inv.args[0] === 'view') {
        return fail('E404');
      }

      if (inv.args[0] === 'publish' && inv.args[1].includes(tarballName(failedPkg).replace('.tgz', ''))) {
        return fail('npm publish 403');
      }

      return ok();
    });

  it('Core fails → the adapters are never attempted, ok=false', () => {
    const runner = failOn('@codexo/exojs');
    const report = publishRelease(manifest, liveOptions(), runner, resolveArtifact);

    expect(report.ok).toBe(false);
    expect(report.packages[0].publish).toBe('failed');
    expect(report.packages[1].publish).toBe('not-attempted');
    expect(report.packages[2].publish).toBe('not-attempted');
    expect(report.packages[3].publish).toBe('not-attempted');
    expect(distTagCalls(runner.invocations)).toHaveLength(0);
    // Only the Core publish was attempted.
    expect(publishCalls(runner.invocations)).toHaveLength(1);
  });

  it('Tiled fails → Core published, Aseprite/LDtk never attempted, ok=false', () => {
    const runner = failOn('@codexo/exojs-tiled');
    const report = publishRelease(manifest, liveOptions(), runner, resolveArtifact);

    expect(report.ok).toBe(false);
    expect(report.packages[0].publish).toBe('published');
    expect(report.packages[1].publish).toBe('failed');
    expect(report.packages[2].publish).toBe('not-attempted');
    expect(report.packages[3].publish).toBe('not-attempted');
    expect(distTagCalls(runner.invocations)).toHaveLength(0);
  });

  it('LDtk fails → Core+Tiled+Aseprite published but chain stops, ok=false', () => {
    const runner = failOn('@codexo/exojs-ldtk');
    const report = publishRelease(manifest, liveOptions(), runner, resolveArtifact);

    expect(report.ok).toBe(false);
    // LDtk is index 3 (Core, Tiled, Aseprite published; LDtk fails; rest never attempted).
    const expected = PUBLISH_ORDER.map((_, i) => (i < 3 ? 'published' : i === 3 ? 'failed' : 'not-attempted'));
    expect(report.packages.map(p => p.publish)).toEqual(expected);
    expect(distTagCalls(runner.invocations)).toHaveLength(0);
  });
});

describe('publishRelease — build-once guarantee', () => {
  it('aborts before any npm call when a tarball drifted since prepare', () => {
    // Rewrite Core's tarball with same-length-but-different bytes after the
    // manifest was built - exercises content hashing, not just size.
    const original = readFileSync(join(staging, manifest.packages[0].file));
    const mutated = Buffer.from(original);
    mutated[0] ^= 0xff;
    writeFileSync(join(staging, manifest.packages[0].file), mutated);

    const runner = createRecordingRunner(() => ok());
    const report = publishRelease(manifest, liveOptions(), runner, resolveArtifact);

    expect(report.ok).toBe(false);
    expect(report.abortReason).toMatch(/artifact drift/);
    expect(report.abortReason).toContain('hash-mismatch');
    // Crucially: nothing was published - not a single npm invocation.
    expect(runner.invocations).toHaveLength(0);
  });

  it('aborts when a tarball is missing entirely', () => {
    rmSync(join(staging, manifest.packages[1].file));
    const runner = createRecordingRunner(() => ok());
    const report = publishRelease(manifest, liveOptions(), runner, resolveArtifact);

    expect(report.ok).toBe(false);
    expect(report.abortReason).toContain('missing');
    expect(runner.invocations).toHaveLength(0);
  });
});

describe('publishRelease — no false success', () => {
  it('allows unchecked package packing only in a dry run', () => {
    const runner = createRecordingRunner(() => ok());
    const report = publishRelease(manifest, { ...defaultPublishOptions('0.13.0'), checkExisting: false }, runner, resolveArtifact);
    expect(report.ok).toBe(true);
    expect(runner.invocations.filter(i => i.args[0] === 'view')).toHaveLength(0);
  });

  it('refuses to bypass the registry snapshot for real publication', () => {
    const runner = createRecordingRunner(() => ok());
    const report = publishRelease(manifest, { ...liveOptions(), checkExisting: false }, runner, resolveArtifact);
    expect(report.ok).toBe(false);
    expect(report.abortReason).toContain('cannot be disabled');
    expect(runner.invocations).toHaveLength(0);
  });
});
