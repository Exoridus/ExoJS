import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, createReadStream, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { arch, cpus, platform, release, totalmem } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { graphicsBrowserArguments, type GraphicsBrowserProfile, parseGraphicsBrowserProfile } from './browserProfile.ts';
import { graphicsWorkloads } from './graphicsWorkloads.ts';

interface Variant {
  label: string;
  checkout: string;
  representation: 'ordinary-graphics' | 'compiled-snapshot';
}

interface ManifestRecord extends Record<string, unknown> {
  id: string;
}

const args = process.argv.slice(2);
const variants: Variant[] = [];
let modes = ['cpu'];
let backends = ['webgl2', 'webgpu'];
let workloads = graphicsWorkloads.map(workload => workload.name);
let frames = 80;
let warmup = 20;
let repeats = 1;
let output = resolve('test/perf/rendering/evidence/graphics-evolution-2026-12-03');
let executable = process.env['EXOJS_GRAPHICS_BROWSER_EXECUTABLE'];
let browserProfile: GraphicsBrowserProfile = 'ci';
const harnessRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

for (let index = 0; index < args.length; index++) {
  const flag = args[index];
  const value = args[++index];

  if (value === undefined) {
    throw new Error(`Missing value after ${flag}`);
  }

  switch (flag) {
    case '--variant':
    case '--compiled': {
      const separator = value.indexOf('=');

      if (separator <= 0) {
        throw new Error('Variant syntax is label=/absolute/checkout');
      }

      const label = value.slice(0, separator);

      if (!/^[a-z0-9-]+$/u.test(label)) {
        throw new Error('Variant labels use lowercase letters, digits and hyphens.');
      }

      variants.push({
        label,
        checkout: resolve(value.slice(separator + 1)),
        representation: flag === '--compiled' ? 'compiled-snapshot' : 'ordinary-graphics',
      });
      break;
    }
    case '--modes':
      modes = value.split(',');
      break;
    case '--backends':
      backends = value.split(',');
      break;
    case '--workloads':
      workloads = value.split(',');
      break;
    case '--frames':
      frames = Number(value);
      break;
    case '--warmup':
      warmup = Number(value);
      break;
    case '--repeats':
      repeats = Number(value);
      break;
    case '--out':
      output = resolve(value);
      break;
    case '--browser':
      executable = resolve(value);
      break;
    case '--browser-profile':
      browserProfile = parseGraphicsBrowserProfile(value);
      break;
    default:
      throw new Error(`Unknown option ${flag}`);
  }
}

if (variants.length === 0 || ![frames, warmup, repeats].every(value => Number.isInteger(value) && value > 0)) {
  throw new Error('Supply at least one --variant label=checkout and positive --frames/--warmup/--repeats.');
}

if (
  modes.some(mode => !['cpu', 'alloc', 'gpu'].includes(mode)) ||
  backends.some(backend => !['webgl2', 'webgpu'].includes(backend)) ||
  workloads.some(workload => !graphicsWorkloads.some(candidate => candidate.name === workload))
) {
  throw new Error('Unknown benchmark mode, backend or workload.');
}

const git = (checkout: string, ...arguments_: string[]): string =>
  execFileSync('git', arguments_, { cwd: checkout, encoding: 'utf8' }).trim();

const sourceDigest = (checkout: string): string => {
  const files = git(checkout, 'ls-files', '--cached', '--others', '--exclude-standard', '-z', '--', 'src')
    .split('\0')
    .filter(Boolean)
    .sort();
  const hash = createHash('sha256');

  for (const file of files) {
    hash.update(file).update('\0');
    hash.update(existsSync(join(checkout, file)) ? readFileSync(join(checkout, file)) : '<deleted>');
    hash.update('\0');
  }

  return hash.digest('hex');
};

const collectHarnessFiles = (checkout: string): string[] => [
  'vitest.graphics-benchmark.config.ts',
  ...readdirSync(join(checkout, 'test/perf/graphics'))
    .filter(file => file.endsWith('.ts'))
    .sort()
    .map(file => `test/perf/graphics/${file}`),
];
const harnessFiles = collectHarnessFiles(harnessRoot);

const harnessDigest = (checkout: string): string => {
  const hash = createHash('sha256');

  for (const file of collectHarnessFiles(checkout)) {
    hash
      .update(file)
      .update('\0')
      .update(readFileSync(join(checkout, file)))
      .update('\0');
  }

  return hash.digest('hex');
};

for (const file of harnessFiles) {
  const source = join(harnessRoot, file);

  for (const variant of variants) {
    const destination = join(variant.checkout, file);

    if (source !== destination) {
      mkdirSync(dirname(destination), { recursive: true });
      copyFileSync(source, destination);
    }
  }
}

const frozenHarnessDigest = harnessDigest(harnessRoot);

let browserSha256: string | null = null;

if (executable !== undefined) {
  const hash = createHash('sha256');

  for await (const chunk of createReadStream(executable)) {
    hash.update(chunk);
  }

  browserSha256 = hash.digest('hex');
}

const referenceCommit = git(variants[0]!.checkout, 'rev-parse', 'HEAD');
const frozenRuntimeDigests = new Map(variants.map(variant => [variant.checkout, sourceDigest(variant.checkout)]));
const host = {
  platform: platform(),
  architecture: arch(),
  kernel: release(),
  cpuModel: cpus()[0]?.model,
  logicalCpuCount: cpus().length,
  memoryBytes: totalmem(),
  node: process.version,
};
const startedAt = new Date().toISOString();
const marker = '__EXOJS_GRAPHICS_BENCH__';
mkdirSync(output, { recursive: true });
const manifestPath = join(output, 'manifest.json');
const previous = existsSync(manifestPath)
  ? (JSON.parse(readFileSync(manifestPath, 'utf8')) as { startedAt: string; records: ManifestRecord[] })
  : null;
const manifest = new Map(previous?.records.map(record => [record.id, record]) ?? []);

let cellOrdinal = 0;

for (const [modeIndex, mode] of modes.entries()) {
  for (const [workloadIndex, workload] of workloads.entries()) {
    for (const [backendIndex, backend] of backends.entries()) {
      for (let repeat = 0; repeat < repeats; repeat++) {
        // Keep adjacent baseline/native arguments adjacent, while reversing the
        // direction across matched groups to reduce systematic first-run bias.
        const order = (modeIndex + workloadIndex + backendIndex + repeat) % 2 === 0 ? variants : [...variants].reverse();
        const matchedGroup = `${backend}-${workload}-${mode}-${repeat + 1}`;

        for (const [variantOrdinal, variant] of order.entries()) {
          const before = sourceDigest(variant.checkout);

          if (before !== frozenRuntimeDigests.get(variant.checkout)) {
            throw new Error(`Runtime source changed between cells for ${variant.label}; begin a new matched run after source freezes.`);
          }

          if (harnessDigest(harnessRoot) !== frozenHarnessDigest || harnessDigest(variant.checkout) !== frozenHarnessDigest) {
            throw new Error('Benchmark harness changed after the run started; begin a new matched run after it freezes.');
          }

          const commit = git(variant.checkout, 'rev-parse', 'HEAD');
          const id = `${variant.label}-${backend}-${workload}-${mode}-${repeat + 1}`;
          const cellStarted = new Date().toISOString();
          cellOrdinal++;
          process.stdout.write(`${cellStarted} START ${id}\n`);
          const result = spawnSync(
            process.execPath,
            [
              join(variant.checkout, 'node_modules', 'vitest', 'vitest.mjs'),
              'run',
              '--config',
              'vitest.graphics-benchmark.config.ts',
              `--project=graphics-perf-${backend}`,
              `test/perf/graphics/${backend}-graphics-benchmark.perf.ts`,
            ],
            {
              cwd: variant.checkout,
              encoding: 'utf8',
              maxBuffer: 64 * 1024 * 1024,
              timeout: 660_000,
              env: {
                ...process.env,
                ...(executable === undefined ? {} : { EXOJS_GRAPHICS_BROWSER_EXECUTABLE: executable }),
                EXOJS_GRAPHICS_BROWSER_PROFILE: browserProfile,
                EXOJS_GRAPHICS_BENCH_MODE: mode,
                EXOJS_GRAPHICS_BENCH_WORKLOAD: workload,
                EXOJS_GRAPHICS_BENCH_REPRESENTATION: variant.representation,
                EXOJS_GRAPHICS_BENCH_FRAMES: String(frames),
                EXOJS_GRAPHICS_BENCH_WARMUP: String(warmup),
              },
            },
          );
          const log = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
          const line = log.split('\n').find(candidate => candidate.startsWith(marker));

          if (result.status !== 0 || line === undefined) {
            writeFileSync(join(output, `${id}.failure.log`), log);

            throw new Error(`Benchmark ${id} failed (exit ${result.status}): ${result.error?.message ?? 'see failure log'}`);
          }

          const after = sourceDigest(variant.checkout);

          if (after !== before) {
            throw new Error(`Runtime source changed while measuring ${id}; rerun this cell after source freezes.`);
          }

          if (harnessDigest(harnessRoot) !== frozenHarnessDigest || harnessDigest(variant.checkout) !== frozenHarnessDigest) {
            throw new Error(`Benchmark harness changed while measuring ${id}; rerun after it freezes.`);
          }

          const measured = JSON.parse(line.slice(marker.length)) as Record<string, unknown>;
          const browserArguments = graphicsBrowserArguments(backend, browserProfile);

          if (
            measured['browserProfile'] !== browserProfile ||
            JSON.stringify(measured['browserArguments']) !== JSON.stringify(browserArguments)
          ) {
            writeFileSync(join(output, `${id}.failure.log`), log);

            throw new Error(`Browser profile or launch arguments disagreed between driver and measured checkout for ${id}.`);
          }

          const provenance = {
            id,
            label: variant.label,
            commit,
            referenceCommit,
            mergeBaseWithReference: git(variant.checkout, 'merge-base', referenceCommit, commit),
            runtimeSourceSha256: before,
            runtimeWorkingTreeStatus: git(variant.checkout, 'status', '--short', '--', 'src'),
            harnessSha256: frozenHarnessDigest,
            executionOrder: {
              cellOrdinal,
              matchedGroup,
              variantOrdinal: variantOrdinal + 1,
              labels: order.map(candidate => candidate.label),
              policy: 'Forward/reverse argument order alternates by mode, workload, backend and repeat parity.',
            },
            browserExecutable: executable === undefined ? null : basename(executable),
            browserExecutableSha256: browserSha256,
            browserProfile,
            browserArguments,
            lockfileSha256: createHash('sha256')
              .update(readFileSync(join(variant.checkout, 'pnpm-lock.yaml')))
              .digest('hex'),
            host,
            startedAt: cellStarted,
            completedAt: new Date().toISOString(),
          };
          writeFileSync(join(output, `${id}.json`), `${JSON.stringify({ provenance, ...measured }, null, 2)}\n`);
          manifest.set(id, { ...provenance, mode, workload, backend, representation: variant.representation, file: `${id}.json` });
          writeFileSync(
            manifestPath,
            `${JSON.stringify({ startedAt: previous?.startedAt ?? startedAt, updatedAt: provenance.completedAt, records: [...manifest.values()] }, null, 2)}\n`,
          );
          process.stdout.write(
            `${provenance.completedAt} END ${id} cpu=${JSON.stringify(measured['cpuSubmissionMs'])} gpu=${JSON.stringify(measured['gpuDurationMs'])} sampledBytes/frame=${String(measured['sampledEngineBytesPerFrame'])}\n`,
          );
        }
      }
    }
  }
}
