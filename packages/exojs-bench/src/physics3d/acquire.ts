import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { SourceMap } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { gzipSync } from 'node:zlib';

import { build, version } from 'esbuild';
import { type Browser, type CDPSession, chromium } from 'playwright';

import { writeJson } from '../shared/acquisition';
import { withBenchmarkLock } from '../shared/benchmarkLock';
import { readSourceStamp, REPO_ROOT, sha256 } from '../shared/execution';
import { hostStamp } from '../shared/host';
import { summarizeSamples } from '../shared/metrics';
import { readLibraryProvenance } from '../shared/provenance';
import { type Scenario, scenarios } from './contract';
import type { Trial } from './workload';

const engines = ['exojs', 'crashcat', 'rapier', 'jolt'] as const;
type Engine = (typeof engines)[number];
declare global {
  var physicsTrial: Trial;
  var startPhysics: (scenario: Scenario, profile: boolean) => Promise<Trial>;
}

const select = <T extends string>(options: readonly T[], value?: string) => {
  const picks = value?.split(',') ?? options;
  const result = options.filter(key => picks.includes(key));

  if (result.length === 0 || result.length !== picks.length) {
    throw new Error(`Choose unique entries from ${options.join(', ')}`);
  }

  return result;
};

const bundle = async (engine: Engine, source: boolean, sync: boolean, allocationSites: boolean) => {
  const adapter = sync ? 'sync' : engine;

  const compile = async (contents: string, sourcemap = false) => {
    const result = await build({
      stdin: { contents, resolveDir: import.meta.dirname, loader: 'ts' },
      bundle: true,
      write: false,
      ...(sourcemap ? { outfile: 'trial.js', sourcemap: 'external' as const } : {}),
      minify: true,
      platform: 'browser',
      format: 'esm',
      target: 'es2022',
      external: ['node:*'],
      tsconfigRaw: { compilerOptions: {} },
      ...(source
        ? {
            alias: {
              '@codexo/exojs/renderer-sdk': join(REPO_ROOT, 'src/renderer-sdk.ts'),
              '@codexo/exojs/physics/3d': join(REPO_ROOT, 'packages/exojs-physics/src/3d/index.ts'),
              '@codexo/exojs/spatial': join(REPO_ROOT, 'packages/exojs-spatial/src/index.ts'),
              '@codexo/exojs': join(REPO_ROOT, 'src/index.ts'),
            },
            conditions: ['@codexo/exojs-source', '@codexo/exojs-spatial-source'],
            loader: { '.frag': 'text', '.vert': 'text', '.wgsl': 'text' } as const,
            define: { __DEV__: 'false', __VERSION__: '"source"', __REVISION__: '"source"' },
          }
        : {}),
    });

    return result.outputFiles;
  };

  const output = await compile(
    `import {create} from './${adapter}';import { prepare } from './workload';globalThis.startPhysics=(scenario,profile)=>prepare(create,scenario,profile);`,
    allocationSites,
  );
  const map = output.find(file => file.path.endsWith('.js.map'));
  const content = output.find(file => file !== map)!.contents;
  const fixtureOutput = await compile(`export {create} from './${adapter}';`);
  const fixture = fixtureOutput[0]!.contents;

  return {
    content: Buffer.from(content),
    sourceMap: map && new SourceMap(JSON.parse(map.text)),
    identity: {
      sha256: sha256(content),
      fixtureSha256: sha256(fixture),
      adapterBytes: fixture.length,
      adapterGzip: gzipSync(fixture, { level: 9 }).length,
    },
  };
};

/** Separate probe without the sample array or per-step profile snapshots. */
const allocationProbe = async (cdp: CDPSession, run: () => Promise<void>, steps: number, sourceMap: SourceMap | undefined) => {
  const collections: Array<{ name: string; durationMs: number }> = [];
  const complete = new Promise<void>(resolveTrace => {
    cdp.once('Tracing.tracingComplete', () => resolveTrace());
  });
  cdp.on('Tracing.dataCollected', event => {
    for (const entry of event.value) {
      const name = entry['name'];
      const duration = Number(entry['dur']);

      if ((name === 'MajorGC' || name === 'MinorGC') && Number.isFinite(duration)) {
        collections.push({ name, durationMs: duration / 1000 });
      }
    }
  });
  await cdp.send('HeapProfiler.collectGarbage');
  const heapBefore = await cdp.send('Runtime.getHeapUsage');
  await cdp.send('Tracing.start', { categories: 'devtools.timeline', transferMode: 'ReportEvents' });
  await run();
  await cdp.send('Tracing.end');
  await complete;
  const heapAfter = await cdp.send('Runtime.getHeapUsage');
  const jsGrowthBytesPerSample = (heapAfter.usedSize - heapBefore.usedSize) / steps;
  // Sampling may invalidate optimized code. Record GC events separately.
  await cdp.send('HeapProfiler.startSampling', {
    samplingInterval: 4096,
    includeObjectsCollectedByMajorGC: true,
    includeObjectsCollectedByMinorGC: true,
  });
  await run();
  const { profile } = await cdp.send('HeapProfiler.stopSampling');

  const bytes = new Map<string, number>();

  const collect = (node: typeof profile.head): void => {
    const frame = node.callFrame;
    const entry = frame.url.endsWith('/trial.js') ? sourceMap?.findEntry(frame.lineNumber, frame.columnNumber) : undefined;
    const name = frame.functionName || '(anonymous)';
    const key =
      entry && 'originalSource' in entry && 'originalLine' in entry && typeof entry.originalLine === 'number'
        ? `${name} (${entry.originalSource}:${entry.originalLine + 1})`
        : name;
    bytes.set(key, (bytes.get(key) ?? 0) + node.selfSize / steps);

    for (const child of node.children ?? []) {
      collect(child);
    }
  };

  collect(profile.head);
  const sites = Object.fromEntries([...bytes].sort((a, b) => b[1] - a[1]).slice(0, 12));

  return {
    steps,
    collections,
    jsGrowthBytesPerSample,
    sites,
    sampledJsBytesPerSample: profile.samples.reduce((sum, sample) => sum + sample.size, 0) / steps,
  };
};

const observe = async (
  browser: Browser,
  built: Awaited<ReturnType<typeof bundle>>,
  scenario: Scenario,
  samples: number,
  profile: boolean,
  allocations: boolean,
) => {
  const page = await browser.newPage();

  try {
    const cdp = await page.context().newCDPSession(page);
    await page.route('https://bench.invalid/**', route =>
      route.fulfill({
        headers: { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' },
        contentType: route.request().url().endsWith('.js') ? 'application/javascript' : 'text/html',
        body: route.request().url().endsWith('.js') ? built.content : '<!doctype html><title>Physics 3D</title>',
      }),
    );
    await page.goto('https://bench.invalid/');
    const empty = await cdp.send('Runtime.getHeapUsage');

    let moduleLoadMs: number | undefined;

    if (allocations) {
      moduleLoadMs = await page.evaluate(async () => {
        const url = '/trial.js';
        const start = performance.now();
        await import(url);

        return performance.now() - start;
      });
      await cdp.send('HeapProfiler.collectGarbage');
    }

    const moduleHeap = allocations ? await cdp.send('Runtime.getHeapUsage') : null;
    const cold = await page.evaluate(
      async config => {
        if (!crossOriginIsolated) {
          throw new Error('High-resolution clock unavailable.');
        }

        const url = '/trial.js';
        const start = performance.now();
        await import(url);
        const loaded = performance.now();
        const trial = await globalThis.startPhysics(config.scenario, config.profile);
        globalThis.physicsTrial = trial;

        return { moduleLoadMs: loaded - start, initMs: trial.initMs, setupMs: trial.setupMs };
      },
      { scenario, profile },
    );
    const warmup = scenario === 'sleep10000' || scenario === 'awake200' ? 135 : 60;
    await page.evaluate(n => globalThis.physicsTrial.warmup(n), warmup);
    const before = await page.evaluate(() => globalThis.physicsTrial.inspect());
    const batch = scenario === 'sleep10000' && !profile ? 16 : 1;

    if (profile || allocations) {
      await cdp.send('HeapProfiler.collectGarbage');
    }

    const heap = await cdp.send('Runtime.getHeapUsage');
    const measured = await page.evaluate(config => globalThis.physicsTrial.measure(config.samples, config.batch), { samples, batch });
    const afterHeap = await cdp.send('Runtime.getHeapUsage');

    const after = await page.evaluate(() => globalThis.physicsTrial.inspect());
    const settling = await page.evaluate(() => globalThis.physicsTrial.settling());
    const allocation =
      profile || allocations
        ? await allocationProbe(
            cdp,
            () => page.evaluate(n => globalThis.physicsTrial.sampleAllocations(n), samples),
            samples,
            built.sourceMap,
          )
        : null;
    await page.evaluate(() => {
      globalThis.physicsTrial.destroy();
      Reflect.deleteProperty(globalThis, 'physicsTrial');
    });

    if (allocations) {
      await cdp.send('HeapProfiler.collectGarbage');
    }

    return {
      cold: { ...cold, moduleLoadMs: moduleLoadMs ?? cold.moduleLoadMs },
      warmup,
      batch,
      empty,
      moduleHeap,
      heap,
      afterHeap,
      teardownHeap: allocations ? await cdp.send('Runtime.getHeapUsage') : null,
      allocation,
      before,
      after,
      settling,
      accepted:
        before.accepted && after.accepted && (!settling || (settling.final.accepted && (scenario === 'mixed' || settling.maxTravel < 0.1))),
      samplesMs: measured.times,
      summaryMs: summarizeSamples(measured.times),
      phasesMs: Object.fromEntries(Object.entries(measured.phases).map(([name, values]) => [name, summarizeSamples(values)])),
    };
  } finally {
    await page.close();
  }
};

export const runPhysics3D = async (args: readonly string[]) => {
  const { values } = parseArgs({
    args,
    options: {
      domain: { type: 'string' },
      engine: { type: 'string' },
      scenario: { type: 'string' },
      runtime: { type: 'string', default: 'production' },
      runs: { type: 'string', default: '1' },
      samples: { type: 'string', default: '240' },
      out: { type: 'string' },
      chromium: { type: 'string' },
      'dry-run': { type: 'boolean' },
      profile: { type: 'boolean' },
      allocations: { type: 'boolean' },
      list: { type: 'boolean' },
    },
  });
  const source = values.runtime === 'source';
  const samples = Number(values.samples),
    runs = Number(values.runs);

  if (!['source', 'production'].includes(values.runtime) || ![samples, runs].every(n => Number.isSafeInteger(n) && n >= 1)) {
    throw new Error('Use production or source and positive integer runs and samples.');
  }

  const selected = select(engines, values.engine);
  const plan = select(scenarios, values.scenario).flatMap(scenario => {
    const supported = selected.filter(
      engine => (scenario !== 'sync' || engine === 'exojs') && (scenario !== 'heightfield' || engine !== 'crashcat'),
    );

    return Array.from({ length: runs }, (_, run) =>
      supported.map((_engine, i) => ({ engine: supported[(run + i) % supported.length]!, scenario, run })),
    ).flat();
  });

  if (plan.length === 0) {
    throw new Error('No supported pairs. Sync requires ExoJS and Crashcat lacks native heightfields.');
  }

  if (values['dry-run'] || values.list) {
    console.log(JSON.stringify({ plan, samples }, null, 2));

    return;
  }

  await withBenchmarkLock(async () => {
    if (!source && selected.includes('exojs')) {
      execFileSync(process.execPath, ['--import', 'tsx', 'scripts/check-dist-fresh.ts'], { cwd: REPO_ROOT });
    }

    const out = resolve(values.out ?? join(REPO_ROOT, 'packages/exojs-bench/.runs', `physics3d-${Date.now()}`));
    mkdirSync(dirname(out), { recursive: true });
    mkdirSync(out);
    const browser = await chromium.launch(values.chromium ? { executablePath: values.chromium } : {});

    try {
      const pins = (
        JSON.parse(readFileSync(join(import.meta.dirname, '../../package.json'), 'utf8')) as { devDependencies: Record<string, string> }
      ).devDependencies;
      const profile = values.profile ?? false;
      const allocations = values.allocations ?? false;
      const packages = { jolt: 'jolt-physics', crashcat: 'crashcat', rapier: '@dimforge/rapier3d-compat', exojs: '@codexo/exojs' };
      const installed = readLibraryProvenance(selected.map(key => packages[key]));

      for (const entry of installed) {
        if (entry.name !== packages.exojs && entry.version !== pins[entry.name]) {
          throw new Error(`Install the pinned ${entry.name} before acquiring measurements.`);
        }
      }

      writeJson(join(out, 'plan.json'), {
        kind: 'physics3d-diagnostic',
        plan,
        samples,
        runtime: values.runtime,
        profile,
        allocations,
        source: readSourceStamp(),
        host: hostStamp(),
        browser: browser.version(),
        esbuild: version,
        versions: Object.fromEntries(installed.map(entry => [entry.name, entry.version])),
        timestamp: new Date().toISOString(),
      });
      const cache = new Map<string, Awaited<ReturnType<typeof bundle>>>();

      const failures: string[] = [];

      for (const cell of plan) {
        const key = cell.scenario === 'sync' ? 'sync' : cell.engine;
        const built = cache.get(key) ?? (await bundle(cell.engine, source, key === 'sync', profile || allocations));
        cache.set(key, built);
        const name = `${cell.scenario}-${cell.engine}-${cell.run}`;
        const result = await observe(browser, built, cell.scenario, samples, profile, allocations);
        writeJson(join(out, `${name}.json`), { ...cell, ...built.identity, ...result });

        if (!result.accepted) {
          failures.push(name);
        }

        console.log(name, result.accepted ? 'pass' : 'quality-failed', result.summaryMs?.p95);
      }

      if (failures.length > 0) {
        throw new Error(`Physics quality checks failed for ${failures.join(', ')}. Discard these timings.`);
      }
    } finally {
      await browser.close();
    }
  });
};
