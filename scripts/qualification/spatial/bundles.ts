/** Reproducible optionality and incremental bundle measurements; never changes package budgets. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { brotliCompressSync, constants, gzipSync } from 'node:zlib';

import { createBuildDefinesFromRepo } from '@codexo/exojs-config/build-defines';
import { buildSync } from 'esbuild';

import { qualificationAliases } from '../runtime-aliases.ts';

const { values } = parseArgs({
  options: {
    baseline: { type: 'string' },
    candidate: { type: 'string', default: process.cwd() },
    output: { type: 'string' },
    source: { type: 'boolean', default: false },
  },
});
assert(values.baseline !== undefined && values.output !== undefined, 'Provide --baseline <independent checkout> --output <new directory>.');
const arms = { baseline: realpathSync(values.baseline), candidate: realpathSync(values.candidate) };
assert(arms.baseline !== arms.candidate, 'Independent checkouts are required.');
const output = resolve(values.output);
assert(!existsSync(output), 'Preserve previous measurements; choose a new output directory.');
mkdirSync(output, { recursive: true });
const hash = (value: string | Uint8Array): string => createHash('sha256').update(value).digest('hex');
const pure =
  "import { Application, Scene } from '@codexo/exojs'; import { Sprite, Texture, Graphics, View } from '@codexo/exojs/rendering';globalThis.exo={Application,Scene,Sprite,Texture,Graphics,View};";
const spatialMath =
  "import { Vector3, Quaternion, Matrix4, Ray3, Plane3, Box3, Sphere3, Frustum } from '@codexo/exojs/math';globalThis.spatial={Vector3,Quaternion,Matrix4,Ray3,Plane3,Box3,Sphere3,Frustum};";
const spatialRendering =
  "import { Node3D, Camera3D, Mesh3D, Material3D, InstancedMesh3D, SpatialView, createBox3D } from '@codexo/exojs/rendering/3d';globalThis.spatial={Node3D,Camera3D,Mesh3D,Material3D,InstancedMesh3D,SpatialView,createBox3D};";
const spatialAll = "import * as spatial from '@codexo/exojs/rendering/3d';globalThis.spatial=spatial;";
const cases = {
  'core-2d': pure,
  'core-plus-spatial-math': `${pure}${spatialMath}`,
  'core-plus-spatial-rendering': `${pure}${spatialRendering}`,
  'core-plus-all-spatial': `${pure}${spatialAll}`,
  'core-plus-spatial-gpu': `${pure}import { Node3D, Camera3D, Mesh3D, Material3D, InstancedMesh3D, SpatialView, createBox3D } from '@codexo/exojs/rendering/3d';import { gpuSpatialVisibility } from '@codexo/exojs/rendering/3d';globalThis.spatial={Node3D,Camera3D,Mesh3D,Material3D,InstancedMesh3D,SpatialView,createBox3D,gpuSpatialVisibility};`,
  'spatial-math': spatialMath,
  'spatial-rendering': spatialRendering,
  'spatial-all': spatialAll,
  'spatial-cpu': `${spatialRendering}globalThis.createSpatial=(geometry,material,camera)=>{const root=new Node3D();const population=new InstancedMesh3D(geometry,material,{visibility:'cpu'});root.addChild(population);return {root,population,view:new SpatialView(root,camera)};};`,
  'spatial-gpu': `${spatialRendering}import { gpuSpatialVisibility } from '@codexo/exojs/rendering/3d';globalThis.createSpatial=(geometry,material,camera)=>{const root=new Node3D();const population=new InstancedMesh3D(geometry,material,{visibility:'gpu'});root.addChild(population);return {root,population,view:new SpatialView(root,camera,{gpuVisibility:gpuSpatialVisibility})};};`,
};
const moduleGroups: ReadonlyArray<readonly [string, RegExp]> = [
  ['optional-gpu-visibility', /WebGpuSpatialVisibility|spatialVisibility\.wgsl|gpuSpatialVisibility/],
  ['shaders', /\/shaders\/|spatialShaderSources/],
  ['webgl2-backend', /WebGl2SpatialRenderer/],
  ['webgpu-backend', /WebGpuSpatialRenderer/],
  ['retained-hierarchy', /SpatialPreparation|\/(?:Node3D|Mesh3D|Sprite3D|Transform3D)\./],
  ['instance-storage', /InstancedMesh3D|DirtyRangeTracker/],
  ['bounds-visibility-sort', /InstanceBoundsTree|sortDepthIndices|spatialRendering/],
  ['shadow-cache', /SpatialShadowCache/],
  ['resource-notifications', /spatialTextureObserver|resourceSignals/],
  ['view-dispatch', /\/(?:SpatialView|SpatialRenderer|Camera3D)\./],
  ['math', /\/math\//],
];
const measurements: Array<Record<string, unknown>> = [];
const report: Record<string, unknown> = {
  schema: 2,
  status: 'running',
  kind: values.source ? 'source-diagnostic' : 'fresh-production-distribution',
  boundary: 'complete-consumers-with-core-dependencies',
  canonicalPackageSizeGate: false,
  runnerSha256: hash(readFileSync(fileURLToPath(import.meta.url))),
  attribution: 'Module groups sum emitted minified input bytes; gzip and Brotli are measured only on each complete bundle.',
  measurements,
};

try {
  for (const [arm, root] of Object.entries(arms)) {
    if (!values.source) {
      execFileSync(process.execPath, ['--import', 'tsx', 'scripts/check-dist-fresh.ts'], { cwd: root, stdio: 'pipe' });
    }

    const transform = readFileSync(join(root, 'src/rendering/TransformBuffer.ts'), 'utf8');
    const floats = Number(/TRANSFORM_FLOATS_PER_ROW\s*=\s*(\d+)/.exec(transform)?.[1]);
    const tint = Number(/TRANSFORM_TINT_BYTES_PER_ROW\s*=\s*(\d+)/.exec(transform)?.[1]);
    assert(floats === 8 && tint === 4, `${arm}: widened ordinary 2D transform storage.`);
    const trackedDiff = execFileSync('git', ['diff', '--binary', 'HEAD', '--'], { cwd: root });
    report[arm] = {
      head: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(),
      tree: execFileSync('git', ['rev-parse', 'HEAD^{tree}'], { cwd: root, encoding: 'utf8' }).trim(),
      status: execFileSync('git', ['status', '--porcelain=v1'], { cwd: root, encoding: 'utf8' }).trim(),
      trackedDiffSha256: hash(trackedDiff),
      transformBytes: floats * 4 + tint,
      transformSourceSha256: hash(transform),
      packageSha256: hash(readFileSync(join(root, 'package.json'))),
      lockSha256: hash(readFileSync(join(root, 'pnpm-lock.yaml'))),
    };
    writeFileSync(join(output, `${arm}-tracked.diff`), trackedDiff);

    for (const [name, code] of Object.entries(cases)) {
      const gpuEntry = values.source
        ? ['src/rendering/3d/gpuSpatialVisibility.ts', 'packages/exojs-spatial/src/gpuSpatialVisibility.ts']
        : ['dist/esm/rendering/3d/gpuSpatialVisibility.js', 'dist/esm/spatial/gpuSpatialVisibility.js'];
      const hasGpu = gpuEntry.some(file => existsSync(join(root, file)));
      const gpu = name === 'core-plus-spatial-gpu' || name === 'spatial-gpu';

      if (gpu && !hasGpu) {
        continue;
      }

      const built = buildSync({
        absWorkingDir: root,
        stdin: { contents: code, resolveDir: root, sourcefile: 'qualified-consumer.ts', loader: 'ts' },
        outfile: join(output, `${arm}-${name}.js`),
        platform: 'browser',
        format: 'esm',
        bundle: true,
        minify: true,
        target: 'es2022',
        write: false,
        metafile: true,
        alias: {
          ...qualificationAliases(root, values.source),
        },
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
        .map(([path, value]) => ({ path, bytesInOutput: value.bytesInOutput }));
      const spatialModules = modules.filter(value =>
        /(?:^|\/)(?:packages\/exojs-spatial\/|dist\/esm\/spatial\/|(?:src|dist\/esm)\/(?:rendering|lighting|animation)\/3d\/)/.test(
          value.path,
        ),
      );
      const spatialShaderModules = spatialModules.filter(value => /shader|WebG(?:l2|pu)SpatialRenderer|SpatialRenderer/.test(value.path));
      const spatialMinifiedBytesByGroup: Record<string, number> = {};

      for (const module of spatialModules) {
        const group = moduleGroups.find(([, pattern]) => pattern.test(module.path))?.[0] ?? 'other-spatial';
        spatialMinifiedBytesByGroup[group] = (spatialMinifiedBytesByGroup[group] ?? 0) + module.bytesInOutput;
      }

      const sourceInputs = Object.keys(built.metafile.inputs)
        .sort()
        .map(path => ({ path, sha256: existsSync(resolve(root, path)) ? hash(readFileSync(resolve(root, path))) : null }));
      writeFileSync(join(output, `${arm}-${name}.inputs.json`), JSON.stringify(sourceInputs, null, 2));

      if (name === 'core-2d') {
        assert(spatialModules.length === 0, 'Pure 2D consumer emits spatial code.');
      }

      if (name === 'core-plus-spatial-math' || name === 'spatial-math') {
        assert(spatialShaderModules.length === 0, 'Math-only consumer emits spatial rendering or shaders.');
      }

      const complete = name === 'spatial-all' || name === 'core-plus-all-spatial';

      if (gpu || (complete && hasGpu)) {
        assert(
          modules.some(value => /WebGpuSpatialVisibility/.test(value.path)),
          'GPU visibility is missing from the requested consumer.',
        );
      } else {
        assert(
          !modules.some(value => /WebGpuSpatialVisibility|spatialVisibility\.wgsl|gpuSpatialVisibility/.test(value.path)),
          'Optional GPU visibility code leaked into an ordinary consumer.',
        );
      }

      const measurement = {
        arm,
        name,
        bytes: bytes.byteLength,
        gzipBytes: gzipSync(bytes, { level: 9 }).byteLength,
        brotliBytes: brotliCompressSync(bytes, { params: { [constants.BROTLI_PARAM_QUALITY]: 11 } }).byteLength,
        sha256: hash(bytes),
        consumerSourceSha256: hash(code),
        sourceInputsSha256: hash(JSON.stringify(sourceInputs)),
        spatialModules,
        spatialMinifiedBytesByGroup,
        moduleCount: modules.length,
      };
      measurements.push(measurement);
      console.log(`${arm} ${name}: ${measurement.gzipBytes} gzip bytes; ${spatialModules.length} emitted spatial modules`);
    }
  }

  report['status'] = 'passed';
} catch (error) {
  report['status'] = 'failed';
  report['error'] = error instanceof Error ? error.message : String(error);
  process.exitCode = 1;
} finally {
  writeFileSync(join(output, 'bundles.json'), JSON.stringify(report, null, 2));
}
