/**
 * Retired runtime packages forward a supported Core's bindings without side
 * effects and type-check under both TypeScript resolutions. A build outside the
 * shim peer line must fail installation with the shims.
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  createConsumerProject,
  importSideEffectProbe,
  legacyShimConsumerSource,
  legacyShimIdentityProbe,
  packPackage,
  run,
  runNodeCheck,
  typecheckConsumer,
} from '../../scripts/release/external-consumers';
import { lineOf } from '../../scripts/release/legacy-shims';
import { LEGACY_SHIM_LINE, LEGACY_SHIMS } from '../../scripts/release/lockstep-packages';
import { corePackageDir, repoRoot, runsAgainstBuild } from '../support/hybrid-runtime-package';

describe.runIf(runsAgainstBuild(['dist/esm/index.js']))('legacy shims: installed next to the Core tarball', () => {
  let consumer: ReturnType<typeof createConsumerProject>;

  beforeAll(() => {
    const staging = mkdtempSync(join(tmpdir(), 'exo-legacy-shims-'));

    try {
      const { version } = JSON.parse(readFileSync(join(corePackageDir, 'package.json'), 'utf8')) as { version: string };
      const shims = LEGACY_SHIMS.map(shim => packPackage(resolve(repoRoot, shim.dir), staging));
      let core = packPackage(corePackageDir, staging);

      if (lineOf(version) !== LEGACY_SHIM_LINE || /^\d+\.\d+\.\d+-/.test(version)) {
        const rejected = createConsumerProject([core, ...shims]);

        try {
          expect(rejected.install.ok).toBe(false);
          expect(rejected.install.detail).toMatch(/^npm (?:error|ERR!) code ERESOLVE\b/);
        } finally {
          rmSync(rejected.dir, { recursive: true, force: true });
        }

        const compatibleVersion = `${LEGACY_SHIM_LINE}.0`;
        const archivedCore = run('npm', ['pack', `@codexo/exojs@${compatibleVersion}`, '--ignore-scripts', '--prefer-offline'], staging);

        if (archivedCore.code !== 0) {
          throw new Error(`Could not pack the published compatible Core:\n${archivedCore.output}`);
        }

        core = join(staging, `codexo-exojs-${compatibleVersion}.tgz`);
      }

      consumer = createConsumerProject([core, ...shims]);
      expect(consumer.install.detail ?? 'ok').toBe('ok');
      expect(consumer.install.ok).toBe(true);
    } finally {
      rmSync(staging, { recursive: true, force: true });
    }
  }, 240_000);

  afterAll(() => {
    if (consumer) {
      rmSync(consumer.dir, { recursive: true, force: true });
    }
  });

  it('forwards every binding of every entry, PhysicsDebugDraw included, from one Core', () => {
    const check = runNodeCheck(
      consumer.dir,
      'shim identity',
      'shim-identity.mjs',
      legacyShimIdentityProbe(LEGACY_SHIMS),
      'SHIM_IDENTITY_OK',
    );

    expect(check.detail ?? 'ok').toBe('ok');
    expect(check.ok).toBe(true);
  });

  it('creates no DOM access, timer, audio context, worker, registry entry or global on import', () => {
    const specifiers = LEGACY_SHIMS.flatMap(shim =>
      shim.entries.map(entry => (entry.entry === '.' ? shim.name : `${shim.name}/${entry.entry.slice(2)}`)),
    );
    const check = runNodeCheck(
      consumer.dir,
      'shim side effects',
      'shim-side-effects.mjs',
      importSideEffectProbe(specifiers),
      'NO_SIDE_EFFECTS',
    );

    expect(check.detail ?? 'ok').toBe('ok');
    expect(check.ok).toBe(true);
  });

  it.each(['bundler', 'nodenext'] as const)(
    'type-checks a strict %s consumer of the retired names without paths or skipLibCheck',
    resolution => {
      const check = typecheckConsumer(
        consumer.dir,
        'shim types',
        `shims-${resolution}`,
        legacyShimConsumerSource(LEGACY_SHIMS),
        resolution,
      );

      expect(check.detail ?? 'ok').toBe('ok');
      expect(check.ok).toBe(true);
    },
    120_000,
  );
});
