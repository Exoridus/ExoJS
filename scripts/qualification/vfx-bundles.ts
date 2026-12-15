/** Matched built-artifact and optional-module bundle measurements. Does not rebuild either checkout or change budgets. */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';
import { gzipSync } from 'node:zlib';

import { rolldown, VERSION as rolldownVersion } from 'rolldown';

import { readSourceStamp } from '../source-hash.ts';

const { values } = parseArgs({
  options: {
    baseline: { type: 'string' },
    candidate: { type: 'string', default: process.cwd() },
    output: { type: 'string', default: '.workspace/vfx-bundles' },
  },
});

if (values.baseline === undefined) {
  throw new Error('Provide --baseline <independently built checkout>. Build both checkouts with pnpm build first.');
}

if (process.env['EXOJS_SKIP_DIST_CHECK'] === '1') {
  throw new Error('Bundle qualification requires the real distribution freshness checks.');
}

const baseline = resolve(values.baseline);
const candidate = resolve(values.candidate);
const outputDirectory = resolve(values.output);

if (baseline === candidate) {
  throw new Error('Baseline and candidate must be different, independently built checkouts.');
}

const posix = (path: string): string => path.replaceAll('\\', '/');
const sha256 = (bytes: Uint8Array | string): string => createHash('sha256').update(bytes).digest('hex');
const bytesReport = (bytes: Uint8Array) => ({
  bytes: bytes.byteLength,
  gzipBytes: gzipSync(bytes, { level: 9 }).byteLength,
  sha256: sha256(bytes),
});

const provenance = (checkout: string) => {
  const freshness = execFileSync(process.execPath, ['--import', 'tsx', 'scripts/check-dist-fresh.ts'], {
    cwd: checkout,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
  const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: checkout, encoding: 'utf8' }).trim();

  return {
    head,
    sourceStamp: readSourceStamp(join(checkout, 'dist')),
    lockfileSha256: sha256(readFileSync(join(checkout, 'pnpm-lock.yaml'))),
    freshness,
    buildCommand: 'pnpm build',
  };
};

const baselineProvenance = provenance(baseline);
const candidateProvenance = provenance(candidate);
const baselineRoot = bytesReport(readFileSync(join(baseline, 'dist/exo.esm.js')));
const candidateRoot = bytesReport(readFileSync(join(candidate, 'dist/exo.esm.js')));

mkdirSync(outputDirectory, { recursive: true });

interface BundleCase {
  readonly name: string;
  readonly checkout: string;
  readonly subpath: '' | 'vfx/';
  readonly names?: readonly string[];
  readonly externalCore?: boolean;
}

const measure = async (item: BundleCase) => {
  const entry = join(outputDirectory, `${item.name}.entry.mjs`);
  const target = posix(join(item.checkout, 'dist/esm', item.subpath, 'index.js'));
  const importDeclaration = item.names === undefined ? '* as measured' : `{ ${item.names.join(', ')} }`;
  const retainedValue = item.names === undefined ? 'measured' : `{ ${item.names.join(', ')} }`;
  writeFileSync(
    entry,
    `import ${importDeclaration} from ${JSON.stringify(target)};\nglobalThis.__exoBundleMeasurement = ${retainedValue};\n`,
  );
  const coreDirectory = join(item.checkout, 'dist/esm') + sep;
  const vfxDirectory = join(item.checkout, 'dist/esm/vfx') + sep;
  const bundle = await rolldown({
    input: entry,
    platform: 'browser',
    logLevel: 'silent',
    external: (source, importer) => {
      if (item.externalCore !== true || importer === undefined || !source.startsWith('.')) {
        return false;
      }

      const path = resolve(dirname(importer), source);

      return path.startsWith(coreDirectory) && !path.startsWith(vfxDirectory);
    },
  });

  try {
    const { output } = await bundle.generate({ format: 'es', minify: true });
    const chunks = output.filter(chunk => chunk.type === 'chunk');
    const files = chunks.map((chunk, index) => {
      const filename = `${item.name}.${index}.mjs`;
      const bytes = Buffer.from(chunk.code);
      writeFileSync(join(outputDirectory, filename), bytes);

      return { filename, ...bytesReport(bytes) };
    });
    const modules = [...new Set(chunks.flatMap(chunk => chunk.moduleIds))]
      .filter(id => id !== entry)
      .map(id => posix(relative(item.checkout, id)))
      .sort();

    return {
      name: item.name,
      imports: item.names ?? '*',
      coreExternal: item.externalCore === true,
      bytes: files.reduce((total, file) => total + file.bytes, 0),
      gzipBytes: files.reduce((total, file) => total + file.gzipBytes, 0),
      files,
      modules,
      includesVfx: modules.some(id => id.startsWith('dist/esm/vfx/')),
    };
  } finally {
    await bundle.close();
  }
};

const cases: BundleCase[] = [
  { name: 'baseline-core-application', checkout: baseline, subpath: '', names: ['Application'] },
  { name: 'candidate-core-application', checkout: candidate, subpath: '', names: ['Application'] },
  { name: 'candidate-vfx-with-core', checkout: candidate, subpath: 'vfx/' },
  { name: 'candidate-vfx-incremental', checkout: candidate, subpath: 'vfx/', externalCore: true },
  { name: 'candidate-field-incremental', checkout: candidate, subpath: 'vfx/', names: ['GpuField'], externalCore: true },
  {
    name: 'candidate-distortion-incremental',
    checkout: candidate,
    subpath: 'vfx/',
    names: ['DistortionField', 'DistortionSource', 'DistortionPass'],
    externalCore: true,
  },
  {
    name: 'candidate-fluid-incremental',
    checkout: candidate,
    subpath: 'vfx/',
    names: ['FluidField', 'FluidRenderer', 'FluidSource', 'FluidObstacle'],
    externalCore: true,
  },
  { name: 'candidate-feedback-incremental', checkout: candidate, subpath: 'vfx/', names: ['FeedbackField'], externalCore: true },
  { name: 'candidate-glow-incremental', checkout: candidate, subpath: 'vfx/', names: ['OpticalGlow'], externalCore: true },
];
const bundles = [];

for (const item of cases) {
  bundles.push(await measure(item));
}

const report = {
  generatedAt: new Date().toISOString(),
  environment: { node: process.version, platform: process.platform, architecture: process.arch, rolldown: rolldownVersion },
  compression: 'gzip level 9 per generated chunk; bytes are exact, not rounded kilobytes',
  incrementalMeaning:
    'All imports into the existing Core dist tree, including renderer-sdk, are external. Only optional VFX implementation is counted.',
  candidateHeadMeaning: 'Git HEAD identifies the checkout; sourceStamp identifies the built runtime source, including uncommitted changes.',
  baseline: baselineProvenance,
  candidate: candidateProvenance,
  rootArtifact: {
    file: 'dist/exo.esm.js',
    baseline: baselineRoot,
    candidate: candidateRoot,
    identical: baselineRoot.sha256 === candidateRoot.sha256,
    bytesDelta: candidateRoot.bytes - baselineRoot.bytes,
    gzipBytesDelta: candidateRoot.gzipBytes - baselineRoot.gzipBytes,
  },
  bundles,
};

writeFileSync(join(outputDirectory, 'report.json'), `${JSON.stringify(report, null, 2)}\n`);
console.log(
  JSON.stringify(
    { rootArtifact: report.rootArtifact, bundles: bundles.map(({ name, bytes, gzipBytes }) => ({ name, bytes, gzipBytes })) },
    null,
    2,
  ),
);
