import { assertBenchmarkSession, validateUnifiedEvidence } from '../../../packages/exojs-bench/src/unified/evidence';
import type { BenchmarkSession } from '../../../packages/exojs-bench/src/unified/model';
import { analyzeUnifiedSession, type BenchmarkAnalysis } from '../../../packages/exojs-bench/src/unified/report';

export interface UnifiedBenchmarkView {
  readonly id: string;
  readonly session: BenchmarkSession;
  readonly analysis: BenchmarkAnalysis;
  readonly evidenceLabel: string;
}

/** A published summary cannot independently verify the acquisition bundle's result and load files. */
export const unifiedBenchmarkView = (value: unknown, id: string): UnifiedBenchmarkView => {
  assertBenchmarkSession(value);
  const qualification = validateUnifiedEvidence(value);
  const session: BenchmarkSession = { ...value, qualification };

  return {
    id,
    session,
    analysis: analyzeUnifiedSession(session),
    evidenceLabel:
      qualification.status === 'qualified'
        ? 'Evidence policy satisfied; original bundle integrity requires verification'
        : 'Diagnostic evidence; release qualification blocked',
  };
};

const documents = import.meta.glob('../../../packages/exojs-bench/results/unified/*.json', { eager: true, import: 'default' }) as Readonly<
  Record<string, unknown>
>;

/** Unknown schemas and malformed data fail the build; historical profiles retain their original reader. */
export const unifiedBenchmarks: readonly UnifiedBenchmarkView[] = Object.entries(documents)
  .map(([path, value]) =>
    unifiedBenchmarkView(
      value,
      path
        .split('/')
        .at(-1)!
        .replace(/\.json$/, ''),
    ),
  )
  .sort((left, right) => right.session.updatedAt.localeCompare(left.session.updatedAt));
