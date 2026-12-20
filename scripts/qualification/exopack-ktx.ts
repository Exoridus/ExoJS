import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';

import { Ktx2AssetProcessor } from '../../packages/exojs-build/src/assetProcessors.ts';

const root = resolve(import.meta.dirname, '../..');
const args = process.argv.slice(2);

const argument = (name: string, fallback: string): string => {
  const index = args.indexOf(name);

  return index < 0 ? fallback : (args[index + 1] ?? fallback);
};

const tool = argument('--ktx', process.env.EXOPACK_KTX_EXECUTABLE ?? 'ktx');
const executable = tool.includes('/') || tool.includes('\\') ? resolve(tool) : tool;
const output = resolve(argument('--out', '.workspace/exopack/ktx-qualification.json'));
const directory = join(dirname(output), 'ktx-cooked');
const processor = new Ktx2AssetProcessor({ executable });
const scenarios: ReadonlyArray<{ name: string; source: string; options: Readonly<Record<string, unknown>> }> = [
  { name: 'ui-color', source: 'test/fixtures/color-external/source.png', options: { usage: 'ui' } },
  { name: 'ui-alpha', source: 'test/fixtures/assets/textures/1x1-transparent.png', options: { usage: 'ui' } },
  { name: 'pixel-art', source: 'test/fixtures/color-external/source.png', options: { usage: 'pixel-art' } },
  { name: 'normal-linear-layout', source: 'test/fixtures/fonts/distance-channel-sentinel.png', options: { usage: 'normal' } },
  { name: 'uastc-mips', source: 'test/fixtures/color-external/source.png', options: { usage: 'color', codec: 'uastc' } },
  { name: 'etc1s-mips', source: 'test/fixtures/color-external/source.png', options: { usage: 'color', codec: 'etc1s' } },
  { name: 'uastc-zstd', source: 'test/fixtures/color-external/source.png', options: { usage: 'color', codec: 'uastc', zstd: 3 } },
  ...[
    'base-color',
    'emissive',
    'normal',
    'orm',
    'roughness',
    'metallic',
    'occlusion',
    'sdf',
    'msdf',
    'alpha-mask',
    'data',
    'transparent',
  ].map(usage => ({
    name: usage,
    source: usage === 'normal' ? 'examples/assets/images/brick-arm.png' : 'test/fixtures/color-external/source.png',
    options: { usage, ...(usage === 'normal' ? { mipmaps: true } : {}) },
  })),
  { name: 'resolution-half', source: 'test/fixtures/color-external/source.png', options: { usage: 'ui', scale: 0.5 } },
];

await mkdir(directory, { recursive: true });

const results = [];

for (const scenario of scenarios) {
  const source = resolve(root, scenario.source);
  const first = join(directory, `${scenario.name}.ktx2`);
  const second = join(directory, `${scenario.name}.repeat.ktx2`);
  const started = performance.now();

  for (const destination of [first, second]) {
    await processor.process({
      key: scenario.source,
      file: source,
      format: 'png',
      type: 'texture',
      options: scenario.options,
      output: destination,
      read: () => readFile(source),
      readDependency: () => Promise.reject(new Error('No external dependency declared.')),
    });
    execFileSync(executable, ['validate', destination], { encoding: 'utf8', stdio: 'pipe' });
  }

  const bytes = await readFile(first);
  const repeated = await readFile(second);
  const original = await readFile(source);
  const dfd = bytes.readUInt32LE(48);

  if (!bytes.equals(repeated)) {
    throw new Error(`KTX output is not repeatable for ${scenario.name}.`);
  }

  results.push({
    name: scenario.name,
    source: scenario.source,
    options: scenario.options,
    sourceBytes: original.length,
    outputBytes: bytes.length,
    width: bytes.readUInt32LE(20),
    height: bytes.readUInt32LE(24),
    levels: bytes.readUInt32LE(40),
    vkFormat: bytes.readUInt32LE(12),
    supercompression: bytes.readUInt32LE(44),
    primaries: bytes[dfd + 13],
    transferFunction: bytes[dfd + 14],
    alphaPremultiplied: ((bytes[dfd + 15] ?? 0) & 1) !== 0,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    repeatedIdentically: true,
    validated: true,
    twoCooksMs: performance.now() - started,
    output: relative(root, first).replaceAll('\\', '/'),
  });
}

const report = {
  environment: { platform: process.platform, architecture: process.arch, node: process.version, tool: await processor.identity() },
  scenarios: results,
  limits: [
    'Visual quality is not quantified by this validation.',
    'The normal-layout fixture tests transfer function/channel handling, not authored normal-map quality.',
    'Repeatability applies to this pinned tool and platform, not cross-platform Basis bit identity.',
  ],
};

await writeFile(output, `${JSON.stringify(report, null, 2)}\n`);
console.log(`Validated ${results.length} KTX2 cooking scenarios twice; report ${output}`);
