import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { vi } from 'vitest';

import { resolveMatrixCells } from '../src/rendering/plan';
import { type GateBaseline, gateCellId, isGuarded, selectGateCells } from '../src/rendering/structuralGate';

vi.mock('../src/shared/benchmarkLock', () => ({ withBenchmarkLock: (run: () => Promise<void>) => run() }));

const mocks = vi.hoisted(() => ({
  runMatrix: vi.fn(),
}));

vi.mock('../src/rendering/driver', () => ({ runMatrix: mocks.runMatrix, SOFTWARE_LAUNCH_FLAGS: [] }));

const committedBaseline = JSON.parse(readFileSync(resolve(import.meta.dirname, '../baselines/structural.json'), 'utf8')) as GateBaseline;
const candidates = resolveMatrixCells({
  backends: ['webgl2'],
  selection: { engines: ['exojs'], configs: ['current', 'retained'], nodeCounts: [200] },
  timedFramesOverride: 3,
});

describe('structural acquisition selection', () => {
  test('preserves every existing baseline guard without scheduling unguarded software work', () => {
    const selected = selectGateCells(candidates, committedBaseline);

    expect(candidates.some(cell => !isGuarded(cell.archetype))).toBe(true);
    expect(selected.map(gateCellId)).toEqual(committedBaseline.cells.map(gateCellId));
    expect(selected.every(cell => isGuarded(cell.archetype))).toBe(true);
    expect(selected.every(cell => cell.timedFrames === 3 && cell.warmupFrames > 0)).toBe(true);
  });

  test('limits comparison to existing guards and includes all guarded candidates only for explicit updates', () => {
    const subset = { ...committedBaseline, cells: committedBaseline.cells.slice(0, 1) };

    expect(selectGateCells(candidates, subset).map(gateCellId)).toEqual(subset.cells.map(gateCellId));
    expect(selectGateCells(candidates)).toEqual(candidates.filter(cell => isGuarded(cell.archetype)));
  });

  test('fails if a required guard is absent instead of silently narrowing coverage', () => {
    const requiredId = gateCellId(committedBaseline.cells[0]!);

    expect(() =>
      selectGateCells(
        candidates.filter(cell => gateCellId(cell) !== requiredId),
        committedBaseline,
      ),
    ).toThrow(requiredId);
  });

  test('rejects duplicate or unguarded baseline entries before acquisition', () => {
    const first = committedBaseline.cells[0]!;

    expect(() => selectGateCells(candidates, { ...committedBaseline, cells: [first, first] })).toThrow('Duplicate');
    expect(() => selectGateCells(candidates, { ...committedBaseline, cells: [{ ...first, archetype: 'batch-breaking' }] })).toThrow(
      'unguarded',
    );
  });
});

describe('structural gate CLI', () => {
  const originalArgv = process.argv;
  const originalExitCode = process.exitCode;
  let directory: string;

  afterEach(() => {
    rmSync(directory, { recursive: true, force: true });
    process.argv = originalArgv;
    process.exitCode = originalExitCode;
    vi.restoreAllMocks();
    vi.resetModules();
    vi.clearAllMocks();
  });

  test.each([
    ['no results', []],
    ['no guarded measurements', [{ spec: { archetype: 'batch-breaking' }, status: 'ok' }]],
    [
      'historical counters without units',
      [{ spec: { archetype: 'static-heavy' }, status: 'ok', structural: { drawCalls: 1, textureBinds: 0, bufferUploads: 0 } }],
    ],
  ])('does not overwrite the baseline with %s', async (_description, results) => {
    directory = mkdtempSync(join(tmpdir(), 'exo-structural-gate-'));
    const baselinePath = join(directory, 'baseline.json');
    writeFileSync(baselinePath, 'original');
    process.argv = ['node', 'runStructuralGate', '--update', '--baseline', baselinePath];
    mocks.runMatrix.mockResolvedValue({ results, provenance: [] });
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});

    await import('../src/runStructuralGate');
    await vi.waitFor(() => expect(error).toHaveBeenCalled());

    expect(process.exitCode).toBe(1);
    expect(readFileSync(baselinePath, 'utf8')).toBe('original');
    expect(mocks.runMatrix.mock.calls[0]![0].cells.every((cell: { archetype: string }) => isGuarded(cell.archetype))).toBe(true);
  });

  test('fails a missing baseline before requesting any browser acquisition', async () => {
    directory = mkdtempSync(join(tmpdir(), 'exo-structural-gate-'));
    process.argv = ['node', 'runStructuralGate', '--baseline', join(directory, 'missing.json')];
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});

    await import('../src/runStructuralGate');
    await vi.waitFor(() => expect(error).toHaveBeenCalled());

    expect(process.exitCode).toBe(1);
    expect(mocks.runMatrix).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledWith(expect.stringContaining('No baseline'));
  });

  test('passes exact guarded cells to the driver and keeps an unavailable required cell a failure', async () => {
    directory = mkdtempSync(join(tmpdir(), 'exo-structural-gate-'));
    const baselinePath = join(directory, 'baseline.json');
    const baseline = { ...committedBaseline, cells: committedBaseline.cells.slice(0, 1) };
    writeFileSync(baselinePath, JSON.stringify(baseline));
    process.argv = ['node', 'runStructuralGate', '--baseline', baselinePath];
    const selected = selectGateCells(candidates, baseline);
    mocks.runMatrix.mockResolvedValue({
      results: [{ spec: selected[0], status: 'unavailable', note: 'fixture unsupported capability' }],
      provenance: [],
    });
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});

    await import('../src/runStructuralGate');
    await vi.waitFor(() => expect(error).toHaveBeenCalled());

    expect(mocks.runMatrix).toHaveBeenCalledWith({ backends: ['webgl2'], cells: selected, launchFlags: [] });
    expect(process.exitCode).toBe(1);
    expect(log).toHaveBeenCalledWith(expect.stringContaining('fixture unsupported capability'));
    expect(JSON.parse(readFileSync(baselinePath, 'utf8'))).toEqual(baseline);
  });
});
