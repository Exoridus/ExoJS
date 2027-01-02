/** Reproducible source-tree density transport diagnostics; does not replace production release benchmarks. */
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { cpus, platform, release } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { automatedBrowserOptions } from '../ci/browser-profiles.ts';
import { coreSourceRoots, hashSourceTree } from '../source-hash.ts';
import { type AdapterIdentity, getVfxLaunchArgs, verifyVfxAdapter } from './vfx-performance-report.ts';

const { values } = parseArgs({
  options: {
    output: { type: 'string' },
    backend: { type: 'string', default: 'webgl2,webgpu' },
    size: { type: 'string', default: '128' },
    lights: { type: 'string', default: '2' },
    frames: { type: 'string', default: '8' },
    warmup: { type: 'string', default: '4' },
    repeats: { type: 'string', default: '1' },
    samples: { type: 'string', default: '0,4,16,64' },
    software: { type: 'boolean', default: false },
    'software-vulkan': { type: 'boolean', default: false },
    'allow-dirty': { type: 'boolean', default: false },
    'expect-adapter': { type: 'string', default: 'RTX 5070 Ti' },
    'executable-path': { type: 'string' },
    headless: { type: 'boolean', default: false },
    help: { type: 'boolean', default: false },
  },
});

if (values.help) {
  console.log(
    'node --import tsx scripts/qualification/density-transmission.ts --software --allow-dirty --executable-path /path/to/chromium --software-vulkan\nHardware: omit --software/--allow-dirty, use --size 1024 --lights 16 --frames 120 --warmup 60 --repeats 3 --expect-adapter "RTX 5070 Ti".\nMeasures source modules. Production build qualification remains the release benchmark contract.',
  );
  process.exit(0);
}

const repository = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const output = resolve(repository, values.output ?? `.workspace/density-transmission/${new Date().toISOString().replaceAll(/[:.]/g, '-')}`);
assert(output.startsWith(`${join(repository, '.workspace')}${sep}`), 'Raw output must be a new directory under .workspace.');
assert(values.software || !values['allow-dirty'], '--allow-dirty requires --software.');
assert(values.software || !values['software-vulkan'], '--software-vulkan requires --software.');

const integer = (name: keyof typeof values, min: number, max: number) => {
  const result = Number(values[name]);
  assert(Number.isInteger(result) && result >= min && result <= max, `Invalid ${name}.`);

  return result;
};

const settings = {
  size: integer('size', 32, 2048),
  lights: integer('lights', 1, 64),
  frames: integer('frames', 1, 2000),
  warmup: integer('warmup', 0, 1000),
  repeats: integer('repeats', 1, 10),
  samples: values.samples.split(',').map(Number),
};
assert(
  settings.samples.length > 0 && settings.samples.every(item => Number.isInteger(item) && (item === 0 || (item >= 4 && item <= 64))),
  'Samples must be zero (baseline) or integers 4..64.',
);
const backends = values.backend.split(',');
assert(
  backends.every(item => item === 'webgl2' || item === 'webgpu'),
  'Backend must be webgl2 or webgpu.',
);
const git = (...args: string[]) => execFileSync('git', args, { cwd: repository, encoding: 'utf8' }).trim();
const hash = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex');
const status = git('status', '--porcelain');
assert(status === '' || values['allow-dirty'], 'Hardware source qualification requires a clean committed source tree.');
mkdirSync(resolve(output, '..'), { recursive: true });
mkdirSync(output);
const before = hashSourceTree(coreSourceRoots(repository));
const runs: unknown[] = [];
const report: Record<string, unknown> = {
  schema: 1,
  status: 'running',
  startedAt: new Date().toISOString(),
  scope: 'Source module Lightmap direct density extinction; no production-build claim.',
  settings,
  software: values.software,
  head: git('rev-parse', 'HEAD'),
  gitTree: git('rev-parse', 'HEAD^{tree}'),
  dirty: status !== '',
  gitStatus: status,
  trackedDiffSha256: hash(execFileSync('git', ['diff', '--binary', 'HEAD'], { cwd: repository })),
  sourceHashBefore: before,
  lockSha256: hash(readFileSync(join(repository, 'pnpm-lock.yaml'))),
  runnerSha256: hash(readFileSync(fileURLToPath(import.meta.url))),
  workloadSha256: hash(readFileSync(join(repository, 'test/perf/vfx/density-transmission.perf.ts'))),
  environment: { node: process.version, os: platform(), release: release(), cpu: cpus()[0]?.model, logicalCpus: cpus().length },
  timing: {
    cpuSubmissionMs: 'Synchronous Lighting.update, clear, frame passes and flush.',
    asyncCompletionWaitMs: 'CPU-observed wait after submission; includes queue backlog and callback scheduling, not GPU duration.',
    latestAvailableGpuFrameMs: 'Native asynchronous GPU query observation; can be null or repeated, not aligned with CPU samples.',
    rafIntervalMs: 'RAF cadence with an explicit completion wait between frames; not unconstrained throughput.',
  },
  runs,
};
const save = () => writeFileSync(join(output, 'report.json'), `${JSON.stringify(report, null, 2)}\n`);
save();
let failed = false;

for (const backend of backends as Array<'webgl2' | 'webgpu'>) {
  for (let repeat = 0; repeat < settings.repeats; repeat++) {
    const offset = repeat % settings.samples.length;
    const selected = { ...settings, backend, repeat, samples: [...settings.samples.slice(offset), ...settings.samples.slice(0, offset)] };
    const project = backend === 'webgl2' ? 'browser-webgl-chromium' : 'browser-webgpu';
    const launch = automatedBrowserOptions('chromium', {
      executablePath: values['executable-path'],
      args: getVfxLaunchArgs(backend, values.software, values['software-vulkan']),
    });
    const observationFile = join(output, `${backend}-${repeat}.raw.json`);
    const config = `import { writeFileSync } from 'node:fs';\nimport config from ${JSON.stringify(join(repository, 'vitest.config.ts'))};\nimport { playwright } from '@vitest/browser-playwright';\nconfig.define = {...config.define, __EXOJS_DENSITY_BENCHMARK__: ${JSON.stringify(JSON.stringify(selected))}};\nconfig.test.projects = config.test.projects.filter(p => typeof p === 'object' && p?.test?.name === ${JSON.stringify(project)});\nfor (const project of config.test.projects) { project.test.include = ['test/perf/vfx/density-transmission.perf.ts']; project.test.fileParallelism = false; project.test.maxWorkers = 1; project.test.browser.headless = ${values.software || values.headless}; project.test.browser.provider = playwright({ launchOptions: ${JSON.stringify(launch)} }); project.test.browser.commands = { ...project.test.browser.commands, recordDensityBenchmark: async (_context, value) => { writeFileSync(${JSON.stringify(observationFile)}, JSON.stringify(value, null, 2)); } }; }\nexport default config;\n`;
    const configFile = join(output, `${backend}-${repeat}.config.ts`);
    writeFileSync(configFile, config);
    const command = ['exec', 'vitest', 'run', '--config', configFile, '--project', project];
    const child = spawnSync('pnpm', command, { cwd: repository, encoding: 'utf8', timeout: 360000, maxBuffer: 64 * 1024 * 1024 });
    const log = `${child.stdout ?? ''}\n${child.stderr ?? ''}`;
    writeFileSync(join(output, `${backend}-${repeat}.log`), log);
    let observation: { profiles: Array<{ adapter: AdapterIdentity }> } | null = null;
    let parseError: string | null = null;

    try {
      if (existsSync(observationFile)) {
        observation = JSON.parse(readFileSync(observationFile, 'utf8'));
      }
    } catch (error) {
      parseError = String(error);
    }

    const verification =
      observation?.profiles.map(profile => verifyVfxAdapter(profile.adapter, values['expect-adapter'], values.software)) ?? [];
    const passed = child.status === 0 && observation !== null && (values.software || verification.every(item => item.verified));
    failed ||= !passed;
    runs.push({
      backend,
      repeat,
      command: ['pnpm', ...command],
      launch,
      exitCode: child.status,
      failure: child.error?.message ?? parseError,
      observation,
      verification,
      passed,
    });
    save();
    console.log(`${backend} repeat ${repeat + 1}: ${passed ? 'recorded' : 'failed'}; ${join(output, `${backend}-${repeat}.log`)}`);
  }
}

const after = hashSourceTree(coreSourceRoots(repository));
report['sourceHashAfter'] = after;
report['sourceChangedDuringRun'] = before !== after;
report['finishedAt'] = new Date().toISOString();
report['status'] = failed || before !== after ? 'failed' : 'passed';
save();
console.log(`Raw density benchmark: ${join(output, 'report.json')}`);

if (failed || before !== after) {
  process.exitCode = 1;
}
