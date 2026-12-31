/**
 * Complete installed consumer bundles, including Core and renderer dependencies.
 *
 * node --import tsx scripts/qualification/spatial-vfx/measure-bundles.ts \
 *   --baseline ../qualified-base --output spatial-vfx-bundles.json
 *
 * Both checkouts need fresh production builds and an available offline package store.
 * The output must be a new JSON file; previous qualification evidence is preserved.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { gzipSync } from 'node:zlib';

import { buildSync, version as esbuildVersion } from 'esbuild';

import { checkFreshness, CORE_UNIT } from '../../dist-freshness.ts';
import { createConsumerProject, packPackage } from '../../release/external-consumers.ts';
import { coreSourceRoots } from '../../source-hash.ts';

const repository = resolve(import.meta.dirname, '../../..');
const { values } = parseArgs({
  options: {
    baseline: { type: 'string' },
    output: { type: 'string' },
    help: { type: 'boolean', default: false },
  },
});

if (values.help) {
  console.log(`Installed spatial VFX consumer bundles
node --import tsx scripts/qualification/spatial-vfx/measure-bundles.ts [options]

--baseline <checkout>  Independent built baseline; default .worktrees/vfx-baseline in this repository
--output <new JSON>    Default .workspace/spatial-vfx-consumer-bundles.json in this repository

Requires fresh production builds in both checkouts and an available offline package store.
Preserves existing output files. Includes all Core/SDK dependencies without externals.
Measures five candidate consumers and three matching baseline consumers with esbuild
minification and gzip level 9. Records exact sources, retained modules and content hashes.
These are static bundle sizes, not runtime performance measurements.`);
  process.exit(0);
}

const baseline = realpathSync(resolve(values.baseline ?? join(repository, '.worktrees/vfx-baseline')));
const output = resolve(values.output ?? join(repository, '.workspace/spatial-vfx-consumer-bundles.json'));

if (realpathSync(repository) === baseline) {
  throw new Error('Provide an independent baseline checkout.');
}

if (existsSync(output)) {
  throw new Error(`Preserve existing measurements; choose a new --output file: ${output}`);
}

interface DistIdentity {
  readonly sha256: string;
  readonly files: number;
  readonly bytes: number;
}

interface ConsumerMeasurement {
  readonly name: string;
  readonly source: string;
  readonly sourceSha256: string;
  readonly minifiedBytes: number;
  readonly gzipBytes: number;
  readonly minifiedSha256: string;
  readonly gzipSha256: string;
  readonly retainedModules: ReadonlyArray<{ readonly path: string; readonly bytesInOutput: number; readonly sourceSha256: string }>;
  readonly externalImports: ReadonlyArray<{ readonly path: string; readonly kind: string; readonly external?: boolean }>;
}

interface BuildMeasurement {
  readonly checkout: string;
  readonly gitHead: string;
  readonly gitDirty: boolean;
  readonly packageManifestSha256: string;
  readonly packageTarballSha256: string;
  readonly dist: DistIdentity;
  readonly results: readonly ConsumerMeasurement[];
}

const digest = (input: string | Uint8Array): string => createHash('sha256').update(input).digest('hex');
const git = (dir: string, ...args: string[]): string => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();
const core = "export { Application, Scene } from '@codexo/exojs'; export { Sprite, Texture } from '@codexo/exojs/rendering';\n";
const spatial = `${core}export { Node3D, Camera3D, SpatialView, Mesh3D, UnlitMaterial3D, createBox3D } from '@codexo/exojs/rendering/3d';\n`;
const consumers = [
  { name: 'core2d-no-vfx', baseline: true, source: core },
  {
    name: '2d-vfx',
    baseline: true,
    source: `${core}export { ParticleSystem, BurstSpawn, ApplyForce, VisualEffect, VisualEffectInstance, VisualEffectSystem } from '@codexo/exojs/vfx';\n`,
  },
  { name: 'spatial-no-vfx', baseline: true, source: spatial },
  { name: 'spatial-particles-minimal', baseline: false, source: `${spatial}export { ParticleSystem3D } from '@codexo/exojs/vfx/3d';\n` },
  {
    name: 'spatial-vfx-advanced',
    baseline: false,
    source: `${spatial}export { ParticleSystem3D, ParticleShape3D, ShapeCorrespondence3D, MorphToShape3D, ParticleColliders3D, SweptTrail3D, Ribbon3D, EnergyBeam3D, DistortionSource3D, EffectTimeline3D, VisualEffect3D, VisualEffectInstance3D, VisualEffectSystem3D, ParticleEffectLayerType3D } from '@codexo/exojs/vfx/3d';\n`,
  },
] as const;

const requireFreshBuild = (dir: string): void => {
  const report = checkFreshness([
    {
      name: CORE_UNIT,
      sourceDirs: coreSourceRoots(dir),
      distDir: join(dir, 'dist'),
      built: existsSync(join(dir, 'dist/esm/index.js')),
    },
  ]);

  if (report.stale.length > 0 || report.unbuilt.length > 0) {
    throw new Error(`A fresh production build is required in ${dir}; run pnpm build there.\n${report.stale.join('\n')}`);
  }
};

const distIdentity = (dir: string): DistIdentity => {
  const dist = join(dir, 'dist/esm');
  const hash = createHash('sha256');
  let files = 0;
  let bytes = 0;

  const visit = (path: string): void => {
    for (const entry of readdirSync(path, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name, 'en'))) {
      const file = join(path, entry.name);

      if (entry.isDirectory()) {
        visit(file);
      } else if (entry.isFile()) {
        const data = readFileSync(file);
        hash.update(relative(dist, file).replaceAll('\\', '/')).update('\0').update(digest(data)).update('\n');
        files++;
        bytes += data.length;
      }
    }
  };

  visit(dist);

  return { sha256: hash.digest('hex'), files, bytes };
};

const measureConsumer = (consumerDir: string, consumer: (typeof consumers)[number]): ConsumerMeasurement => {
  const entry = join(consumerDir, `${consumer.name}.mjs`);
  const manifest = JSON.parse(readFileSync(join(consumerDir, 'node_modules/@codexo/exojs/package.json'), 'utf8'));
  let source: string = consumer.source;

  if (!manifest.exports['./rendering/3d']) {
    source = source.replaceAll('@codexo/exojs/rendering/3d', '@codexo/exojs/spatial');
  }

  if (!manifest.exports['./rendering']) {
    source = source.replaceAll('@codexo/exojs/rendering', '@codexo/exojs');
  }

  writeFileSync(entry, source);
  const result = buildSync({
    absWorkingDir: consumerDir,
    entryPoints: [entry],
    outfile: join(consumerDir, `${consumer.name}.bundle.js`),
    bundle: true,
    minify: true,
    treeShaking: true,
    format: 'esm',
    platform: 'browser',
    target: ['es2022'],
    external: [],
    tsconfigRaw: {},
    legalComments: 'none',
    sourcemap: false,
    write: false,
    metafile: true,
    logLevel: 'silent',
  });
  const [emitted] = result.outputFiles;

  if (result.outputFiles.length !== 1 || emitted === undefined) {
    throw new Error('Expected exactly one browser bundle.');
  }

  const code = emitted.contents;
  const gzip = gzipSync(code, { level: 9 });
  const retained = Object.values(result.metafile.outputs)
    .flatMap(out => Object.entries(out.inputs))
    .filter(([, value]) => value.bytesInOutput > 0)
    .map(([path, value]) => ({
      path: path.replaceAll('\\', '/').replace(/^.*node_modules\/@codexo\/exojs\//, '@codexo/exojs/'),
      bytesInOutput: value.bytesInOutput,
      sourceSha256: digest(readFileSync(resolve(consumerDir, path))),
    }))
    .sort((a, b) => a.path.localeCompare(b.path, 'en'));
  const externalImports = Object.values(result.metafile.outputs).flatMap(out => out.imports.filter(value => value.external));

  if (externalImports.length !== 0) {
    throw new Error('Complete consumer unexpectedly retains an external import.');
  }

  return {
    name: consumer.name,
    source,
    sourceSha256: digest(source),
    minifiedBytes: code.length,
    gzipBytes: gzip.length,
    minifiedSha256: digest(code),
    gzipSha256: digest(gzip),
    retainedModules: retained,
    externalImports,
  };
};

const measure = (dir: string, which: 'current' | 'baseline'): BuildMeasurement => {
  const identity = distIdentity(dir);
  const staging = mkdtempSync(join(tmpdir(), 'exo-spatial-vfx-size-pack-'));
  let installedDir: string | undefined;

  try {
    const tarball = packPackage(dir, staging);
    const installation = createConsumerProject([tarball]);
    const consumerDir = installation.dir;
    installedDir = consumerDir;

    if (!installation.install.ok) {
      throw new Error(installation.install.detail ?? 'External package install failed.');
    }

    const results = consumers.filter(item => which === 'current' || item.baseline).map(item => measureConsumer(consumerDir, item));

    if (distIdentity(dir).sha256 !== identity.sha256) {
      throw new Error('Production output changed while measuring; rerun on a stable build.');
    }

    return {
      checkout: dir,
      gitHead: git(dir, 'rev-parse', 'HEAD'),
      gitDirty: git(dir, 'status', '--porcelain').length > 0,
      packageManifestSha256: digest(readFileSync(join(consumerDir, 'node_modules/@codexo/exojs/package.json'))),
      packageTarballSha256: digest(readFileSync(tarball)),
      dist: identity,
      results,
    };
  } finally {
    if (installedDir !== undefined) {
      rmSync(installedDir, { recursive: true, force: true });
    }

    rmSync(staging, { recursive: true, force: true });
  }
};

requireFreshBuild(repository);
requireFreshBuild(baseline);
const current = measure(repository, 'current');
const previous = measure(baseline, 'baseline');

for (const arm of [current, previous]) {
  requireFreshBuild(arm.checkout);

  if (distIdentity(arm.checkout).sha256 !== arm.dist.sha256) {
    throw new Error('Production output changed while comparing builds; rerun on stable builds.');
  }
}

const comparisons = current.results.map(currentResult => {
  const previousResult = previous.results.find(item => item.name === currentResult.name);

  if (previousResult === undefined) {
    return {
      name: currentResult.name,
      baselineStatus: 'New spatial VFX consumer; the baseline comparison selects shared existing APIs only.',
    };
  }

  const equivalent = (source: string): string =>
    source.replaceAll('@codexo/exojs/rendering/3d', '@codexo/exojs/spatial').replaceAll('@codexo/exojs/rendering', '@codexo/exojs');

  if (equivalent(previousResult.source) !== equivalent(currentResult.source)) {
    throw new Error('Compared consumer source changed.');
  }

  const currentModules = new Set(currentResult.retainedModules.map(item => item.path));
  const previousModules = new Set(previousResult.retainedModules.map(item => item.path));

  return {
    name: currentResult.name,
    minifiedDeltaBytes: currentResult.minifiedBytes - previousResult.minifiedBytes,
    gzipDeltaBytes: currentResult.gzipBytes - previousResult.gzipBytes,
    minifiedDeltaPercent: 100 * (currentResult.minifiedBytes / previousResult.minifiedBytes - 1),
    gzipDeltaPercent: 100 * (currentResult.gzipBytes / previousResult.gzipBytes - 1),
    addedRetainedModules: [...currentModules].filter(path => !previousModules.has(path)),
    removedRetainedModules: [...previousModules].filter(path => !currentModules.has(path)),
  };
});
const report = {
  schemaVersion: 1,
  generatedAtUtc: new Date().toISOString(),
  measurement:
    'Complete browser consumer bundles of installed tarballs, including Core/SDK and all transitive dependencies; no externals or size-limit exclusions.',
  interpretation:
    'Sources retain the public classes needed by each consumer. These are static bundle sizes, not runtime performance or throughput. Advanced/minimal 3D VFX share the same native scene consumer, so their increment over spatial-no-vfx is comparable. Baseline comparisons cover the three shared existing API consumers.',
  freshness: 'Both source stamps and stable distribution content were verified before and after measurement.',
  toolchain: { node: process.version, esbuild: esbuildVersion, platform: process.platform, arch: process.arch },
  options: {
    format: 'esm',
    platform: 'browser',
    target: ['es2022'],
    minify: true,
    treeShaking: true,
    external: [],
    legalComments: 'none',
    sourcemap: false,
    gzipLevel: 9,
  },
  current,
  baseline: previous,
  comparisons,
};
mkdirSync(dirname(output), { recursive: true });
writeFileSync(output, `${JSON.stringify(report, null, 2)}\n`, { flag: 'wx' });
console.log(
  JSON.stringify(
    {
      output,
      results: current.results.map(({ name, minifiedBytes, gzipBytes, retainedModules }) => ({
        name,
        minifiedBytes,
        gzipBytes,
        retainedModules: retainedModules.length,
      })),
      comparisons,
    },
    null,
    2,
  ),
);
