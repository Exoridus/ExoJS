import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

import { recoverBenchmarkLock } from './shared/benchmarkLock';
import { REPO_ROOT } from './shared/execution';
import { WORKLOAD_CATALOG } from './unified/catalog';
import { missingCells, readBenchmarkSession, validateUnifiedEvidence } from './unified/evidence';
import { BENCHMARK_HELP, parseBenchmarkOptions } from './unified/options';
import { buildAcquisitionPlan, completePlan } from './unified/plan';

const main = async (): Promise<void> => {
  const args = process.argv.slice(2).filter(arg => arg !== '--');

  if (args.some((arg, index) => arg === '--domain=physics3d' || (arg === '--domain' && args[index + 1] === 'physics3d'))) {
    const { runPhysics3D } = await import('./physics3d/acquire');
    await runPhysics3D(args);

    return;
  }

  if (args.some((arg, index) => arg === '--domain=spatial' || (arg === '--domain' && args[index + 1] === 'spatial'))) {
    const { runSpatial } = await import('./spatial/acquire');
    await runSpatial(args);

    return;
  }

  const options = parseBenchmarkOptions(args);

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

    if (kind === 'exojs-competitive-spatial') {
      if (options.baseline !== undefined) {
        throw new Error('Spatial reports group frozen engine versions within each acquired campaign.');
      }

      const { writeSpatialReport } = await import('./spatial/evidence');
      writeSpatialReport(path, out);
    } else if (kind === 'exojs-historical-release') {
      if (options.baseline !== undefined) {
        throw new Error('Historical release imports retain their original comparison protocol; no current-policy baseline is inferred.');
      }

      const { readHistoricalRelease, writeHistoricalReleaseReport } = await import('./historical/release');
      const receipt = readHistoricalRelease(path);
      writeHistoricalReleaseReport(receipt, out);

      if (receipt.status === 'blocked') {
        process.exitCode = 1;
      }
    } else if (kind === 'exojs-competitive') {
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
    const kind = (JSON.parse(readFileSync(resolve(options.qualify), 'utf8')) as { kind?: string }).kind;

    if (kind === 'exojs-competitive-spatial') {
      const { inspectSpatial } = await import('./spatial/evidence');
      const { status, rows } = inspectSpatial(resolve(options.qualify));
      console.log(
        JSON.stringify(
          {
            status,
            cells: rows.length,
            failures: rows
              .filter(row => row.status === 'failed')
              .map(row => ({ key: row.key, repeat: row.repetition, reason: 'reason' in row ? row.reason : null })),
          },
          null,
          2,
        ),
      );
      process.exitCode = status === 'admitted' ? 0 : 1;

      return;
    }

    if (kind === 'exojs-historical-release') {
      const { readHistoricalRelease } = await import('./historical/release');
      const { derivedProfile: _profile, comparisonMarkdown: _comparison, ...receipt } = readHistoricalRelease(options.qualify);
      console.log(JSON.stringify(receipt, null, 2));
      process.exitCode = receipt.status === 'qualified-historical' ? 0 : 1;

      return;
    }

    const session = readBenchmarkSession(options.qualify);
    const qualification = validateUnifiedEvidence(session);
    console.log(JSON.stringify(qualification, null, 2));
    process.exitCode = qualification.status === 'qualified' ? 0 : 1;

    return;
  }

  const existingPath = options.resume ?? options.complete;

  if (
    existingPath !== undefined &&
    (JSON.parse(readFileSync(resolve(existingPath), 'utf8')) as { kind?: string }).kind === 'exojs-historical-release'
  ) {
    throw new Error(
      'Historical release evidence cannot be completed by current-policy acquisition. Supply missing original artifacts and use --qualify or --report; accepted v0.21 segments do not require a new campaign.',
    );
  }

  const previous = existingPath === undefined ? undefined : readBenchmarkSession(existingPath);
  let plan = previous?.plan ?? buildAcquisitionPlan(options.settings);

  if (options.complete !== undefined) {
    plan = completePlan(plan);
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
