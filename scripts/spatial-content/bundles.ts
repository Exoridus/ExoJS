/** Comparable optional-content bundles with retained consumers, output bytes and actual emitted-module evidence. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { brotliCompressSync, constants, gzipSync } from 'node:zlib';

import { createBuildDefinesFromRepo } from '@codexo/exojs-config/build-defines';
import { buildSync, version as esbuildVersion } from 'esbuild';

type Arm = 'baseline' | 'candidate';
interface BundleCase {
  readonly code: string;
  readonly common: boolean;
  readonly reference: string;
  readonly required?: readonly RegExp[];
  readonly forbidden?: readonly RegExp[];
}
interface EmittedModule {
  readonly path: string;
  readonly bytesInOutput: number;
}
interface Measurement {
  readonly arm: Arm;
  readonly name: string;
  readonly reference: string;
  readonly consumerSha256: string;
  readonly bytes: number;
  readonly gzipBytes: number;
  readonly brotliBytes: number;
  readonly sha256: string;
  readonly moduleCount: number;
  readonly spatialModules: readonly EmittedModule[];
  readonly optionalModules: readonly EmittedModule[];
  readonly inputHashes: Readonly<Record<string, string>>;
}

const { values } = parseArgs({
  options: {
    baseline: { type: 'string' },
    candidate: { type: 'string', default: process.cwd() },
    output: { type: 'string' },
    source: { type: 'boolean', default: false },
    help: { type: 'boolean', default: false },
  },
});

if (values.help) {
  console.log(
    'Native spatial content bundle qualification\n\nnode --import tsx scripts/spatial-content/bundles.ts --baseline <independent checkout> --candidate <checkout> --output <new directory> [--source]\n\nBoth revisions build the same Core 2D and native spatial consumers. Candidate-only cases measure minimal glTF, basic PBR, environment lighting, skinning, and all content APIs.\n\nThe default requires fresh production distributions in both checkouts. --source is explicitly a source diagnostic. Reports retain exact consumers, bundles, metafiles, hashes, raw/gzip/Brotli sizes, comparable revision deltas and candidate feature increments. Emitted-module assertions verify optional boundaries. No budget or existing benchmark is changed.',
  );
  process.exit(0);
}

assert(values.baseline !== undefined && values.output !== undefined, 'Provide --baseline <independent checkout> --output <new directory>.');
const arms: Readonly<Record<Arm, string>> = { baseline: realpathSync(values.baseline), candidate: realpathSync(values.candidate) };
assert(arms.baseline !== arms.candidate, 'Independent baseline and candidate checkouts are required.');
const output = resolve(values.output);
assert(!existsSync(output), 'Preserve earlier evidence; choose a new output directory.');
mkdirSync(output, { recursive: true });
const hash = (value: string | Uint8Array): string => createHash('sha256').update(value).digest('hex');
const git = (root: string, ...args: string[]): string =>
  execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }).trim();
const core =
  "import {Application,Scene,Sprite,Texture,Graphics,View} from '@codexo/exojs';globalThis.exo={Application,Scene,Sprite,Texture,Graphics,View};";
const spatial = `${core}import {Node3D,Camera3D,Mesh3D,Material3D,InstancedMesh3D,SpatialView,createBox3D} from '@codexo/exojs/spatial';globalThis.spatial={Node3D,Camera3D,Mesh3D,Material3D,InstancedMesh3D,SpatialView,createBox3D};`;
const allSpatial = `${core}import * as spatial from '@codexo/exojs/spatial';globalThis.spatial=spatial;`;
const contentModules = /\/(?:gltf|pbr|deformation)\//;
const cases: Readonly<Record<string, BundleCase>> = {
  'core-2d': { code: core, common: true, reference: 'core-2d' },
  'core-plus-spatial-math': {
    code: `${core}import {Vector3,Quaternion,Matrix4,Ray3,Plane3,Box3,Sphere3,Frustum} from '@codexo/exojs/spatial';globalThis.spatial={Vector3,Quaternion,Matrix4,Ray3,Plane3,Box3,Sphere3,Frustum};`,
    common: true,
    reference: 'core-2d',
    forbidden: [/shader|WebG(?:l2|pu)SpatialRenderer|SpatialRenderer/, contentModules],
  },
  'core-plus-spatial-rendering': { code: spatial, common: true, reference: 'core-2d', forbidden: [contentModules] },
  'core-plus-all-spatial': { code: allSpatial, common: true, reference: 'core-2d', forbidden: [contentModules] },
  'minimal-gltf': {
    code: `${spatial}import {Loader} from '@codexo/exojs';import {GltfAssetType} from '@codexo/exojs/spatial/gltf';globalThis.content={Loader,GltfAssetType};`,
    common: false,
    reference: 'core-plus-spatial-rendering',
    required: [/\/gltf\//],
  },
  'basic-pbr': {
    code: `${spatial}import {PbrMaterial3D} from '@codexo/exojs/spatial/pbr';globalThis.content={PbrMaterial3D};`,
    common: false,
    reference: 'core-plus-spatial-rendering',
    required: [/\/pbr\/PbrMaterial3D\./],
    forbidden: [/\/(?:gltf|deformation)\//, /\/pbr\/(?:PbrEnvironment|pbrEnvironmentBake|pbrMath)\./],
  },
  environment: {
    code: `${spatial}import {PbrMaterial3D,PbrEnvironment} from '@codexo/exojs/spatial/pbr';globalThis.content={PbrMaterial3D,PbrEnvironment};`,
    common: false,
    reference: 'core-plus-spatial-rendering',
    required: [/\/pbr\/PbrMaterial3D\./, /\/pbr\/PbrEnvironment\./],
    forbidden: [/\/(?:gltf|deformation)\//],
  },
  skinning: {
    code: `${spatial}import {DeformedMesh3D,SkeletonDefinition3D,SkeletonPose3D,SkinWeights3D} from '@codexo/exojs/spatial/animation';globalThis.content={DeformedMesh3D,SkeletonDefinition3D,SkeletonPose3D,SkinWeights3D};`,
    common: false,
    reference: 'core-plus-spatial-rendering',
    required: [/\/deformation\//],
    forbidden: [/\/(?:gltf|pbr)\//],
  },
  complete: {
    code: `${allSpatial}import {Loader} from '@codexo/exojs';import * as gltf from '@codexo/exojs/spatial/gltf';import * as pbr from '@codexo/exojs/spatial/pbr';import * as animation from '@codexo/exojs/spatial/animation';globalThis.content={Loader,gltf,pbr,animation};`,
    common: false,
    reference: 'core-plus-all-spatial',
    required: [/\/gltf\//, /\/pbr\//, /\/deformation\//],
  },
};
const measurements: Measurement[] = [];
const report: Record<string, unknown> = {
  schema: 1,
  status: 'running',
  kind: values.source ? 'source-diagnostic' : 'fresh-production-distribution',
  startedAt: new Date().toISOString(),
  harnessSha256: hash(readFileSync(import.meta.filename)),
  toolchain: { node: process.version, esbuild: esbuildVersion, target: 'es2022', gzipLevel: 9, brotliQuality: 11 },
  settings: values,
  measurements,
  skippedBaselineCases: Object.entries(cases)
    .filter(([, value]) => !value.common)
    .map(([name]) => name),
  limits: [
    'Compressed increments compare whole bundles and are not additive module costs.',
    'Source diagnostics do not replace fresh production distribution qualification.',
    'Minimal glTF retains the native material and animation capabilities required by its loader; the actual emitted modules are reported.',
  ],
};
const save = (): void => writeFileSync(join(output, 'bundles.json'), JSON.stringify(report, null, 2));

const aliases = (root: string): Record<string, string> => {
  const coreRoot = values.source ? 'src' : 'dist/esm';
  const spatialRoot = values.source ? 'packages/exojs-spatial/src' : 'dist/esm/spatial';
  const extension = values.source ? '.ts' : '.js';

  return {
    '@codexo/exojs': join(root, coreRoot, `index${extension}`),
    '@codexo/exojs/renderer-sdk': join(root, coreRoot, `renderer-sdk${extension}`),
    '@codexo/exojs/formats': join(root, coreRoot, `formats${extension}`),
    '@codexo/exojs/spatial': join(root, spatialRoot, `index${extension}`),
    '@codexo/exojs/spatial/gltf': join(root, spatialRoot, `gltf/index${extension}`),
    '@codexo/exojs/spatial/pbr': join(root, spatialRoot, `pbr/index${extension}`),
    '@codexo/exojs/spatial/animation': join(root, spatialRoot, `animation/index${extension}`),
  };
};

const buildCase = (arm: Arm, root: string, name: string, fixture: BundleCase): Measurement => {
  writeFileSync(join(output, `${arm}-${name}.consumer.ts`), fixture.code);
  const built = buildSync({
    absWorkingDir: root,
    stdin: { contents: fixture.code, resolveDir: root, sourcefile: 'qualified-content-consumer.ts', loader: 'ts' },
    outfile: join(output, `${arm}-${name}.js`),
    platform: 'browser',
    format: 'esm',
    bundle: true,
    minify: true,
    target: 'es2022',
    write: false,
    metafile: true,
    alias: aliases(root),
    conditions: values.source ? ['@codexo/exojs-source', '@codexo/exojs-spatial-source'] : [],
    define: createBuildDefinesFromRepo({ mode: 'production', packageDir: root, cwd: root }),
    loader: { '.vert': 'text', '.frag': 'text', '.wgsl': 'text' },
    logLevel: 'silent',
  });
  const bytes = built.outputFiles[0].contents;
  writeFileSync(join(output, `${arm}-${name}.js`), bytes);
  writeFileSync(join(output, `${arm}-${name}.meta.json`), JSON.stringify(built.metafile, null, 2));
  const modules = Object.values(built.metafile.outputs)
    .flatMap(value => Object.entries(value.inputs))
    .filter(([, value]) => value.bytesInOutput > 0)
    .map(([path, value]) => ({ path: path.replaceAll('\\', '/'), bytesInOutput: value.bytesInOutput }));
  const spatialModules = modules.filter(value => /(?:^|\/)(?:packages\/exojs-spatial\/|dist\/esm\/spatial\/)/.test(value.path));

  if (name === 'core-2d') {
    assert(spatialModules.length === 0, `${arm}: Core 2D emits spatial modules.`);
  }

  for (const forbidden of fixture.forbidden ?? []) {
    assert(
      !spatialModules.some(value => forbidden.test(value.path)),
      `${arm}/${name}: emitted forbidden optional modules matching ${String(forbidden)}.`,
    );
  }

  for (const required of fixture.required ?? []) {
    assert(
      spatialModules.some(value => required.test(value.path)),
      `${arm}/${name}: expected emitted modules matching ${String(required)}.`,
    );
  }

  const inputHashes: Record<string, string> = {};

  for (const path of Object.keys(built.metafile.inputs).sort()) {
    const file = resolve(root, path);

    if (existsSync(file)) {
      inputHashes[path] = hash(readFileSync(file));
    }
  }

  return {
    arm,
    name,
    reference: fixture.reference,
    consumerSha256: hash(fixture.code),
    bytes: bytes.byteLength,
    gzipBytes: gzipSync(bytes, { level: 9 }).byteLength,
    brotliBytes: brotliCompressSync(bytes, { params: { [constants.BROTLI_PARAM_QUALITY]: 11 } }).byteLength,
    sha256: hash(bytes),
    moduleCount: modules.length,
    spatialModules,
    optionalModules: spatialModules.filter(value => contentModules.test(value.path)),
    inputHashes,
  };
};

const sizeDifference = (value: Measurement, reference: Measurement): { bytes: number; gzipBytes: number; brotliBytes: number } => ({
  bytes: value.bytes - reference.bytes,
  gzipBytes: value.gzipBytes - reference.gzipBytes,
  brotliBytes: value.brotliBytes - reference.brotliBytes,
});

save();

try {
  for (const arm of ['baseline', 'candidate'] as const) {
    const root = arms[arm];

    if (!values.source) {
      assert(process.env['EXOJS_SKIP_DIST_CHECK'] !== '1', 'Fresh-distribution qualification cannot bypass its freshness check.');
      execFileSync(process.execPath, ['--import', 'tsx', 'scripts/check-dist-fresh.ts'], { cwd: root, stdio: 'pipe' });
    }

    const transform = readFileSync(join(root, 'src/rendering/TransformBuffer.ts'), 'utf8');
    const floats = Number(/TRANSFORM_FLOATS_PER_ROW\s*=\s*(\d+)/.exec(transform)?.[1]);
    const tint = Number(/TRANSFORM_TINT_BYTES_PER_ROW\s*=\s*(\d+)/.exec(transform)?.[1]);
    assert(floats === 8 && tint === 4, `${arm}: ordinary 2D transform storage changed.`);
    const head = git(root, 'rev-parse', 'HEAD');
    const diff = hash(git(root, 'diff', 'HEAD'));
    report[arm] = {
      root,
      head,
      tree: git(root, 'rev-parse', 'HEAD^{tree}'),
      status: git(root, 'status', '--porcelain=v1'),
      trackedDiffSha256: diff,
      transformBytes: floats * 4 + tint,
      transformSourceSha256: hash(transform),
      packageSha256: hash(readFileSync(join(root, 'package.json'))),
    };

    for (const [name, fixture] of Object.entries(cases)) {
      if (arm === 'baseline' && !fixture.common) {
        continue;
      }

      const measurement = buildCase(arm, root, name, fixture);
      measurements.push(measurement);
      save();
      console.log(
        `${arm} ${name}: ${measurement.gzipBytes} gzip bytes; ${measurement.optionalModules.length} emitted optional-content modules`,
      );
    }

    assert(
      git(root, 'rev-parse', 'HEAD') === head && hash(git(root, 'diff', 'HEAD')) === diff,
      `${arm}: revision or tracked changes moved during measurement.`,
    );

    for (const measurement of measurements.filter(value => value.arm === arm)) {
      for (const [path, expected] of Object.entries(measurement.inputHashes)) {
        assert(hash(readFileSync(resolve(root, path))) === expected, `${arm}: input changed during measurement: ${path}`);
      }
    }
  }

  const candidate = measurements.filter(value => value.arm === 'candidate');
  const baseline = measurements.filter(value => value.arm === 'baseline');
  const coreMeasurement = candidate.find(value => value.name === 'core-2d');
  assert(coreMeasurement !== undefined);
  report['deltas'] = candidate.map(value => {
    const reference = candidate.find(item => item.name === value.reference);
    const prior = baseline.find(item => item.name === value.name);
    assert(reference !== undefined);

    if (prior !== undefined) {
      assert(prior.consumerSha256 === value.consumerSha256, 'Revision deltas must compare identical consumer programs.');
    }

    return {
      name: value.name,
      candidateReference: value.reference,
      candidateFeatureIncrement: sizeDifference(value, reference),
      candidateIncrementOverCore2d: sizeDifference(value, coreMeasurement),
      sameConsumerRevisionDelta: prior === undefined ? null : sizeDifference(value, prior),
    };
  });
  report['status'] = 'passed';
} catch (error) {
  report['status'] = 'failed';
  report['error'] = error instanceof Error ? error.message : String(error);
  console.error(report['error']);
  process.exitCode = 1;
} finally {
  report['completedAt'] = new Date().toISOString();
  save();
}
