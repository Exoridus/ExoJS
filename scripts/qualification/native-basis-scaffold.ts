/** Builds an actual generated application against the private native package, entirely offline. */
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';

import { verifyNativeBasisArtifacts } from '../lib/native-basis-artifacts.ts';
import { type ConsumerCheck, createConsumerProject, packPackage, run } from '../release/external-consumers.ts';

const { values } = parseArgs({
  options: {
    package: { type: 'string', default: '.workspace/native-basis-package' },
    output: { type: 'string', default: '.workspace/native-basis-scaffold' },
  },
});
const candidate = resolve(values.package);
const output = resolve(values.output);
const scaffolder = resolve('packages/create-exo-app');
mkdirSync(output, { recursive: true });
const runDirectory = mkdtempSync(join(output, 'run-'));
let consumer: ReturnType<typeof createConsumerProject> | undefined;
const checks: ConsumerCheck[] = [];
const report: Record<string, unknown> = {
  status: 'running',
  startedAt: new Date().toISOString(),
  scope:
    'Packed create-exo-app executable, generated minimal application, offline native package and template tooling installation, generated TypeScript/Vite configuration, and emitted texture-worker audit. Browser execution is separate.',
  environment: { node: process.version, platform: process.platform, arch: process.arch },
  runnerSha256: createHash('sha256')
    .update(readFileSync(new URL(import.meta.url)))
    .digest('hex'),
  checks,
};

const save = (): void => {
  const json = `${JSON.stringify(report, null, 2)}\n`;
  writeFileSync(join(runDirectory, 'report.json'), json);
  writeFileSync(join(output, 'report.json'), json);
};

const hash = (file: string): string => createHash('sha256').update(readFileSync(file)).digest('hex');
const describeFile = (file: string): { file: string; bytes: number; sha256: string } => ({
  file: relative(output, file).split('\\').join('/'),
  bytes: readFileSync(file).length,
  sha256: hash(file),
});

const command = (name: string, executable: string, args: string[], cwd: string): void => {
  const result = run(executable, args, cwd);
  const check: ConsumerCheck = { name, ok: result.code === 0, ...(result.code === 0 ? {} : { detail: result.output }) };
  checks.push(check);
  save();

  if (!check.ok) {
    throw new Error(`${name} failed:\n${result.output}`);
  }
};

save();

try {
  const qualification = JSON.parse(readFileSync(join(candidate, 'native-basis-qualification.json'), 'utf8')) as {
    artifactAuditPassed?: boolean;
  };
  report.qualification = qualification;

  if (qualification.artifactAuditPassed !== true) {
    throw new Error('Build and audit the private native review package first.');
  }

  if (!existsSync(join(scaffolder, 'dist/index.js'))) {
    throw new Error('Build the real scaffolder first: pnpm --filter create-exo-app build');
  }

  const nativeTarball = packPackage(candidate, runDirectory);
  const scaffolderTarball = packPackage(scaffolder, runDirectory);
  report.tarballs = { native: describeFile(nativeTarball), scaffolder: describeFile(scaffolderTarball) };
  consumer = createConsumerProject([nativeTarball, scaffolderTarball]);
  checks.push(consumer.install);
  save();

  if (!consumer.install.ok) {
    throw new Error(consumer.install.detail);
  }

  const installedScaffolder = join(consumer.dir, 'node_modules/create-exo-app');
  const installedEntry = join(installedScaffolder, 'bin/create-exo-app.js');
  report.scaffolder = {
    version: (JSON.parse(readFileSync(join(installedScaffolder, 'package.json'), 'utf8')) as { version: string }).version,
    binSha256: hash(installedEntry),
    entrySha256: hash(join(installedScaffolder, 'dist/index.js')),
    implementationSha256: hash(join(installedScaffolder, 'dist/scaffold.js')),
  };

  for (const file of ['bin/create-exo-app.js', 'dist/index.js', 'dist/scaffold.js']) {
    if (hash(join(installedScaffolder, file)) !== hash(join(scaffolder, file))) {
      throw new Error(`Packed scaffolder changed: ${file}`);
    }
  }

  const application = join(consumer.dir, 'application');
  command('packed scaffolder executable', process.execPath, [installedEntry, application, '--template', 'minimal'], consumer.dir);
  const generated = new Map<string, string>();

  for (const file of ['vite.config.ts', 'tsconfig.json', 'index.html', 'src/main.ts', 'src/scenes/MainScene.ts', 'package.json']) {
    generated.set(file, hash(join(application, file)));
  }

  report.generatedFiles = Object.fromEntries(generated);
  const packageFile = join(application, 'package.json');
  const manifest = JSON.parse(readFileSync(packageFile, 'utf8')) as {
    dependencies: Record<string, string>;
    devDependencies: Record<string, string>;
  };
  report.templateDependencies = { ...manifest.dependencies };
  report.templateDevDependencies = { ...manifest.devDependencies };
  const localPackages = join(application, 'packages');
  mkdirSync(localPackages);
  cpSync(nativeTarball, join(localPackages, 'codexo-exojs-native.tgz'));
  manifest.dependencies['@codexo/exojs'] = 'file:./packages/codexo-exojs-native.tgz';
  writeFileSync(packageFile, `${JSON.stringify(manifest, null, 2)}\n`);

  const mainFile = join(application, 'src/main.ts');
  writeFileSync(
    mainFile,
    `${readFileSync(mainFile, 'utf8')}\n${[
      "import { Sprite as NativeTextureSprite } from '@codexo/exojs/rendering';",
      "const nativeTexture = await app.loader.load({ type: 'texture', source: '/texture.ktx2' });",
      'app.scenes.currentScene?.root.addChild(new NativeTextureSprite(nativeTexture));',
      '',
    ].join('\n')}`,
  );
  const fixture = resolve('test/fixtures/basis-native/corpus/atlas-64x64-uastc-zstd.ktx2');
  cpSync(fixture, join(application, 'public/texture.ktx2'));
  report.fixture = { file: relative(process.cwd(), fixture), bytes: readFileSync(fixture).length, sha256: hash(fixture) };

  for (const file of ['vite.config.ts', 'tsconfig.json', 'index.html', 'src/scenes/MainScene.ts']) {
    if (generated.get(file) !== hash(join(application, file))) {
      throw new Error(`Generated application configuration changed: ${file}`);
    }
  }

  const sourceSnapshot = join(runDirectory, 'application');
  mkdirSync(sourceSnapshot);

  for (const file of ['vite.config.ts', 'tsconfig.json', 'index.html', 'package.json', 'src', 'public']) {
    cpSync(join(application, file), join(sourceSnapshot, file), { recursive: true });
  }

  command(
    'generated application install (offline; template tooling ranges unchanged)',
    'pnpm',
    ['install', '--offline', '--ignore-scripts', '--no-frozen-lockfile', '--reporter=append-only'],
    application,
  );
  const installed = join(application, 'node_modules/@codexo/exojs');
  report.installedAudit = verifyNativeBasisArtifacts(installed, { javaScript: 'basis-workers' });
  const installedManifest = JSON.parse(readFileSync(join(installed, 'package.json'), 'utf8')) as { name: string; version: string };
  report.installedEngine = { name: installedManifest.name, version: installedManifest.version };

  if (!realpathSync(installed).startsWith(realpathSync(consumer.dir) + sep)) {
    throw new Error('The generated application did not install its own package outside the repository.');
  }

  for (const file of ['dist/basis/ktx2.worker.js', 'dist/esm/assets/factories/basis/ktx2.worker.js']) {
    if (hash(join(installed, file)) !== hash(join(candidate, file))) {
      throw new Error(`Installed texture worker differs from the native candidate: ${file}`);
    }
  }

  report.tooling = Object.fromEntries(
    ['typescript', 'vite'].map(name => {
      const metadata = JSON.parse(readFileSync(join(application, 'node_modules', name, 'package.json'), 'utf8')) as { version: string };

      return [name, metadata.version];
    }),
  );
  const compiledInputs = new Map(['src/main.ts', 'package.json', 'public/texture.ktx2'].map(file => [file, hash(join(application, file))]));
  report.compiledInputs = Object.fromEntries(compiledInputs);
  command('generated TypeScript configuration', 'pnpm', ['exec', 'tsc', '--noEmit'], application);
  const viteOutput = join(runDirectory, 'vite');
  command('generated Vite configuration and production build', 'pnpm', ['exec', 'vite', 'build', '--outDir', viteOutput], application);
  report.viteAudit = verifyNativeBasisArtifacts(viteOutput, { javaScript: 'basis-workers' });
  const files = readdirSync(viteOutput, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile())
    .map(entry => join(entry.parentPath, entry.name));
  const workers = files.filter(file => /ktx2\.worker-[\w-]+\.js$/.test(file));

  if (workers.length !== 1) {
    throw new Error(`Expected one automatically emitted native texture worker, found ${workers.length}.`);
  }

  report.viteWorker = describeFile(workers[0]);
  report.buildFiles = files.map(describeFile);
  report.sourceSnapshot = relative(output, sourceSnapshot);
  const preservedFiles = ['vite.config.ts', 'tsconfig.json', 'index.html', 'src/scenes/MainScene.ts'];

  for (const file of preservedFiles) {
    if (generated.get(file) !== hash(join(application, file))) {
      throw new Error(`The application build modified a generated file: ${file}`);
    }
  }

  for (const [file, before] of compiledInputs) {
    if (hash(join(application, file)) !== before) {
      throw new Error(`The application build modified a compiled input: ${file}`);
    }
  }

  report.preservedGeneratedFiles = preservedFiles;
  report.status = 'passed';
} catch (error) {
  report.status = 'failed';
  report.error = error instanceof Error ? error.message : String(error);

  throw error;
} finally {
  report.finishedAt = new Date().toISOString();
  save();

  if (consumer !== undefined) {
    rmSync(consumer.dir, { recursive: true, force: true });
  }
}

console.info(`Native generated-application qualification passed: ${join(output, 'report.json')}`);
