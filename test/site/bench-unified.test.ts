// @vitest-environment node
import { reportSession } from '../../packages/exojs-bench/test/unified-report.fixture';
import { benchProfiles } from '../../site/src/lib/bench-profiles';
import { unifiedBenchmarkView } from '../../site/src/lib/bench-unified';

test('loads unified evidence without altering historical profiles', () => {
  const before = JSON.stringify(benchProfiles);
  const view = unifiedBenchmarkView(reportSession(), 'synthetic-fixture');

  expect(view.analysis.recordedCells).toBe(6);
  expect(view.session.qualification.status).toBe('blocked');
  expect(view.evidenceLabel).toContain('Diagnostic evidence');
  expect(JSON.stringify(benchProfiles)).toBe(before);
  expect(benchProfiles.length).toBeGreaterThan(0);
});

test('recalculates qualification instead of trusting a saved qualified label', () => {
  const session = { ...reportSession(), qualification: { status: 'qualified', blockers: [], missingCellIds: [] } };
  const view = unifiedBenchmarkView(session, 'untrusted-label');

  expect(view.session.qualification.status).toBe('blocked');
  expect(view.session.qualification.blockers).not.toHaveLength(0);
  expect(view.evidenceLabel).not.toContain('Evidence policy satisfied');
});

test('rejects unknown schemas and broken plan identities', () => {
  expect(() => unifiedBenchmarkView({ ...reportSession(), schemaVersion: 999 }, 'future')).toThrow('version 1');
  const session = reportSession();
  const malformed = { ...session, plan: { ...session.plan, hash: 'changed' } };

  expect(() => unifiedBenchmarkView(malformed, 'invalid')).toThrow('digest');
});

test('rejects historical documents in the unified reader instead of reinterpreting their fields', () => {
  expect(() => unifiedBenchmarkView(benchProfiles[0], 'historical')).toThrow('version 1');
});
