// @vitest-environment node
import { readFileSync } from 'node:fs';

import { buildProfileDocument } from '../../packages/exojs-bench/src/profile/document';
import type { BenchProfileDocument, ReleaseQualification } from '../../packages/exojs-bench/src/profile/schema';
import { computeProfileSignature } from '../../packages/exojs-bench/src/profile/signature';
import { validateBenchProfile } from '../../scripts/verify-bench-results';
import { benchmarkReleaseLabel, benchProfiles } from '../../site/src/lib/bench-profiles';

const historical = JSON.parse(
  readFileSync(new URL('../../packages/exojs-bench/results/rtx-5070-ti-windows-11-chromium.json', import.meta.url), 'utf8'),
) as BenchProfileDocument;

const qualification: ReleaseQualification = {
  tag: `v${historical.profile.engineVersion}`,
  execution: {
    source: {
      commit: 'a'.repeat(40),
      tree: 'b'.repeat(40),
      dirty: false,
      trackedDiffSha256: 'c'.repeat(64),
      workspaceLockSha256: 'd'.repeat(64),
    },
    runtime: { kind: 'production-esm', fingerprintSha256: 'e'.repeat(64), workloadSha256: 'f'.repeat(64) },
  },
  gpu: 'NVIDIA GeForce RTX 5070 Ti',
  driver: 'NVIDIA 621.47',
  power: 'Balanced',
  loadPolicy: { stabilityMs: 15_000, idle: { cpu: 15, gpu: 10 }, idleTimeoutMs: null, measurement: 'coverage-only', retries: 1 },
  contaminatedAttempts: 1,
  protocols: { rendering: '1'.repeat(16), physics: '2'.repeat(16), competitive: '3'.repeat(64) },
  evidence: Array.from({ length: 9 }, () => ({ resultSha256: '4'.repeat(64), loadSha256: '5'.repeat(64) })),
};

const profile = () => {
  const rendering = historical.rendering!;
  const physics = historical.physics!;
  const libraries = (input: typeof rendering.libraries) => input.map(entry => ({ ...entry, resolvedFrom: '' }));

  return buildProfileDocument(
    {
      rendering: {
        ...rendering,
        execution: qualification.execution,
        runs: rendering.runs.map(run => run.provenance),
        libraries: libraries(rendering.libraries),
      },
      physics: { ...physics, execution: qualification.execution, libraries: libraries(physics.libraries) },
    },
    qualification,
  );
};

test('generates a deterministic validated profile that the website labels by exact revision', () => {
  const generated = profile();
  expect(profile()).toEqual(generated);
  expect(generated.profile.slug).toBe(`${historical.profile.slug}-v${historical.profile.engineVersion.replaceAll('.', '-')}-aaaaaaaaaaaa`);
  expect(validateBenchProfile(JSON.parse(JSON.stringify(generated)), `${generated.profile.slug}.json`)).toEqual([]);
  expect(benchmarkReleaseLabel(generated)).toBe(`Release ${qualification.tag} (aaaaaaaaaaaa)`);
  expect(benchProfiles.find(document => document.profile.slug === historical.profile.slug)).toBeDefined();
  expect(benchmarkReleaseLabel(historical)).toContain('historical measurement');
});

test('rejects stale or missing release qualification even with a recomputed signature', () => {
  const generated = profile();
  const relabelled = { ...generated, qualification: { ...qualification, tag: 'v0.21.0', evidence: [] } };
  const signed = { ...relabelled, signature: { algorithm: 'sha256', value: computeProfileSignature(relabelled) } };
  expect(validateBenchProfile(signed, `${generated.profile.slug}.json`)).toEqual(
    expect.arrayContaining([
      expect.stringContaining('does not identify the measured release version'),
      expect.stringContaining('per-attempt evidence'),
    ]),
  );
  expect(benchmarkReleaseLabel(signed)).toContain('release build unverified');
});
