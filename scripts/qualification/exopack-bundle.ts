/**
 * Same-toolchain bundle comparison using ordinary production build artifacts.
 * Run after `pnpm build` in both independent checkouts:
 * node scripts/qualification/exopack-bundle.ts <baseline-root> [current-root] [output.json]
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

import { build, version as esbuildVersion } from 'esbuild';

import { coreSourceRoots, hashSourceTree, readSourceStamp } from '../source-hash.ts';

interface Contribution {
  file: string;
  bytesInOutput: number;
}

interface PackageInfo {
  version: string;
  exports: Record<string, { import?: string }>;
  'size-limit': Array<{ path: string; limit: string }>;
}

const digest = (bytes: Uint8Array | string): string => createHash('sha256').update(bytes).digest('hex');
const weight = (bytes: Uint8Array): { bytes: number; gzipBytes: number; sha256: string } => ({
  bytes: bytes.byteLength,
  gzipBytes: gzipSync(bytes, { level: 9 }).byteLength,
  sha256: digest(bytes),
});
const portable = (path: string): string => path.replaceAll('\\', '/');
const isPackModule = (path: string): boolean => /(?:^|\/)assets\/pack\//.test(portable(path));
const isIntegrationModule = (path: string): boolean =>
  /(?:^|\/)assets\/(?:Loader|AssetDecoder|assetPackMounts|assetSourceRequest)\.js$/.test(portable(path));

const snapshot = (root: string) => {
  const sourceHash = hashSourceTree(coreSourceRoots(root));

  assert.equal(readSourceStamp(join(root, 'dist')), sourceHash, `Stale production artifacts in ${root}; run pnpm build.`);
  const metadata = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as PackageInfo;
  const sourceMapBytes = readFileSync(join(root, 'dist/exo.esm.js.map'));
  const sourceMap = JSON.parse(sourceMapBytes.toString('utf8')) as { sources: string[] };
  const packSources = sourceMap.sources.filter(isPackModule);

  assert.equal(packSources.length, 0, 'The full core bundle must not include ExoPack reader or cryptographic implementation modules.');

  return {
    commit: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(),
    version: metadata.version,
    loaderEntry: (metadata.exports['./assets'] ?? metadata.exports['.']).import!.replace(/^\.\//, ''),
    buildSourceHash: sourceHash,
    lockHash: digest(readFileSync(join(root, 'pnpm-lock.yaml'))),
    buildScriptHash: digest(readFileSync(join(root, 'scripts/build.ts'))),
    packageHash: digest(readFileSync(join(root, 'package.json'))),
    fullCore: weight(readFileSync(join(root, 'dist/exo.esm.js'))),
    fullCoreBudget: metadata['size-limit'].find(entry => entry.path === 'dist/exo.esm.js')?.limit,
    fullCoreMap: { sha256: digest(sourceMapBytes), sources: sourceMap.sources.length, packSources },
  };
};

const measure = async (root: string, name: string, entries: ReadonlyArray<readonly [string, string]>) => {
  const contents = entries.map(([names, path]) => `export ${names} from ${JSON.stringify(`./${path}`)};`).join('\n');
  const result = await build({
    absWorkingDir: root,
    stdin: { contents, resolveDir: root, sourcefile: 'qualification-entry.js' },
    bundle: true,
    format: 'esm',
    platform: 'browser',
    target: 'es2022',
    minify: true,
    treeShaking: true,
    legalComments: 'none',
    sourcemap: false,
    write: false,
    metafile: true,
    logLevel: 'silent',
  });

  assert.equal(result.outputFiles.length, 1);
  const contributions: Contribution[] = Object.values(result.metafile.outputs)
    .flatMap(output => Object.entries(output.inputs).map(([file, info]) => ({ file: portable(file), bytesInOutput: info.bytesInOutput })))
    .filter(input => input.bytesInOutput > 0)
    .sort((a, b) => a.file.localeCompare(b.file, 'en'));

  for (const input of contributions) {
    assert(
      input.file === 'qualification-entry.js' || input.file.startsWith('dist/esm/') || input.file.startsWith('node_modules/'),
      `The consumer bundle resolved an unpublished source input: ${input.file}`,
    );
  }

  const packModules = contributions.filter(input => isPackModule(input.file));

  assert.equal(
    packModules.length === 0,
    entries.every(([, path]) => path !== 'dist/esm/assets/exopack/index.js'),
  );

  return {
    name,
    ...weight(result.outputFiles[0]!.contents),
    entries,
    inputCount: contributions.length,
    inputManifestHash: digest(JSON.stringify(contributions)),
    packModules,
    integrationModules: contributions.filter(input => isIntegrationModule(input.file)),
    contributions,
  };
};

const baselineArgument = process.argv[2];

assert(baselineArgument, 'Usage: node scripts/qualification/exopack-bundle.ts <baseline-root> [current-root] [output.json]');
const script = fileURLToPath(import.meta.url);
const baselineRoot = resolve(baselineArgument);
const currentRoot = resolve(process.argv[3] ?? join(dirname(script), '../..'));
const output = resolve(process.argv[4] ?? join(currentRoot, 'scripts/qualification/results/exopack/bundles.json'));
const baseline = snapshot(baselineRoot);
const current = snapshot(currentRoot);

assert.equal(baseline.lockHash, current.lockHash, 'Same-toolchain comparison requires identical dependency locks.');
assert.equal(baseline.fullCoreBudget, current.fullCoreBudget, 'This qualification must not change the full-core budget.');
const loader = [['{ Loader }', current.loaderEntry]] as const;
const pack = [['{ AssetPack }', 'dist/esm/assets/exopack/index.js']] as const;
const baselineLoader = await measure(baselineRoot, 'baseline-loader', [['{ Loader }', baseline.loaderEntry]]);
const currentLoader = await measure(currentRoot, 'current-loader', loader);
const assetPack = await measure(currentRoot, 'current-asset-pack', pack);
const loaderAndPack = await measure(currentRoot, 'current-loader-and-asset-pack', [...loader, ...pack]);
const fullPack = await measure(currentRoot, 'current-all-exopack-exports', [['*', 'dist/esm/assets/exopack/index.js']]);
const delta = (before: { bytes: number; gzipBytes: number }, after: { bytes: number; gzipBytes: number }) => ({
  bytes: after.bytes - before.bytes,
  gzipBytes: after.gzipBytes - before.gzipBytes,
});

assert.equal(hashSourceTree(coreSourceRoots(baselineRoot)), baseline.buildSourceHash, 'Baseline sources changed during measurement.');
assert.equal(hashSourceTree(coreSourceRoots(currentRoot)), current.buildSourceHash, 'Current sources changed during measurement.');
const report = {
  schema: 1,
  generatedAt: new Date().toISOString(),
  scope: 'Deterministic production-artifact byte sizes and module inclusion; not runtime throughput or zero mandatory integration cost.',
  environment: { node: process.version, v8: process.versions.v8, platform: process.platform, architecture: process.arch, esbuildVersion },
  command: 'node scripts/qualification/exopack-bundle.ts <baseline-root> <current-root> [output.json]',
  buildCommands: ['pnpm install --frozen-lockfile --offline --ignore-scripts', 'pnpm build'],
  buildInputs: { dependencyLocksIdentical: true, sourceStampsCurrentBeforeAndAfter: true },
  method: { platform: 'browser', format: 'esm', target: 'es2022', minify: true, treeShaking: true, gzipLevel: 9 },
  harness: { file: portable(relative(currentRoot, script)), sha256: digest(readFileSync(script)) },
  baseline,
  current,
  comparisons: {
    mandatoryLoaderDelta: delta(baselineLoader, currentLoader),
    optionalAssetPackDelta: delta(currentLoader, loaderAndPack),
    fullCoreDelta: delta(baseline.fullCore, current.fullCore),
  },
  bundles: [baselineLoader, currentLoader, assetPack, loaderAndPack, fullPack],
  limitations: [
    'Sizes use built dist artifacts; installed-package behavior is qualified separately.',
    'Both inputs used ordinary production builds with an identical dependency lock; the current build additionally emits the ExoPack entry.',
    'Full-core direct gzip is separate from the size-limit gate, which may rebundle its inputs.',
    'Loader integration methods remain part of core; absence of pack reader/crypto modules does not imply zero mandatory byte overhead.',
    'Optional gzip cost is the combined bundle minus Loader, not the sum of independently compressed module files.',
  ],
};

mkdirSync(dirname(output), { recursive: true });
writeFileSync(output, `${JSON.stringify(report, null, 2)}\n`);
console.log(
  JSON.stringify(
    { output, comparisons: report.comparisons, bundles: report.bundles.map(({ name, bytes, gzipBytes }) => ({ name, bytes, gzipBytes })) },
    null,
    2,
  ),
);
