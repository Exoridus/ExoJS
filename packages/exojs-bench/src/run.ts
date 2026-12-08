import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

import { recoverBenchmarkLock } from './shared/benchmarkLock';
import { REPO_ROOT } from './shared/execution';
import { WORKLOAD_CATALOG } from './unified/catalog';
import { missingCells, readBenchmarkSession, validateUnifiedEvidence } from './unified/evidence';
import { BENCHMARK_HELP, parseBenchmarkOptions } from './unified/options';
import { buildAcquisitionPlan, fingerprint, requiredPlan, unionPlans } from './unified/plan';

const main = async (): Promise<void> => {
  const options = parseBenchmarkOptions(process.argv.slice(2));

  if (options.help) {
    console.log(BENCHMARK_HELP);

    return;
  }

  if (options.list) {
    console.log(JSON.stringify(WORKLOAD_CATALOG, null, 2));

    return;
  }

  if (options.unlock) {
    const result = recoverBenchmarkLock();

    if (!result.recovered) {
      throw new Error(result.reason);
    }

    console.log('Recovered the abandoned benchmark lock.');

    return;
  }

  if (options.worker !== undefined) {
    const { acquireWorker } = await import('./unified/acquire');
    await acquireWorker(resolve(options.worker));

    return;
  }

  if (options.report !== undefined) {
    const path = resolve(options.report);
    const kind = (JSON.parse(readFileSync(path, 'utf8')) as { kind?: string }).kind;
    const out = resolve(options.out ?? dirname(path));

    if (kind === 'exojs-competitive') {
      const { writeCompetitiveReport, compareCompetitiveSessions } = await import('./competitive/report');
      const { readHistoricalSession } = await import('./competitive/history');
      const current = readHistoricalSession(path);
      writeCompetitiveReport(current, out);

      if (options.baseline !== undefined) {
        console.log(JSON.stringify(compareCompetitiveSessions(readHistoricalSession(options.baseline), current), null, 2));
      }
    } else {
      const { writeUnifiedReport } = await import('./unified/report');
      const current = readBenchmarkSession(path);
      const baseline = options.baseline === undefined ? undefined : readBenchmarkSession(options.baseline);
      writeUnifiedReport(current, out, baseline, path);
    }

    console.log(`Reports regenerated from preserved evidence: ${out}`);

    return;
  }

  if (options.qualify !== undefined) {
    const session = readBenchmarkSession(options.qualify);
    const qualification = validateUnifiedEvidence(session);
    console.log(JSON.stringify(qualification, null, 2));
    process.exitCode = qualification.status === 'qualified' ? 0 : 1;

    return;
  }

  const existingPath = options.resume ?? options.complete;
  const previous = existingPath === undefined ? undefined : readBenchmarkSession(existingPath);
  let plan = previous?.plan ?? buildAcquisitionPlan(options.settings);

  if (options.complete !== undefined) {
    if (
      !plan.settings.monitored ||
      plan.settings.runtime !== 'production-esm' ||
      plan.settings.software ||
      plan.settings.smoke ||
      plan.settings.capture ||
      plan.settings.cpuProfile
    ) {
      throw new Error(
        'Mandatory completion requires an existing monitored production hardware campaign. Diagnostic evidence remains preserved; start a fresh pnpm bench --monitor campaign.',
      );
    }

    const mandatory = requiredPlan(plan.settings);
    const cells = unionPlans([plan, mandatory]);
    plan = {
      ...mandatory,
      cells,
      hash: fingerprint(cells.map(cell => cell.id)),
      summary: { ...mandatory.summary, cells: cells.length, uniqueWorkloads: new Set(cells.map(cell => cell.workloadHash)).size },
    };
  }

  if (options.dryRun) {
    console.log(
      JSON.stringify(
        { ...plan, ...(previous !== undefined && { pendingCellIds: missingCells({ ...previous, plan }).map(cell => cell.id) }) },
        null,
        2,
      ),
    );

    return;
  }

  if (previous !== undefined && options.out !== undefined && resolve(options.out) !== dirname(resolve(existingPath!))) {
    throw new Error('Resumption must retain the original evidence bundle; omit --out.');
  }

  const out =
    previous !== undefined
      ? dirname(resolve(existingPath!))
      : resolve(options.out ?? resolve(REPO_ROOT, 'packages/exojs-bench/.runs', new Date().toISOString().replaceAll(':', '-')));
  console.log(
    `Benchmark plan: ${plan.summary.cells} cells, ${plan.summary.independentRepetitions} independent repetitions, ${plan.summary.acquisitionBatches} domain/instrumentation batches.`,
  );
  const { acquireBenchmark } = await import('./unified/acquire');
  const session = await acquireBenchmark(plan, out, previous);
  const { writeUnifiedReport } = await import('./unified/report');
  writeUnifiedReport(session, out);
  const missing = missingCells(session);
  console.log(
    `Evidence: ${resolve(out, 'benchmark.json')}\nReport: ${resolve(out, 'report.html')}\n${missing.length} incomplete cells; release status: ${session.qualification.status}.`,
  );

  if (missing.length > 0) {
    process.exitCode = 1;
  }
};

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
