/** Matched scene CPU preparation. Each arm/count/shape executes in a fresh Node process; no rendering is measured. */
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync, statfsSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { cpus, freemem, loadavg, platform, release, totalmem } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { createBuildDefinesFromRepo } from '@codexo/exojs-config/build-defines';
import { buildSync } from 'esbuild';

import { qualificationAliases } from '../runtime-aliases.ts';
import { summarizeVfxSamples } from '../vfx-performance-report.ts';
import {
  HIERARCHY_CPU_SCENARIOS,
  type HierarchyCpuObservation,
  type HierarchyCpuScenario,
  type HierarchyCpuSettings,
  type HierarchyCpuShape,
  validateHierarchyScenarios,
} from './hierarchy-cpu-workload.ts';

const repository = resolve(import.meta.dirname, '../../..');
const { values } = parseArgs({
  options: {
    candidate: { type: 'string', default: repository },
    baseline: { type: 'string' },
    'previous-candidate': { type: 'string' },
    output: { type: 'string' },
    counts: { type: 'string', default: '1000,10000,100000' },
    shapes: { type: 'string', default: 'flat,deep' },
    scenarios: { type: 'string', default: Object.keys(HIERARCHY_CPU_SCENARIOS).join(',') },
    repeats: { type: 'string', default: '3' },
    warmup: { type: 'string', default: '3' },
    frames: { type: 'string', default: '9' },
    profile: { type: 'string' },
    'timeout-ms': { type: 'string', default: '600000' },
    'allow-dirty': { type: 'boolean', default: false },
    help: { type: 'boolean', default: false },
  },
});

if (values.help) {
  console.log(`Scene hierarchy CPU qualification
node --import tsx scripts/qualification/spatial/hierarchy-cpu.ts [options]

--baseline <checkout> --previous-candidate <checkout> --candidate <checkout>
--output <new directory> --counts 1000,10000,100000 --shapes flat,deep
--scenarios ${Object.keys(HIERARCHY_CPU_SCENARIOS).join(',')}
--repeats 3 --warmup 3 --frames 9 --timeout-ms 600000
--profile cold|<scenario>     Separate timing-perturbed Node inspector capture
--allow-dirty                Diagnostic only; preserves tracked diff and input hashes

All variants use their own Core and Spatial source. The common workload is bundled
with production defines, then executed in fresh Node processes. Deep scenes have
32 ancestors per 128 meshes (mesh depth 33). Mutation, preparation, initial creation,
and teardown are separate intervals. Living detach/reattach and actual destroy/create
remain distinct. The jsdom canvas stub only creates the built-in white texture;
no rendering, upload, GPU, queue completion, or presentation is measured.

Private material and reparent fixtures stabilize outside measured frames. Shared
material mutation must precede scenarios that install per-mesh materials. Raw warmups,
all repeated samples, failures, source/workload/bundle identities, and logs persist.`);
  process.exit(0);
}

const integer = (text: string, label: string, minimum: number, maximum: number): number => {
  const value = Number(text);
  assert(Number.isSafeInteger(value) && value >= minimum && value <= maximum, `${label} must be ${minimum}..${maximum}.`);

  return value;
};

const hash = (value: string | Uint8Array): string => createHash('sha256').update(value).digest('hex');
const git = (root: string, args: string[]): string => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();

const sourceHashes = (root: string): Record<string, string> => {
  const files: string[] = [];

  const collect = (directory: string): void => {
    for (const entry of readdirSync(join(root, directory), { withFileTypes: true })) {
      const path = `${directory}/${entry.name}`;

      if (entry.isDirectory()) {
        collect(path);
      } else {
        files.push(path);
      }
    }
  };

  collect('src');

  if (existsSync(join(root, 'packages/exojs-spatial/src'))) {
    collect('packages/exojs-spatial/src');
  }

  return Object.fromEntries(files.sort().map(path => [path, hash(readFileSync(join(root, path)))]));
};

const arms: Array<{ name: string; root: string }> = [];

for (const [name, path] of [
  ['original', values.baseline],
  ['previous', values['previous-candidate']],
  ['candidate', values.candidate],
] as const) {
  if (path !== undefined) {
    arms.push({ name, root: realpathSync(path) });
  }
}

assert(new Set(arms.map(arm => arm.root)).size === arms.length, 'Compared sources must use independent checkouts.');
assert(values.output !== undefined, 'Provide --output <new directory>.');
const counts = values.counts.split(',').map(value => integer(value, 'count', 1, 1_000_000));
const shapes = values.shapes.split(',') as HierarchyCpuShape[];
const scenarios = values.scenarios.split(',') as HierarchyCpuScenario[];
assert(new Set(counts).size === counts.length, 'Duplicate counts.');
assert(shapes.length > 0 && shapes.every(shape => shape === 'flat' || shape === 'deep'), 'Invalid shapes.');
assert(new Set(shapes).size === shapes.length, 'Duplicate shapes.');
validateHierarchyScenarios(scenarios);
const profile = (values.profile ?? null) as HierarchyCpuSettings['profile'];
assert(profile === null || profile === 'cold' || scenarios.includes(profile), 'Profile phase must be cold or a selected scenario.');
const repeats = integer(values.repeats, 'repeats', 1, 20);
const warmup = integer(values.warmup, 'warmup', 0, 1000);
const frames = integer(values.frames, 'frames', 1, 1000);
const timeout = integer(values['timeout-ms'], 'timeout-ms', 1000, 900000);
const output = resolve(values.output);
assert(!existsSync(output), 'Preserve every attempt; choose a new output directory.');
mkdirSync(output, { recursive: true });
const fs = statfsSync(output);
const require = createRequire(import.meta.url);
const jsdom = require.resolve('jsdom');
const workload = join(import.meta.dirname, 'hierarchy-cpu-workload.ts');
const cells: Array<Record<string, unknown>> = [];
const compiled: Array<{ name: string; root: string; bundle: string; sources: Record<string, string> }> = [];
const report: Record<string, unknown> = {
  schema: 1,
  status: 'running',
  timestamp: new Date().toISOString(),
  kind: profile === null ? 'source-cpu-preparation' : 'source-cpu-profile',
  boundary: 'application-mutation-and-camera-independent-scene-preparation',
  runtime: {
    node: process.version,
    v8: process.versions.v8,
    cpu: cpus()[0]?.model,
    platform: platform(),
    release: release(),
    totalMemory: totalmem(),
  },
  startingHost: { freeMemory: freemem(), loadAverage: loadavg(), availableDiskBytes: fs.bavail * fs.bsize },
  runnerSha256: hash(readFileSync(fileURLToPath(import.meta.url))),
  workloadSha256: hash(readFileSync(workload)),
  jsdomVersion: (require('jsdom/package.json') as { version: string }).version,
  counts,
  shapes,
  scenarios,
  repeats,
  warmup,
  frames,
  profile,
  cells,
};
const checkpoint = (): void => writeFileSync(join(output, 'hierarchy.json'), `${JSON.stringify(report, null, 2)}\n`);

try {
  for (const arm of arms) {
    const status = git(arm.root, ['status', '--porcelain=v1', '--untracked-files=no']);
    assert(values['allow-dirty'] || status === '', `${arm.name} has tracked changes; use a clean checkout or --allow-dirty diagnostics.`);
    const sources = sourceHashes(arm.root);
    const trackedDiff = execFileSync('git', ['diff', '--binary', 'HEAD', '--'], { cwd: arm.root });
    writeFileSync(join(output, `${arm.name}-tracked.diff`), trackedDiff);
    writeFileSync(join(output, `${arm.name}-sources.json`), `${JSON.stringify(sources, null, 2)}\n`);
    const spatial = join(arm.root, existsSync(join(arm.root, 'src/rendering/3d')) ? 'src/rendering/3d' : 'packages/exojs-spatial/src');
    const engine = join(output, `${arm.name}-engine.ts`);
    const entry = join(output, `${arm.name}-entry.ts`);
    const bundle = join(output, `${arm.name}-worker.mjs`);
    writeFileSync(
      engine,
      [
        ...['Node3D', 'Mesh3D', 'Material3D'].map(name => `export { ${name} } from ${JSON.stringify(join(spatial, `${name}.ts`))};`),
        `export { createBox3D, createQuad3D } from ${JSON.stringify(join(spatial, 'geometryPrimitives.ts'))};`,
        `export { SpatialPreparation } from ${JSON.stringify(join(spatial, 'scene/SpatialPreparation.ts'))};`,
      ].join('\n'),
    );
    writeFileSync(
      entry,
      `import { runHierarchyWorker } from ${JSON.stringify(workload)};\nawait runHierarchyWorker(() => import(${JSON.stringify(engine)}));\n`,
    );
    const built = buildSync({
      absWorkingDir: arm.root,
      entryPoints: [entry],
      outfile: bundle,
      platform: 'node',
      format: 'esm',
      target: 'es2022',
      bundle: true,
      metafile: true,
      sourcemap: 'external',
      alias: {
        ...qualificationAliases(arm.root, true),
        jsdom,
      },
      external: [jsdom],
      conditions: ['@codexo/exojs-source', '@codexo/exojs-spatial-source'],
      define: createBuildDefinesFromRepo({ mode: 'production', packageDir: arm.root, cwd: arm.root }),
      loader: { '.vert': 'text', '.frag': 'text', '.wgsl': 'text' },
      logLevel: 'silent',
    });
    assert.deepEqual(sourceHashes(arm.root), sources, `${arm.name} changed while bundling.`);
    writeFileSync(join(output, `${arm.name}-worker.meta.json`), JSON.stringify(built.metafile, null, 2));
    report[arm.name] = {
      root: arm.root,
      head: git(arm.root, ['rev-parse', 'HEAD']),
      tree: git(arm.root, ['rev-parse', 'HEAD^{tree}']),
      status,
      trackedDiffSha256: hash(trackedDiff),
      sourcesSha256: hash(JSON.stringify(sources)),
      packageSha256: hash(readFileSync(join(arm.root, 'package.json'))),
      lockSha256: hash(readFileSync(join(arm.root, 'pnpm-lock.yaml'))),
      entrySha256: hash(readFileSync(entry)),
      engineEntrySha256: hash(readFileSync(engine)),
      bundleSha256: hash(readFileSync(bundle)),
    };
    compiled.push({ ...arm, bundle, sources });
    checkpoint();
  }

  let cellIndex = 0;

  for (const count of counts) {
    for (const shape of shapes) {
      const settings: HierarchyCpuSettings = { count, shape, repeats, warmup, frames, scenarios, profile };
      const settingsPath = join(output, `${count}-${shape}-settings.json`);
      writeFileSync(settingsPath, JSON.stringify(settings));

      for (let offset = 0; offset < compiled.length; offset++) {
        const arm = compiled[(cellIndex + offset) % compiled.length];
        const name = `${arm.name}-${count}-${shape}`;
        const rawPath = join(output, `${name}.json`);
        const log = openSync(join(output, `${name}.log`), 'wx');
        const cell: Record<string, unknown> = { arm: arm.name, count, shape, status: 'running', observation: `${name}.json` };
        cells.push(cell);
        checkpoint();
        console.log(`Measuring ${name}; ${scenarios.length} scenarios, ${repeats} repeats, ${warmup} warmup + ${frames} measured frames.`);

        try {
          const result = spawnSync(process.execPath, ['--expose-gc', arm.bundle, settingsPath, rawPath], {
            cwd: arm.root,
            stdio: ['ignore', log, log],
            timeout,
          });
          cell['exitCode'] = result.status;
          cell['signal'] = result.signal;
          assert(result.error === undefined, result.error?.message);
          assert.equal(result.status, 0, `${name} worker failed; inspect its preserved log and partial observation.`);
          const observation = JSON.parse(readFileSync(rawPath, 'utf8')) as HierarchyCpuObservation;
          assert.equal(observation.status, 'complete', observation.error ?? `${name} did not complete.`);
          cell['summaries'] = scenarios.map(scenario => {
            const samples = observation.rows
              .filter(row => row.scenario === scenario)
              .flatMap(row => row.samples.filter(sample => !sample.warmup));

            return {
              scenario,
              mutationMs: summarizeVfxSamples(samples.map(sample => sample.mutationMs)),
              preparationMs: summarizeVfxSamples(samples.map(sample => sample.preparationMs)),
              totalMs: summarizeVfxSamples(samples.map(sample => sample.totalMs)),
            };
          });
          cell['cold'] = {
            constructionMs: summarizeVfxSamples(observation.cold.map(sample => sample.constructionMs)),
            firstPrepareMs: summarizeVfxSamples(observation.cold.map(sample => sample.firstPrepareMs)),
            destructionMs: summarizeVfxSamples(observation.cold.map(sample => sample.destructionMs)),
          };
          cell['observationSha256'] = hash(readFileSync(rawPath));
          cell['status'] = 'complete';
        } catch (error) {
          cell['status'] = 'failed';

          throw error;
        } finally {
          closeSync(log);
          checkpoint();
        }
      }

      cellIndex++;
    }
  }

  for (const arm of compiled) {
    assert.deepEqual(sourceHashes(arm.root), arm.sources, `${arm.name} source changed during the campaign.`);
  }

  report['status'] = 'complete';
} catch (error) {
  report['status'] = 'failed';
  report['error'] = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  process.exitCode = 1;
  console.error(error);
} finally {
  report['endingHost'] = { freeMemory: freemem(), loadAverage: loadavg() };
  checkpoint();
}
