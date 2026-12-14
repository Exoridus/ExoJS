/** Reproducible optionality and incremental bundle measurements; never changes package budgets. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { brotliCompressSync, constants, gzipSync } from 'node:zlib';

import { createBuildDefinesFromRepo } from '@codexo/exojs-config/build-defines';
import { buildSync } from 'esbuild';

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
  "import { Application, Scene, Sprite, Texture, Graphics, View } from '@codexo/exojs';globalThis.exo={Application,Scene,Sprite,Texture,Graphics,View};";
const cases = {
  'core-2d': pure,
  'core-plus-spatial-math': `${pure}import {Vector3,Quaternion,Matrix4,Ray3,Plane3,Box3,Sphere3,Frustum} from '@codexo/exojs/spatial';globalThis.spatial={Vector3,Quaternion,Matrix4,Ray3,Plane3,Box3,Sphere3,Frustum};`,
  'core-plus-spatial-rendering': `${pure}import {Node3D,Camera3D,Mesh3D,Material3D,InstancedMesh3D,SpatialView,createBox3D} from '@codexo/exojs/spatial';globalThis.spatial={Node3D,Camera3D,Mesh3D,Material3D,InstancedMesh3D,SpatialView,createBox3D};`,
  'core-plus-all-spatial': `${pure}import * as spatial from '@codexo/exojs/spatial';globalThis.spatial=spatial;`,
  'core-plus-spatial-gpu': `${pure}import {Node3D,Camera3D,Mesh3D,Material3D,InstancedMesh3D,SpatialView,createBox3D} from '@codexo/exojs/spatial';import {gpuSpatialVisibility} from '@codexo/exojs/spatial/gpu';globalThis.spatial={Node3D,Camera3D,Mesh3D,Material3D,InstancedMesh3D,SpatialView,createBox3D,gpuSpatialVisibility};`,
};
const measurements: Array<Record<string, unknown>> = [];
const report: Record<string, unknown> = {
  schema: 1,
  status: 'running',
  kind: values.source ? 'source-diagnostic' : 'fresh-production-distribution',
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
    report[arm] = {
      head: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(),
      status: execFileSync('git', ['status', '--porcelain=v1'], { cwd: root, encoding: 'utf8' }).trim(),
      transformBytes: floats * 4 + tint,
      transformSourceSha256: hash(transform),
      packageSha256: hash(readFileSync(join(root, 'package.json'))),
    };

    for (const [name, code] of Object.entries(cases)) {
      const gpuEntry = join(root, values.source ? 'packages/exojs-spatial/src/gpu.ts' : 'dist/esm/spatial/gpu.js');

      if (name === 'core-plus-spatial-gpu' && !existsSync(gpuEntry)) {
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
          '@codexo/exojs': join(root, values.source ? 'src/index.ts' : 'dist/esm/index.js'),
          '@codexo/exojs/renderer-sdk': join(root, values.source ? 'src/renderer-sdk.ts' : 'dist/esm/renderer-sdk.js'),
          '@codexo/exojs/spatial': join(root, values.source ? 'packages/exojs-spatial/src/index.ts' : 'dist/esm/spatial/index.js'),
          '@codexo/exojs/spatial/gpu': gpuEntry,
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
      const spatialModules = modules.filter(value => /(?:^|\/)(?:packages\/exojs-spatial\/|dist\/esm\/spatial\/)/.test(value.path));
      const spatialShaderModules = spatialModules.filter(value => /shader|WebG(?:l2|pu)SpatialRenderer|SpatialRenderer/.test(value.path));

      if (name === 'core-2d') {
        assert(spatialModules.length === 0, 'Pure 2D consumer emits spatial code.');
      }

      if (name === 'core-plus-spatial-math') {
        assert(spatialShaderModules.length === 0, 'Math-only consumer emits spatial rendering or shaders.');
      }

      if (name !== 'core-plus-spatial-gpu') {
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
        spatialModules,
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
