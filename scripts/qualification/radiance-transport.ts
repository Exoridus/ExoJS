/** Extract a pinned baseline and run matched source-level transport preparation diagnostics. */
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { cpus, platform, release } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { hashSourceTree } from '../source-hash.ts';

const { values } = parseArgs({
  options: {
    baseline: { type: 'string' },
    output: { type: 'string' },
    frames: { type: 'string', default: '200' },
    warmup: { type: 'string', default: '60' },
    repeats: { type: 'string', default: '3' },
    help: { type: 'boolean', default: false },
  },
});

if (values.help) {
  console.log(
    'node --import tsx scripts/qualification/radiance-transport.ts --baseline <qualified-commit> [--frames 200 --warmup 60 --repeats 3 --output .workspace/lighting/transport-run]\nCPU transport preparation and marked upload bytes only. No GPU or complete-frame timing; exact table parity is checked after every pair.',
  );
  process.exit(0);
}

assert(values.baseline, 'An explicit baseline commit is required.');

const repository = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const output = resolve(repository, values.output ?? `.workspace/lighting/transport-${new Date().toISOString().replaceAll(/[:.]/g, '-')}`);

assert(output.startsWith(`${join(repository, '.workspace')}${sep}`), 'Evidence must be a new directory under .workspace.');
mkdirSync(dirname(output), { recursive: true });
mkdirSync(output);

const git = (...args: string[]) => execFileSync('git', args, { cwd: repository, encoding: 'utf8' }).trim();
const hash = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex');
const baseline = git('rev-parse', '--verify', `${values.baseline}^{commit}`);

const integer = (name: 'frames' | 'warmup' | 'repeats', minimum: number, maximum: number): number => {
  const number = Number(values[name]);

  assert(Number.isInteger(number) && number >= minimum && number <= maximum, `Invalid ${name}.`);

  return number;
};

const settings = { frames: integer('frames', 1, 2000), warmup: integer('warmup', 1, 1000), repeats: integer('repeats', 1, 10) };
const sourceDirectory = join(repository, 'packages/exojs-lighting/src');
const sources = ['backends/transportGeometry.ts', 'backends/transportTextures.ts'];
const baselineHashes: Record<string, string> = {};
const candidateHashes: Record<string, string> = {};

for (const path of sources) {
  const source = execFileSync('git', ['show', `${baseline}:packages/exojs-lighting/src/${path}`], { cwd: repository, encoding: 'utf8' });
  const generated = source.replaceAll(
    /from '(\.\.\/lights\/[^']+)'/g,
    (_match: string, imported: string) => `from ${JSON.stringify(resolve(sourceDirectory, 'backends', imported).replaceAll('\\', '/'))}`,
  );

  baselineHashes[path] = hash(source);
  candidateHashes[path] = hash(readFileSync(join(sourceDirectory, path)));
  writeFileSync(join(output, path.split('/').at(-1)!), generated);
}

// Both arms use the current unchanged Light classes and Core resources. The
// differing implementation boundary is exactly the two extracted transport files.
const treeRoots = [join(repository, 'src'), sourceDirectory];
const before = hashSourceTree(treeRoots);
const observation = join(output, 'samples.json');
const spec = join(output, 'transport.perf.ts');
const generatedTest = `import { writeFileSync } from 'node:fs';
import { test } from 'vitest';
import { TransportTextures as Baseline } from ${JSON.stringify(join(output, 'transportTextures.ts'))};
import { TransportTextures as Candidate } from ${JSON.stringify(join(sourceDirectory, 'backends/transportTextures.ts'))};
import { runRadianceTransportWorkload } from ${JSON.stringify(join(repository, 'scripts/qualification/radiance-transport-workload.ts'))};
test('matched transport preparation', () => {
  const runs = runRadianceTransportWorkload(Baseline, Candidate, ${JSON.stringify(settings)});
  writeFileSync(${JSON.stringify(observation)}, JSON.stringify(runs, null, 2));
}, 180000);
`;

writeFileSync(spec, generatedTest);

const config = join(output, 'vitest.config.ts');
const generatedConfig = `import config from ${JSON.stringify(join(repository, 'vitest.config.ts'))};
config.test.projects = config.test.projects.filter(p => typeof p === 'object' && p?.test?.name === 'exojs-lighting');
for (const project of config.test.projects) {
  project.test.include = [${JSON.stringify(relative(repository, spec).replaceAll('\\', '/'))}];
  project.test.fileParallelism = false;
  project.test.maxWorkers = 1;
  project.test.testTimeout = 180000;
}
export default config;
`;

writeFileSync(config, generatedConfig);

const report: Record<string, unknown> = {
  schema: 1,
  status: 'running',
  startedAt: new Date().toISOString(),
  scope:
    'CPU transport preparation from pre-collected segments and lights; no sprites, rasterization, cascades, GPU, queue or presentation.',
  timing: 'performance.now bracket around TransportTextures.build only; mutations, dirty-range consumption and parity are outside.',
  uploadMetric: 'Bytes marked dirty for the next backend sync, not measured GPU transfer bytes or durations.',
  historicalRelation:
    'The 24/144 boxes and 1/8/32 lights are deterministic new workloads, not a reconstruction of the unavailable historical scene source.',
  baseline,
  candidate: git('rev-parse', 'HEAD'),
  gitStatus: git('status', '--porcelain'),
  trackedDiffSha256: hash(execFileSync('git', ['diff', '--binary', 'HEAD'], { cwd: repository })),
  baselineHashes,
  candidateHashes,
  sourceTreeBefore: before,
  sourceTreeScope: ['src', 'packages/exojs-lighting/src'],
  runnerSha256: hash(readFileSync(fileURLToPath(import.meta.url))),
  workloadSha256: hash(readFileSync(join(repository, 'scripts/qualification/radiance-transport-workload.ts'))),
  lockSha256: hash(readFileSync(join(repository, 'pnpm-lock.yaml'))),
  settings,
  environment: { node: process.version, os: platform(), release: release(), cpu: cpus()[0]?.model, logicalCpus: cpus().length },
};
const save = (): void => writeFileSync(join(output, 'report.json'), `${JSON.stringify(report, null, 2)}\n`);

save();

const vitestBin = join(dirname(createRequire(import.meta.url).resolve('vitest/package.json')), 'vitest.mjs');
const child = spawnSync(process.execPath, [vitestBin, 'run', '--config', config, '--project', 'exojs-lighting'], {
  cwd: repository,
  encoding: 'utf8',
  timeout: 240000,
  maxBuffer: 8 * 1024 * 1024,
});

writeFileSync(join(output, 'run.log'), `${child.stdout ?? ''}\n${child.stderr ?? ''}`);
report.sourceTreeAfter = hashSourceTree(treeRoots);
report.exitCode = child.status;
report.failure = child.error?.message ?? null;
report.completedAt = new Date().toISOString();
report.status = child.status === 0 && existsSync(observation) && before === report.sourceTreeAfter ? 'passed' : 'failed';
save();
console.log(`${String(report.status)}: ${join(output, 'report.json')}`);

if (report.status !== 'passed') {
  console.error(child.stdout, child.stderr);
  process.exitCode = 1;
}
