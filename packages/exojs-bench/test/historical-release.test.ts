// @vitest-environment node
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  HISTORICAL_IDENTITY_REJECTION,
  HISTORICAL_PROTOCOL,
  type HistoricalFile,
  type HistoricalReleaseInput,
  type HistoricalSegment,
  readHistoricalRelease,
  writeHistoricalReleaseReport,
} from '../src/historical/release';
import { PHYSICS_ARMS } from '../src/physics/arms';
import { resolvePhysicsMatrix } from '../src/physics/driver';
import { computeProfileSignature } from '../src/profile/signature';
import { resolveMatrixCells } from '../src/rendering/driver';
import { sha256 } from '../src/shared/execution';
import { resolveDomainPlan } from '../src/suite/domainPlan';
import type { RunPlan } from '../src/suite/plan';
import { readBenchmarkSession } from '../src/unified/evidence';

// Identity has its own real Git/archive tests. These synthetic segment fixtures never claim physical evidence.
vi.mock('../src/historical/identity', () => ({
  verifyHistoricalIdentity: () => ({ runtime: { tag: 'v0.21.0' }, harness: { synthetic: true } }),
}));

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});
const gpu = { model: 'NVIDIA GeForce RTX 5070 Ti', driver: '621.47' };
const host = {
  os: 'win32 10.0.26200',
  cpu: 'Intel Core i7 13700K',
  logicalCpus: 24,
  totalMemoryBytes: 32 * 1024 ** 3,
  nodeVersion: 'v24.23.0',
  machine: 'win32/x64: Intel Core i7 13700K; RAM 34359738368 bytes',
  driver: 'synthetic recorded driver',
  power: 'synthetic recorded power',
  background: 'UNVERIFIED',
};
const clock = { resolutionMs: 0.001, crossOriginIsolated: true };
const platformVersion = { major: 11, source: 'detected' as const, evidence: 'synthetic test' };
const prerelease = { value: false, source: 'detected' as const, evidence: 'synthetic test' };
const libraryNames = [
  '@codexo/exojs',
  'pixi.js',
  'phaser',
  'excalibur',
  'matter-js',
  'planck',
  '@dimforge/rapier2d-compat',
  '@newkrok/nape-js',
  'playwright',
  'vite',
  '@pixi/layout',
  '@pixi/tilemap',
  'yoga-layout',
];
const toolchain = libraryNames.map(name => ({ name, version: name === '@codexo/exojs' ? '0.21.0' : '1.0.0' }));
const libraries = (names: readonly string[]) =>
  names.map(name => ({ name, version: name.startsWith('@codexo/exojs') ? '0.21.0' : '1.0.0', resolvedFrom: 'synthetic' }));
const workloads: ReadonlyArray<readonly [string, number]> = [
  ['static-heavy', 10000],
  ['dynamic-heavy', 10000],
  ['deep-hierarchy', 10000],
  ...[0, 1, 10, 25, 50, 75, 100].map(rate => [`dirty-${rate}`, 10000] as const),
  ['dynamic-all', 10000],
  ['batch-breaking', 5000],
  ['batch-breaking-atlased', 5000],
  ['fill-layers', 32],
  ['mixed-blend', 5000],
  ['scrolling-world', 10000],
  ['tilemap-scroll', 100000],
  ['tilemap-edit', 100000],
  ['text-static', 1000],
  ['text-dynamic', 1000],
  ['particles-draw', 10000],
  ['lifecycle-churn', 5000],
];

const fixture = () => {
  const root = mkdtempSync(join(tmpdir(), 'exojs-historical-segments-'));
  roots.push(root);

  const file = (name: string, value: unknown, raw = false): HistoricalFile => {
    const bytes = raw ? String(value) : JSON.stringify(value);
    writeFileSync(join(root, name), bytes);

    return { path: name, sha256: sha256(bytes) };
  };

  const patch = file('recorded.patch', 'synthetic identity fixture', true);
  const execution = {
    source: {
      commit: 'adf3b4fbd7e5735094a61661b8d4720cae8772c7',
      tree: '00cdd358a5819a5e5ee980623f6aed06eb45f1cd',
      dirty: true,
      trackedDiffSha256: patch.sha256,
      workspaceLockSha256: 'a'.repeat(64),
    },
    runtime: {
      kind: 'production-esm' as const,
      fingerprintSha256: '13aa944d3792905efee0ea28a80afbd6df1e711039b925159ea2c65bcb957ea1',
      workloadSha256: '99c92bcb73a61cd79ea9b1ce48aded5cc0a65f51171c94f72552020cb1342e67',
    },
  };
  const iso = (ms: number) => new Date(Date.UTC(2026, 11, 8) + ms).toISOString();
  const policy = { stabilityMs: 10000, idle: { cpu: 15, gpu: 10 }, idleTimeoutMs: null, measurement: 'coverage-only', retries: 1 };
  const release = file('release.json', {
    version: '0.21.0',
    tag: 'v0.21.0',
    execution,
    gpu,
    qualify: true,
    smoke: false,
    repetitions: 3,
    loadPolicy: policy,
    startedAt: iso(0),
    toolchain,
  });
  const journal: object[] = [];
  const segments: HistoricalSegment[] = [];
  const referenceRendering = resolveDomainPlan(new Map([['suite', 'reference']]), 'rendering', false);
  const referencePhysics = resolveDomainPlan(new Map([['suite', 'reference']]), 'physics', false);
  const competitive: RunPlan = {
    meta: {
      suite: 'full',
      planId: 'exojs-comparison',
      planRevision: 1,
      planHash: 'synthetic',
      domain: 'rendering',
      extreme: false,
      exploratory: true,
    },
    workloads: workloads.map(([scenarioId, value]) => ({
      scenarioId,
      loadId: `n${value}`,
      value,
      unit: 'sprites',
      primary: false,
      extreme: false,
    })),
    missingScenarios: [],
  };

  for (let index = 0; index < 9; index++) {
    const domain = (['rendering', 'physics', 'competitive'] as const)[index % 3]!;
    const repetition = Math.floor(index / 3);
    const offset = index * 30000;
    const attempt = `${domain}-${repetition + 1}-attempt-1`;
    const browser = {
      browser: 'chromium',
      browserVersion: '153.0.8010.12',
      engineVersion: '0.21.0',
      timestamp: iso(offset + 13000),
      clock,
      prerelease,
    };
    let report: object;

    if (domain === 'physics') {
      report = {
        execution,
        plan: referencePhysics.meta,
        provenance: {
          ...browser,
          host: { os: host.os, cpu: host.cpu, cpuCount: host.logicalCpus, arch: 'x64', platformVersion },
          fixedDelta: 1 / 60,
          caveats: ['Synthetic fixture uses equal simulated steps.'],
        },
        libraries: libraries(['@codexo/exojs/physics/2d', 'matter-js', 'planck', '@dimforge/rapier2d-compat', '@newkrok/nape-js']),
        results: resolvePhysicsMatrix(PHYSICS_ARMS, referencePhysics).map(spec => ({
          spec: { ...spec, rawSamples: true },
          status: 'ok',
          stepMsMedian: 1,
          stepMsP95: 1,
          stepSamplesMs: Array.from({ length: spec.timedSteps }, () => 1),
          stepsPerSample: 1,
          structural: { bodyCount: spec.bodyCount, contactCount: 0, jointCount: 0, rayHits: 0 },
        })),
      };
    } else {
      const specs =
        domain === 'rendering'
          ? resolveMatrixCells({ plan: referenceRendering, backends: ['webgl2', 'webgpu'] })
          : resolveMatrixCells({
              plan: competitive,
              backends: ['webgl2', 'webgpu'],
              selection: { engines: ['exojs', 'pixi', 'phaser'], configs: ['current', 'retained', 'default', 'culled', 'webgl2'] },
              sampling: { profile: 'timing', timedFrames: 300, warmupFrames: 90, cycles: 1, orderSeed: 0xc0ffee + repetition },
            });
      const outcome = {
        ...(domain === 'rendering' ? { execution, plan: referenceRendering.meta } : {}),
        libraries: libraries(['pixi.js', 'phaser', 'excalibur']),
        provenance: (['webgl2', 'webgpu'] as const).map(backend => ({
          ...browser,
          backend,
          os: host.os,
          platformVersion,
          adapter: backend === 'webgl2' ? 'ANGLE (NVIDIA, NVIDIA GeForce RTX 5070 Ti, D3D11)' : 'NVIDIA 0x10de',
          headless: true,
          software: false,
          flags: [],
        })),
        results: specs.map(spec => ({
          spec: { ...spec, rawSamples: true },
          status: 'ok',
          cpuMsMedian: 1,
          cpuMsP95: 1,
          cpuSamplesMs: Array.from({ length: spec.timedFrames }, () => 1),
          clock,
          frameMsMedian: null,
          frameMsP95: null,
          queueMsMedian: null,
          queueMsP95: null,
          structural: { drawCalls: 1, textureBinds: 1, bufferUploads: 0 },
        })),
      };
      report =
        domain === 'rendering'
          ? outcome
          : {
              schemaVersion: 1,
              runId: `synthetic-${repetition}`,
              runIndex: repetition,
              protocolHash: HISTORICAL_PROTOCOL.competitive.hash,
              startedAt: iso(offset + 11500),
              finishedAt: iso(offset + 16500),
              source: execution.source,
              runtime: execution.runtime,
              sourceAfter: execution.source,
              host,
              outcome,
              error: null,
            };
    }

    const result = file(`${attempt}-result.json`, report);
    const samples = [
      ...Array.from({ length: 11 }, (_, i) => ({
        phase: 'preflight',
        time: offset + i * 1000,
        at: iso(offset + i * 1000),
        cpu: 1,
        gpu: { ...gpu, percent: 1 },
      })),
      { phase: 'started', time: offset + 11000, at: iso(offset + 11000) },
      ...Array.from({ length: 5 }, (_, i) => ({
        phase: 'measurement',
        time: offset + 12000 + i * 1000,
        at: iso(offset + 12000 + i * 1000),
        cpu: 90,
        gpu: { ...gpu, percent: 99 },
      })),
      { phase: 'finished', time: offset + 17000, at: iso(offset + 17000), issue: null },
    ];
    const load = file(`${attempt}-load.jsonl`, `${samples.map(sample => JSON.stringify(sample)).join('\n')}\n`, true);
    const command = file(`${attempt}-command.json`, { status: 0, signal: null, durationMs: 5900, timedOut: false, aborted: false });
    journal.push(
      { path: attempt, status: 'started', at: iso(offset + 10500) },
      { path: attempt, status: 'accepted', reason: null, loadSha256: load.sha256, at: iso(offset + 18000) },
    );
    segments.push({ domain, repetition, attempt, result, load, command });
  }

  const input: HistoricalReleaseInput = {
    schemaVersion: 1,
    kind: 'exojs-historical-release',
    release,
    environment: file('environment.json', host),
    journal: file('attempts.jsonl', `${journal.map(entry => JSON.stringify(entry)).join('\n')}\n`, true),
    finished: file('finished.json', {
      status: 'failed',
      failure: `Invalid release profile:\n${HISTORICAL_IDENTITY_REJECTION}`,
      contaminatedAttempts: 0,
      finishedAt: iso(9 * 30000),
    }),
    patch,
    runtimeTarball: file('runtime.tgz', 'synthetic identity fixture', true),
    runtimeInventory: file('inventory.json', []),
    segments,
  };

  const save = (next = input) => {
    file('historical.json', next);

    return join(root, 'historical.json');
  };

  const mutate = (ref: HistoricalFile, change: (value: any) => void): HistoricalFile => {
    const value: any = JSON.parse(readFileSync(join(root, ref.path), 'utf8'));
    change(value);

    return file(ref.path, value);
  };

  return { root, input, file, save, mutate };
};

describe('preserved original release segments (synthetic identities)', () => {
  it('derives a historical profile without changing raw bytes or claiming current qualification', () => {
    const f = fixture();
    const before = f.input.segments.map(segment => readFileSync(join(f.root, segment.result.path)));
    const receipt = readHistoricalRelease(f.save());
    expect(receipt.blockers).toEqual([]);
    expect(receipt.status).toBe('qualified-historical');
    expect(receipt.originalProfilePresent).toBe(false);
    expect(receipt.originalExecution?.source.dirty).toBe(true);
    expect(receipt.originalExecution?.runtime).not.toHaveProperty('revision');
    expect(receipt.segments).toHaveLength(9);
    expect(receipt.derivedProfile?.profile.runs).toBe(3);
    expect(() => readBenchmarkSession(f.save())).toThrow(/Historical evidence retains its original reader/);
    f.input.segments.forEach((segment, index) => expect(readFileSync(join(f.root, segment.result.path))).toEqual(before[index]));
    writeHistoricalReleaseReport(receipt, join(f.root, 'derived'));
    writeHistoricalReleaseReport(receipt, join(f.root, 'derived'));
  });

  it('compares an optional original profile canonically with the rebuilt raw aggregate', () => {
    const f = fixture();
    const first = readHistoricalRelease(f.save());
    expect(first.blockers).toEqual([]);
    const profile = f.file('profile.json', first.derivedProfile);
    expect(readHistoricalRelease(f.save({ ...f.input, profile })).status).toBe('qualified-historical');
    const changed = f.mutate(profile, value => {
      value.profile.measuredAt = '2026-01-01T00:00:00Z';
      value.signature.value = computeProfileSignature(value);
    });
    expect(readHistoricalRelease(f.save({ ...f.input, profile: changed })).blockers.join()).toMatch(/canonically match/);
  });

  it.each(['timedOut', 'aborted', 'cleanupError', 'signal', 'durationMs'] as const)('rejects invalid original command %s', field => {
    const f = fixture();
    const segments = [...f.input.segments];
    segments[0] = {
      ...segments[0]!,
      command: f.mutate(segments[0]!.command, value => {
        value[field] = field === 'durationMs' ? -1 : field === 'signal' ? 'SIGTERM' : field === 'cleanupError' ? 'surviving child' : true;
      }),
    };
    expect(readHistoricalRelease(f.save({ ...f.input, segments })).blockers.join()).toMatch(/command receipt/);
  });

  it('rejects changed original sample settings instead of upgrading them to the new protocol', () => {
    const f = fixture();
    const segments = [...f.input.segments];
    segments[0] = {
      ...segments[0]!,
      result: f.mutate(segments[0]!.result, value => {
        value.results[0].spec.timedFrames = 301;
      }),
    };
    expect(readHistoricalRelease(f.save({ ...f.input, segments })).status).toBe('blocked');
  });

  it('rejects missing input and directs recovery to preserved artifacts', () => {
    const f = fixture();
    rmSync(join(f.root, f.input.segments[0]!.load.path));
    expect(readHistoricalRelease(f.save()).blockers.join()).toMatch(/original bytes.*do not reacquire/);
  });

  it('rejects rehashed provenance from another competitive host or library build', () => {
    const f = fixture();
    const segments = [...f.input.segments];
    segments[2] = {
      ...segments[2]!,
      result: f.mutate(segments[2]!.result, value => {
        value.host.power = 'another power policy';
      }),
    };
    expect(readHistoricalRelease(f.save({ ...f.input, segments })).blockers.join()).toMatch(/worker host/);
    segments[2] = {
      ...segments[2]!,
      result: f.mutate(segments[2]!.result, value => {
        value.host.power = host.power;
        value.outcome.libraries[0].version = '9.9.9';
      }),
    };
    expect(readHistoricalRelease(f.save({ ...f.input, segments })).blockers.join()).toMatch(/toolchain version/);
  });

  it.each(['libraries', 'timestamp', 'delta', 'short-samples', 'reversed-worker', 'missing-source-after'] as const)(
    'rejects a rehashed %s defect in the original evidence',
    defect => {
      const f = fixture();
      const segments = [...f.input.segments];
      const index = defect === 'delta' ? 1 : 2;
      segments[index] = {
        ...segments[index]!,
        result: f.mutate(segments[index]!.result, value => {
          if (defect === 'libraries') {
            value.outcome.libraries = [];
          }

          if (defect === 'timestamp') {
            value.outcome.provenance[0].timestamp = '2026-01-01T00:00:00Z';
          }

          if (defect === 'delta') {
            value.provenance.fixedDelta = 1 / 30;
          }

          if (defect === 'short-samples') {
            value.outcome.results[0].cpuSamplesMs = [1];
          }

          if (defect === 'reversed-worker') {
            [value.startedAt, value.finishedAt] = [value.finishedAt, value.startedAt];
          }

          if (defect === 'missing-source-after') {
            delete value.sourceAfter;
          }
        }),
      };
      expect(readHistoricalRelease(f.save({ ...f.input, segments })).status).toBe('blocked');
    },
  );

  it('replays load continuity even after the result, load and accepted journal hashes are updated', () => {
    const f = fixture();
    const segments = [...f.input.segments];
    const original = segments[0]!;
    const rows = readFileSync(join(f.root, original.load.path), 'utf8')
      .trim()
      .split('\n')
      .map(line => JSON.parse(line) as { time: number });
    rows[12]!.time += 100000;
    const load = f.file(original.load.path, `${rows.map(row => JSON.stringify(row)).join('\n')}\n`, true);
    segments[0] = { ...original, load };
    const entries = readFileSync(join(f.root, f.input.journal.path), 'utf8')
      .trim()
      .split('\n')
      .map(line => JSON.parse(line) as { loadSha256?: string });
    entries[1]!.loadSha256 = load.sha256;
    const journal = f.file(f.input.journal.path, `${entries.map(row => JSON.stringify(row)).join('\n')}\n`, true);
    expect(readHistoricalRelease(f.save({ ...f.input, segments, journal })).blockers.join()).toMatch(/coverage|interrupted/);
  });

  it('preserves accepted contamination recovery within the original retry policy', () => {
    const f = fixture();
    const segments = [...f.input.segments];
    const first = segments[0]!;
    segments[0] = { ...first, attempt: 'rendering-1-attempt-2' };
    const entries = readFileSync(join(f.root, f.input.journal.path), 'utf8')
      .trim()
      .split('\n')
      .map(line => JSON.parse(line) as { path: string });
    entries[0]!.path = segments[0].attempt;
    entries[1]!.path = segments[0].attempt;
    const journal = f.file(
      f.input.journal.path,
      `${[
        { path: 'rendering-1-attempt-1', status: 'started', at: '2026-12-08T00:00:01.000Z' },
        {
          path: 'rendering-1-attempt-1',
          status: 'contaminated',
          at: '2026-12-08T00:00:09.000Z',
          reason: 'Monitoring coverage lost',
          loadSha256: 'b'.repeat(64),
        },
        ...entries,
      ]
        .map(row => JSON.stringify(row))
        .join('\n')}\n`,
      true,
    );
    const finished = f.mutate(f.input.finished, value => {
      value.contaminatedAttempts = 1;
    });
    expect(readHistoricalRelease(f.save({ ...f.input, segments, journal, finished })).status).toBe('qualified-historical');
    const release = f.mutate(f.input.release, value => {
      value.loadPolicy.retries = 0;
    });
    expect(readHistoricalRelease(f.save({ ...f.input, segments, journal, finished, release })).status).toBe('blocked');
  });

  it('retains the unfavorable original budget exits in all three repetitions', () => {
    const f = fixture();
    const segments = f.input.segments.map(segment =>
      segment.domain !== 'rendering'
        ? segment
        : {
            ...segment,
            result: f.mutate(segment.result, value => {
              for (const cell of value.results as Array<{
                spec: { engine: string; archetype: string; nodeCount: number };
                status: string;
                note: string;
                cpuSamplesMs: number[];
                cpuMsMedian: number;
                cpuMsP95: number;
              }>) {
                if (
                  cell.spec.engine === 'excalibur' &&
                  cell.spec.nodeCount === 100000 &&
                  ['static-heavy', 'dynamic-all'].includes(cell.spec.archetype)
                ) {
                  cell.status = 'exceeded';
                  cell.note = 'Original frame budget reached';
                  cell.cpuSamplesMs = [200, 210, 220];
                  cell.cpuMsMedian = 210;
                  cell.cpuMsP95 = 220;
                }
              }
            }),
          },
    );
    const receipt = readHistoricalRelease(f.save({ ...f.input, segments }));
    expect(receipt.blockers).toEqual([]);
    expect(receipt.segments?.filter(segment => segment.domain === 'rendering').map(segment => segment.exceeded)).toEqual([2, 2, 2]);
  });

  it('rejects recycled result files across independent repetitions', () => {
    const f = fixture();
    const segments = [...f.input.segments];
    segments[3] = { ...segments[3]!, result: segments[0]!.result };
    expect(readHistoricalRelease(f.save({ ...f.input, segments })).blockers.join()).toMatch(/reuse/);
  });

  it('retains the original finalizer failure only when it is the exact identity blocker', () => {
    const f = fixture();
    const finished = f.mutate(f.input.finished, value => {
      value.failure = 'Physics subprocess crashed';
    });
    expect(readHistoricalRelease(f.save({ ...f.input, finished })).blockers.join()).toMatch(/finalizer failed/);
  });

  it('refuses to overwrite any existing original artifact while writing reports', () => {
    const f = fixture();
    f.file('historical-receipt.json', 'original preserved bytes', true);
    expect(() => writeHistoricalReleaseReport(readHistoricalRelease(f.save()), f.root)).toThrow(/Refusing to overwrite/);
    expect(readFileSync(join(f.root, 'historical-receipt.json'), 'utf8')).toBe('original preserved bytes');
  });
});
