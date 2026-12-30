import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';

import { expect, it, vi } from 'vitest';

import { measure } from '../../scripts/release/measurement';

// Exercise real archive creation, extraction and retry. The hardware validator and
// remote service are boundaries. This fixture can never produce a GPU receipt.
const gh = vi.hoisted(() => vi.fn<(args: string[]) => string>());
vi.mock('node:child_process', async importOriginal => {
  const real = await importOriginal<typeof import('node:child_process')>();

  return {
    ...real,
    execFileSync: (program: string, args: string[]) => {
      if (program === 'tar') {
        return real.execFileSync('tar', args);
      }

      if (program === 'gh') {
        return gh(args);
      }

      throw new Error(`Already qualified. Unexpected invocation: ${program}`);
    },
  };
});
vi.mock('../../scripts/ci/trust', () => ({ useProduction: vi.fn() }));
vi.mock('../../packages/exojs-bench/src/shared/execution', () => ({ fingerprintProductionExecutable: () => 'fixture' }));
vi.mock('../../packages/exojs-bench/src/unified/evidence', () => ({
  readBenchmarkSession: () => ({ attempts: [{ evidence: { path: 'attempts/1' } }] }),
  validateUnifiedEvidence: () => ({ status: 'qualified' }),
}));
vi.mock('../../packages/exojs-bench/src/unified/release-result', () => ({
  RELEASE_BENCHMARK_RESULT: 'summary',
  renderReleaseBenchmark: (_session: unknown, digest: string) => JSON.stringify({ digest }),
}));
vi.mock('../../scripts/release/benchmark-evidence', () => ({
  benchmarkAssetNames: () => ({ archive: 'evidence.tar.gz', checksum: 'evidence.sha256' }),
  benchmarkEvidenceDraftTag: () => 'benchmark-evidence-v0.24.0',
  checkMeasuredRuntime: vi.fn(),
}));

it('resumes a draft after archive upload without rewriting the receipt, remeasuring or replacing existing assets', () => {
  const root = mkdtempSync(join(tmpdir(), 'exo-stage-'));
  const directory = join(root, '.release/measurements/revision/fixture');
  const file = join(directory, 'benchmark.json');
  const assets = new Map<string, Buffer>();
  let interrupted = false;
  let draft = true;
  let draftId = 42;
  let replaceAfterUpload = false;
  let flipAfterUpload = false;
  let flipAfterDownload = false;
  let corruptDigest = false;
  const stage = (): void => measure(root, '0.24.0', 'revision', true, true);

  try {
    mkdirSync(join(directory, 'attempts/1'), { recursive: true });
    writeFileSync(file, 'original');

    for (const name of ['attempt.json', 'result.json']) {
      writeFileSync(join(directory, 'attempts/1', name), '{}');
    }

    gh.mockImplementation(args => {
      if (args.at(-1)?.includes('[.id, .draft]')) {
        expect(args.at(-1)).toContain('benchmark-evidence-v0.24.0');

        return `${draftId}|${draft}`;
      }

      if (args.includes('--slurp')) {
        expect(args.at(-1)).toBe(`repos/Exoridus/ExoJS/releases/${draftId}/assets`);

        return JSON.stringify([
          [...assets].map(([name, data], index) => ({
            id: index + 1,
            name,
            size: data.length,
            state: 'uploaded',
            digest: corruptDigest ? 'sha256:wrong' : `sha256:${createHash('sha256').update(data).digest('hex')}`,
          })),
        ]);
      }

      if (args[1] === 'download') {
        expect(args[2]).toBe('benchmark-evidence-v0.24.0');
        const saved = args.at(-1)!;
        mkdirSync(saved);
        writeFileSync(join(saved, 'evidence.tar.gz'), assets.get('evidence.tar.gz')!);

        if (flipAfterDownload) {
          draft = false;
        }
      } else if (args[1] === 'upload') {
        expect(args[2]).toBe('benchmark-evidence-v0.24.0');
        const name = basename(args[3]!);

        if (!interrupted && name === 'evidence.sha256') {
          interrupted = true;

          throw new Error('Offline');
        }

        if (assets.has(name)) {
          throw new Error('Repeated upload');
        }

        assets.set(name, readFileSync(args[3]!));

        if (flipAfterUpload && name === 'evidence.sha256') {
          draft = false;
        }

        if (replaceAfterUpload && name === 'evidence.sha256') {
          draftId += 1;
        }
      } else {
        throw new Error('Unexpected GitHub operation');
      }

      return '';
    });
    expect(stage).toThrow('Offline');
    expect(assets.size).toBe(1);
    stage();
    stage();
    expect(assets.size).toBe(2);
    expect(readFileSync(file, 'utf8')).toBe('original');
    const summary = readFileSync(join(root, 'summary'), 'utf8');
    writeFileSync(file, 'changed');
    expect(stage).toThrow('Different draft evidence');
    expect(readFileSync(join(root, 'summary'), 'utf8')).toBe(summary);

    writeFileSync(file, 'original');
    rmSync(join(root, 'summary'));
    flipAfterDownload = true;
    expect(stage).toThrow('changed visibility');
    expect(existsSync(join(root, 'summary'))).toBe(false);

    draft = true;
    flipAfterDownload = false;
    assets.clear();
    flipAfterUpload = true;
    expect(stage).toThrow('changed visibility');
    expect(existsSync(join(root, 'summary'))).toBe(false);

    draft = true;
    flipAfterUpload = false;
    assets.clear();
    corruptDigest = true;
    expect(stage).toThrow('receipt');
    expect(existsSync(join(root, 'summary'))).toBe(false);

    corruptDigest = false;
    assets.clear();
    replaceAfterUpload = true;
    expect(stage).toThrow('identity');
    expect(existsSync(join(root, 'summary'))).toBe(false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
