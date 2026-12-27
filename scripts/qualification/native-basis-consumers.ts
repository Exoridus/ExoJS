/** Offline package and real Vite consumer checks for the isolated native review package. */
import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { parseArgs } from 'node:util';

import { build } from 'vite';

import { verifyNativeBasisArtifacts } from '../lib/native-basis-artifacts.ts';
import { type ConsumerCheck, createConsumerProject, packPackage, runNodeCheck, typecheckConsumer } from '../release/external-consumers.ts';

const { values } = parseArgs({
  options: {
    package: { type: 'string', default: '.workspace/native-basis-package' },
    output: { type: 'string', default: '.workspace/native-basis-consumers' },
  },
});
const candidate = resolve(values.package);
const output = resolve(values.output);
mkdirSync(output, { recursive: true });
const runDirectory = mkdtempSync(join(output, 'run-'));
let consumer: ReturnType<typeof createConsumerProject> | undefined;
const checks: ConsumerCheck[] = [];
const report: Record<string, unknown> = {
  status: 'running',
  startedAt: new Date().toISOString(),
  scope:
    'Offline installed tarball, public ESM imports/declarations and real Vite production emission. Browser execution is a separate qualification.',
  checks,
};
writeFileSync(join(output, 'report.json'), `${JSON.stringify(report, null, 2)}\n`);

try {
  const qualification = JSON.parse(readFileSync(join(candidate, 'native-basis-qualification.json'), 'utf8')) as {
    artifactAuditPassed?: boolean;
  };
  report.qualification = qualification;

  if (qualification.artifactAuditPassed !== true) {
    throw new Error('Build and audit the private native review package first.');
  }

  const tarball = packPackage(candidate, runDirectory);
  report.tarball = {
    file: relative(output, tarball),
    bytes: readFileSync(tarball).length,
    sha256: createHash('sha256').update(readFileSync(tarball)).digest('hex'),
  };
  consumer = createConsumerProject([tarball]);
  checks.push(consumer.install);

  if (!consumer.install.ok) {
    throw new Error(consumer.install.detail);
  }

  const installed = join(consumer.dir, 'node_modules', '@codexo', 'exojs');
  report.installedAudit = verifyNativeBasisArtifacts(installed, { javaScript: 'basis-workers' });

  for (const path of ['dist/basis/ktx2.worker.js', 'dist/esm/assets/factories/basis/ktx2.worker.js']) {
    if (!readFileSync(join(installed, path)).equals(readFileSync(join(candidate, path)))) {
      throw new Error(`Packed worker differs: ${path}`);
    }
  }

  checks.push(
    runNodeCheck(
      consumer.dir,
      'installed ESM public API',
      'runtime.mjs',
      [
        "import { Application } from '@codexo/exojs'; import { Texture } from '@codexo/exojs/rendering';",
        "import { DebugLayer } from '@codexo/exojs/debug'; import { PhysicsDebugDraw } from '@codexo/exojs/debug/physics-2d';",
        "if (typeof Application !== 'function' || typeof Texture.fromPixels !== 'function' || !(PhysicsDebugDraw.prototype instanceof DebugLayer)) throw new Error('Public API mismatch.');",
        "console.log('NATIVE_PACKAGE_ESM_OK');",
      ].join('\n'),
      'NATIVE_PACKAGE_ESM_OK',
    ),
  );
  const source = [
    "import { Application, Scene } from '@codexo/exojs'; import { Sprite } from '@codexo/exojs/rendering';",
    'class TextureScene extends Scene {}',
    'const app = new Application({ scenes: { TextureScene }, canvas: { width: 256, height: 256 } });',
    'await app.start(TextureScene);',
    "const texture = await app.loader.load({ type: 'texture', source: '/texture.ktx2' });",
    'app.scenes.currentScene?.root.addChild(new Sprite(texture));',
  ].join('\n');

  for (const resolution of ['bundler', 'nodenext'] as const) {
    checks.push(typecheckConsumer(consumer.dir, `ordinary loader types (${resolution})`, `consumer-${resolution}`, source, resolution));
  }

  if (checks.some(check => !check.ok)) {
    throw new Error(JSON.stringify(checks.filter(check => !check.ok)));
  }

  writeFileSync(join(consumer.dir, 'main.ts'), source);
  writeFileSync(
    join(consumer.dir, 'index.html'),
    '<!doctype html><html lang="en"><head><title>Native Basis consumer</title></head><body><script type="module" src="/main.ts"></script></body></html>',
  );
  mkdirSync(join(consumer.dir, 'public'), { recursive: true });
  cpSync('test/fixtures/basis-native/corpus/atlas-64x64-uastc-zstd.ktx2', join(consumer.dir, 'public', 'texture.ktx2'));
  const viteOutput = join(runDirectory, 'vite');
  await build({
    root: consumer.dir,
    configFile: false,
    base: './',
    build: { target: 'es2022', outDir: viteOutput, emptyOutDir: true },
    worker: { format: 'es' },
  });
  report.viteAudit = verifyNativeBasisArtifacts(viteOutput, { javaScript: 'basis-workers' });
  const emitted = readdirSync(viteOutput, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile())
    .map(entry => join(entry.parentPath, entry.name));
  const workers = emitted.filter(file => /ktx2\.worker-[\w-]+\.js$/.test(file));

  if (workers.length !== 1) {
    throw new Error(`Expected one emitted native texture worker, found ${workers.length}.`);
  }

  report.viteWorker = {
    file: relative(output, workers[0]),
    bytes: readFileSync(workers[0]).length,
    sha256: createHash('sha256').update(readFileSync(workers[0])).digest('hex'),
  };
  report.status = 'passed';
} catch (error) {
  report.status = 'failed';
  report.error = error instanceof Error ? error.message : String(error);

  throw error;
} finally {
  report.finishedAt = new Date().toISOString();
  writeFileSync(join(output, 'report.json'), `${JSON.stringify(report, null, 2)}\n`);

  if (consumer !== undefined) {
    rmSync(consumer.dir, { recursive: true, force: true });
  }
}

console.info(`Native package and Vite qualification passed: ${join(output, 'report.json')}`);
