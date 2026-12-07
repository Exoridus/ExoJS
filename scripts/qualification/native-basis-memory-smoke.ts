/** Small protocol and evidence-integrity regressions; these observations are not performance evidence. */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

import {
  type MemoryCase,
  type MemoryChildResult,
  type MemoryFixture,
  memoryHash,
  type MemoryOutput,
} from './native-basis-memory-common.ts';

const output = resolve('.workspace/native-basis-memory-smoke.json');
const argumentsForSmoke = [
  '--import',
  'tsx',
  'scripts/qualification/native-basis-memory.ts',
  '--inputs',
  'test/fixtures/basis-native/corpus',
  '--files',
  'detail-64x64-uastc-zstd.ktx2,atlas-64x64-etc1s.ktx2',
  '--targets',
  '6,13',
  '--repetitions',
  '1',
  '--output',
  output,
];
const smoke = spawnSync(process.execPath, argumentsForSmoke, { encoding: 'utf8', timeout: 60000 });
assert.equal(smoke.status, 0, `${smoke.error?.message ?? ''}\n${smoke.stderr}\n${smoke.stdout}`);
const report = JSON.parse(readFileSync(output, 'utf8')) as {
  status: string;
  expectedManifestSha256: string;
  expected: Array<{ file: string; target: number; output: MemoryOutput }>;
  provenance: { fixtures: MemoryFixture[] };
  cases: MemoryChildResult[];
};
assert.equal(report.status, 'complete');
assert.equal(report.cases.length, 8);
assert.equal(report.expected.length, 4);
assert.equal(new Set(report.cases.map(item => item.pid)).size, 8);
assert.equal(report.expectedManifestSha256, memoryHash(new TextEncoder().encode(JSON.stringify(report.expected))));

for (const item of report.cases) {
  assert.equal(item.snapshots.length, 12);
  assert.equal(new Set(item.snapshots.map(snapshot => snapshot.phase)).size, 12);
  assert.equal(item.transferDetached, true);
  assert.equal(item.inputSha256Before, item.inputSha256After);
  assert.deepEqual(item.output, report.expected.find(expected => expected.file === item.file && expected.target === item.target)?.output);

  for (const snapshot of item.snapshots) {
    assert.equal(snapshot.pid, item.pid);
    assert.equal(snapshot.maxRssBytes, snapshot.maxRssKiB * 1024);
    assert.equal(snapshot.isMainThread, snapshot.threadId === 0);
    assert.ok(snapshot.maxRssBytes <= item.peakThroughTerminationBytes);
  }
}

const fixture = report.provenance.fixtures.find(item => item.mode === 'uastc-zstd')!;
const directory = resolve('.workspace/native-basis-memory-harness');
const specification: MemoryCase = {
  implementation: 'native',
  repetition: 0,
  fixture,
  input: resolve('test/fixtures/basis-native/corpus', fixture.file),
  target: 6,
  wrapper: resolve(directory, 'memory-worker.mjs'),
  bootstrap: resolve(directory, 'bootstrap.mjs'),
  entry: resolve(directory, 'native.mjs'),
  wasm: resolve('src/assets/factories/basis/basis_transcoder.wasm'),
  expected: report.expected.find(item => item.file === fixture.file && item.target === 6)!.output,
};
const contradictoryMetadata: ReadonlyArray<Partial<MemoryFixture>> = [
  { width: fixture.width + 1 },
  { height: fixture.height + 1 },
  { alpha: !fixture.alpha },
  { srgb: !fixture.srgb },
  { mode: 'uastc' },
];

for (const contradiction of contradictoryMetadata) {
  const result = spawnSync(
    process.execPath,
    [resolve(directory, 'memory-child.mjs'), JSON.stringify({ ...specification, fixture: { ...fixture, ...contradiction } })],
    { encoding: 'utf8', timeout: 10000 },
  );
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Memory fixture metadata contradicts its parsed KTX2 descriptor/);
  assert.ok(!result.stdout.includes('MEMORY_RESULT'));
}

const failedPreparation = resolve('.workspace/native-basis-memory-failed-preparation.json');
writeFileSync(failedPreparation, JSON.stringify({ status: 'complete', obsoleteEvidence: true }));
const failure = spawnSync(
  process.execPath,
  [
    '--import',
    'tsx',
    'scripts/qualification/native-basis-memory.ts',
    '--inputs',
    `.workspace/native-basis-memory-missing-manifest-${process.pid}`,
    '--output',
    failedPreparation,
  ],
  { encoding: 'utf8', timeout: 10000 },
);
assert.notEqual(failure.status, 0);
const failed = JSON.parse(readFileSync(failedPreparation, 'utf8')) as {
  status: string;
  failure: string;
  completedAt: string;
  obsoleteEvidence?: boolean;
};
assert.equal(failed.status, 'failed');
assert.match(failed.failure, /ENOENT/);
assert.ok(Number.isFinite(Date.parse(failed.completedAt)));
assert.equal(failed.obsoleteEvidence, undefined);
console.info(
  'Memory harness smoke passed: 8 fresh children, 4 immutable oracles, 5 metadata rejections and failed-preparation evidence invalidation.',
);
