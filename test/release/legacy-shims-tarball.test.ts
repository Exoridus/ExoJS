/**
 * Retired runtime packages forward a supported Core's bindings without side
 * effects and type-check under both TypeScript resolutions. A build outside the
 * shim peer line must fail installation with the shims.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  createConsumerProject,
  importSideEffectProbe,
  legacyShimConsumerSource,
  legacyShimIdentityProbe,
  packPackage,
  resolveLegacyShimCore,
  runNodeCheck,
  typecheckConsumer,
} from '../../scripts/release/external-consumers';
import { LEGACY_SHIMS } from '../../scripts/release/lockstep-packages';
import { corePackageDir, repoRoot, runsAgainstBuild } from '../support/hybrid-runtime-package';

describe.runIf(runsAgainstBuild(['dist/esm/index.js']))('legacy shims: installed next to the Core tarball', () => {
  let consumer: ReturnType<typeof createConsumerProject>;

  beforeAll(() => {
    const staging = mkdtempSync(join(tmpdir(), 'exo-legacy-shims-'));

    try {
      const shims = LEGACY_SHIMS.map(shim => packPackage(resolve(repoRoot, shim.dir), staging));
      const core = resolveLegacyShimCore(corePackageDir, packPackage(corePackageDir, staging), shims);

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
