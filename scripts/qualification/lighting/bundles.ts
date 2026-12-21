/** Matched installed-output optionality and incremental bundle measurements. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { gzipSync } from 'node:zlib';

import { createBuildDefinesFromRepo } from '@codexo/exojs-config/build-defines';
import { buildSync } from 'esbuild';

const { values } = parseArgs({
  options: {
    baseline: { type: 'string' },
    candidate: { type: 'string', default: process.cwd() },
    output: { type: 'string' },
  },
});
assert(
  values.baseline !== undefined && values.output !== undefined,
  'Provide --baseline <independent built checkout> --output <new directory>.',
);
const roots = { baseline: realpathSync(values.baseline), candidate: realpathSync(values.candidate) };
assert(roots.baseline !== roots.candidate, 'Independent checkouts are required.');
const output = resolve(values.output);
assert(!existsSync(output), 'Evidence already exists; choose a new directory.');
mkdirSync(output, { recursive: true });
const hash = (bytes: Uint8Array | string): string => createHash('sha256').update(bytes).digest('hex');
const core =
  "import{Application,Scene,Sprite,Texture,Graphics,View}from'@codexo/exojs';globalThis.core={Application,Scene,Sprite,Texture,Graphics,View};";
const spatial =
  "import{Node3D,Camera3D,Mesh3D,LitMaterial3D,InstancedMesh3D,SpatialView,createBox3D}from'@codexo/exojs/spatial';globalThis.spatial={Node3D,Camera3D,Mesh3D,LitMaterial3D,InstancedMesh3D,SpatialView,createBox3D};";
const cases = {
  'ordinary-2d': core,
  'ordinary-spatial': core + spatial,
  'spatial-indirect': `${core}${spatial}import{ScreenSpaceLighting}from'@codexo/exojs/spatial/lighting';globalThis.indirect=ScreenSpaceLighting;`,
};
const measurements: Array<Record<string, unknown>> = [];
const report: Record<string, unknown> = { schema: 1, status: 'running', measurements };

try {
  for (const [arm, root] of Object.entries(roots)) {
    execFileSync(process.execPath, ['--import', 'tsx', 'scripts/check-dist-fresh.ts'], { cwd: root, stdio: 'pipe' });
    report[arm] = {
      head: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(),
      status: execFileSync('git', ['status', '--porcelain=v1'], { cwd: root, encoding: 'utf8' }).trim(),
      sourceStamp: JSON.parse(readFileSync(join(root, 'dist/source-stamp.json'), 'utf8')),
      lockSha256: hash(readFileSync(join(root, 'pnpm-lock.yaml'))),
    };

    for (const [name, code] of Object.entries(cases)) {
      if (arm === 'baseline' && name === 'spatial-indirect') {
        continue;
      }

      const built = buildSync({
        absWorkingDir: root,
        stdin: { contents: code, loader: 'ts', resolveDir: root, sourcefile: 'lighting-consumer.ts' },
        outfile: join(output, `${arm}-${name}.js`),
        platform: 'browser',
        format: 'esm',
        target: 'es2022',
        bundle: true,
        minify: true,
        write: false,
        metafile: true,
        alias: {
          '@codexo/exojs': join(root, 'dist/esm/index.js'),
          '@codexo/exojs/renderer-sdk': join(root, 'dist/esm/renderer-sdk.js'),
          '@codexo/exojs/spatial': join(root, 'dist/esm/spatial/index.js'),
          '@codexo/exojs/spatial/lighting': join(root, 'dist/esm/spatial/lighting/index.js'),
        },
        define: createBuildDefinesFromRepo({ mode: 'production', packageDir: root, cwd: root }),
        logLevel: 'silent',
      });
      const bytes = built.outputFiles[0].contents;
      const modules = Object.values(built.metafile.outputs)
        .flatMap(value => Object.entries(value.inputs))
        .filter(([, value]) => value.bytesInOutput > 0)
        .map(([path, value]) => ({ path, bytesInOutput: value.bytesInOutput }));
      const illuminationModules = modules.filter(value => /dist\/esm\/spatial\/lighting\//.test(value.path));
      const spatialModules = modules.filter(value => /dist\/esm\/spatial\//.test(value.path));

      if (name === 'ordinary-2d') {
        assert(spatialModules.length === 0, 'Spatial code leaked into ordinary 2D consumer.');
      }

      if (name !== 'spatial-indirect') {
        assert(illuminationModules.length === 0, 'Optional GI code leaked into ordinary consumer.');
      } else {
        assert(illuminationModules.length > 0, 'Selected GI consumer omitted the requested implementation.');
      }

      const measured = {
        arm,
        name,
        bytes: bytes.byteLength,
        gzipBytes: gzipSync(bytes, { level: 9 }).byteLength,
        sha256: hash(bytes),
        illuminationModules,
        spatialModuleCount: spatialModules.length,
      };
      measurements.push(measured);
      writeFileSync(join(output, `${arm}-${name}.js`), bytes);
      writeFileSync(join(output, `${arm}-${name}.meta.json`), JSON.stringify(built.metafile, null, 2));
      console.log(`${arm}/${name}: ${measured.gzipBytes} gzip bytes; ${illuminationModules.length} GI modules`);
    }
  }

  report['status'] = 'passed';
} catch (error) {
  report['status'] = 'failed';
  report['error'] = String(error);
  process.exitCode = 1;
} finally {
  writeFileSync(join(output, 'bundles.json'), JSON.stringify(report, null, 2));
}
