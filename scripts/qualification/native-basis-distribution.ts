/** Builds and inspects a private, coordinated-version native Playground and Full ZIP. */
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';

import { verifyNativeBasisArtifacts } from '../lib/native-basis-artifacts.ts';
import { computeContentHash, hashTreeFiles, readSiteBuildManifest, verifySiteTree } from '../pages/site-manifest.ts';
import { type CommandInvocation, type CommandRunner, createExecRunner } from '../release/command-runner.ts';
import { createConsumerProject, runNodeCheck } from '../release/external-consumers.ts';
import { assembleFullReleaseTree, compressTree } from '../release/full-zip.ts';
import { isEngineExtension, LOCKSTEP_PACKAGES } from '../release/lockstep-packages.ts';
import { renderChecksums, serializeManifest, sha256File, verifyManifestArtifacts } from '../release/manifest.ts';
import { assertLockstepVersion, buildManifest, officialPackages, packOfficialTarballs } from '../release/prepare.ts';

const { values } = parseArgs({
  options: {
    package: { type: 'string', default: '.workspace/native-basis-package' },
    output: { type: 'string', default: '.workspace/native-basis-distribution' },
    'site-loader': { type: 'string', default: 'package-script' },
  },
});
const repository = process.cwd();
const candidate = resolve(values.package);
const output = resolve(values.output);

if (process.env.EXOJS_SKIP_DIST_CHECK === '1') {
  throw new Error('Native distribution qualification requires the real distribution freshness checks.');
}

if (!['package-script', 'node-import'].includes(values['site-loader'])) {
  throw new Error('Use --site-loader package-script or node-import.');
}

if (!output.startsWith(resolve('.workspace') + sep)) {
  throw new Error('Private distribution evidence must have its own directory below .workspace.');
}

if (candidate === output || candidate.startsWith(output + sep) || output.startsWith(candidate + sep)) {
  throw new Error('The input candidate and output must be separate, non-overlapping directories.');
}

mkdirSync(output, { recursive: true });
const directory = mkdtempSync(join(output, 'run-'));
const assemblyRoot = join(directory, 'assembly-root');
const staging = join(directory, 'npm');
const logDirectory = join(directory, 'logs');
const commands: Array<Record<string, unknown>> = [];
const audits: Array<Record<string, unknown>> = [];
const report: Record<string, unknown> = {
  status: 'running',
  startedAt: new Date().toISOString(),
  finishedAt: null,
  publishable: false,
  productionDefaultChanged: false,
  scope:
    'Actual package builds, native-selected static Playground build, existing Full ZIP assembler/compressor, extracted runtime/nested archive audits and coordinated adapter peer installation. Browser execution is separate.',
  runnerSha256: createHash('sha256')
    .update(readFileSync(new URL(import.meta.url)))
    .digest('hex'),
  environment: { node: process.version, platform: process.platform, arch: process.arch },
  siteLoader: values['site-loader'],
  commands,
  audits,
};
const originalEnvironment = Object.fromEntries(
  ['EXOJS_PACKAGE_PATH', 'EXOJS_SITE_CHANNEL', 'EXOJS_SITE_BASE', 'EXOJS_SITE_LOCAL_TEST', 'EXOJS_SITE_SOURCE_SHA'].map(name => [
    name,
    process.env[name],
  ]),
);
let consumer: ReturnType<typeof createConsumerProject> | undefined;
let productionBefore: ReturnType<typeof productionFingerprint> | undefined;

const save = (): void => {
  const json = `${JSON.stringify(report, null, 2)}\n`;
  writeFileSync(join(directory, 'report.json'), json);
  writeFileSync(join(output, 'report.json'), json);
};

const fingerprint = (root: string): { files: number; bytes: number; contentHash: string } => {
  const files = hashTreeFiles(root);

  return { files: files.length, bytes: files.reduce((total, file) => total + file.size, 0), contentHash: computeContentHash(files) };
};

const productionFingerprint = (): { package: ReturnType<typeof sha256File>; dist: ReturnType<typeof fingerprint> } => ({
  package: sha256File(resolve('package.json')),
  dist: fingerprint(resolve('dist')),
});

const execute = createExecRunner({ echo: true, logDirectory });
const runner: CommandRunner = {
  run(invocation) {
    const startedAt = new Date().toISOString();
    const result = execute.run(invocation);
    commands.push({
      command: invocation.command,
      args: invocation.args,
      cwd: relative(repository, invocation.cwd ?? repository),
      startedAt,
      finishedAt: new Date().toISOString(),
      exitCode: result.code,
      ...(result.logPath === undefined ? {} : { log: relative(output, result.logPath), logSha256: sha256File(result.logPath).sha256 }),
    });
    save();

    return result;
  },
};

const checked = (invocation: CommandInvocation): void => {
  const result = runner.run(invocation);

  if (result.code !== 0) {
    throw new Error(`${invocation.command} ${invocation.args.join(' ')} failed (${result.code}).\n${result.stderr || result.stdout}`);
  }
};

const buildSite = (): void => {
  if (values['site-loader'] === 'package-script') {
    checked({ command: 'pnpm', args: ['site:build'], cwd: repository });

    return;
  }

  const rootScripts = (JSON.parse(readFileSync(resolve('package.json'), 'utf8')) as { scripts: Record<string, string> }).scripts;
  const siteRoot = resolve('site');
  const siteScripts = (JSON.parse(readFileSync(join(siteRoot, 'package.json'), 'utf8')) as { scripts: Record<string, string> }).scripts;
  const expected = {
    build:
      'pnpm test:ai && pnpm vendor:sync && pnpm examples:sync && astro build && pagefind --site dist && tsx scripts/build-ai.ts && tsx scripts/write-site-build.ts',
    'vendor:sync': 'pnpm vendor:sync:exo && pnpm vendor:sync:monaco',
    'vendor:sync:exo': 'tsx scripts/sync-exo-vendor.ts',
    'vendor:sync:monaco': 'tsx scripts/sync-monaco-vendor.ts',
    'examples:sync': 'tsx scripts/sync-examples-static.ts',
    'test:ai': 'node --import tsx --test scripts/ai/guide-text.test.ts',
  };

  if (
    rootScripts['site:build'] !== 'tsx scripts/check-dist-fresh.ts && pnpm --filter @codexo/exojs-examples build' ||
    rootScripts['presite:build'] !== undefined ||
    rootScripts['postsite:build'] !== undefined ||
    Object.entries(expected).some(([name, script]) => siteScripts[name] !== script) ||
    Object.keys(expected).some(name => siteScripts[`pre${name}`] !== undefined || siteScripts[`post${name}`] !== undefined)
  ) {
    throw new Error('The declared site build recipe changed; review its node-import invocation mapping before running.');
  }

  report.siteBuildRecipe = expected;
  checked({ command: process.execPath, args: ['--import', 'tsx', 'scripts/check-dist-fresh.ts'], cwd: repository });

  checked({ command: process.execPath, args: ['--import', 'tsx', '--test', 'scripts/ai/guide-text.test.ts'], cwd: siteRoot });

  for (const script of ['sync-exo-vendor', 'sync-monaco-vendor', 'sync-examples-static']) {
    checked({ command: process.execPath, args: ['--import', 'tsx', `scripts/${script}.ts`], cwd: siteRoot });
  }

  checked({ command: 'pnpm', args: ['exec', 'astro', 'build'], cwd: siteRoot });
  checked({ command: 'pnpm', args: ['exec', 'pagefind', '--site', 'dist'], cwd: siteRoot });
  checked({ command: process.execPath, args: ['--import', 'tsx', 'scripts/build-ai.ts'], cwd: siteRoot });
  checked({ command: process.execPath, args: ['--import', 'tsx', 'scripts/write-site-build.ts'], cwd: siteRoot });
};

const verifyWorkerClosure = (root: string, sourceDist: string): Record<string, string> => {
  const workers: Record<string, string> = {};

  for (const path of ['basis/ktx2.worker.js', 'esm/assets/factories/basis/ktx2.worker.js']) {
    const actual = sha256File(join(root, path)).sha256;

    if (actual !== sha256File(join(sourceDist, path)).sha256) {
      throw new Error(`Copied texture worker differs from its selected package: ${root}/${path}`);
    }

    workers[path] = actual;
  }

  return workers;
};

save();

try {
  productionBefore = productionFingerprint();
  report.productionBefore = productionBefore;
  const sourceRevision = runner.run({ command: 'git', args: ['rev-parse', 'HEAD'], cwd: repository });
  const sourceState = runner.run({ command: 'git', args: ['status', '--porcelain'], cwd: repository });

  if (sourceRevision.code !== 0 || sourceState.code !== 0) {
    throw new Error('Cannot record the actual starting source identity.');
  }

  const sourceSha = sourceRevision.stdout.trim();
  report.startedHead = sourceSha;
  report.dirtyAtStart = sourceState.stdout.trim().length > 0;
  process.env.EXOJS_SITE_SOURCE_SHA = sourceSha;
  report.sourceHashes = Object.fromEntries(
    ['site/scripts/sync-exo-vendor.ts', 'site/scripts/sync-project-packages.ts', 'scripts/release/full-zip.ts'].map(file => [
      file,
      sha256File(resolve(file)).sha256,
    ]),
  );
  checked({ command: process.execPath, args: ['--import', 'tsx', 'scripts/check-dist-fresh.ts'], cwd: repository });
  const qualification = JSON.parse(readFileSync(join(candidate, 'native-basis-qualification.json'), 'utf8')) as {
    artifactAuditPassed?: boolean;
  };

  if (qualification.artifactAuditPassed !== true) {
    throw new Error('Build and audit the private native package first.');
  }

  report.inputCandidate = { qualification, dist: fingerprint(join(candidate, 'dist')) };
  const coordinated = officialPackages(repository);
  const version = assertLockstepVersion(coordinated);

  if (!/^\d+\.\d+\.\d+$/.test(version)) {
    throw new Error('This private peer-compatibility check requires the current coordinated stable base version.');
  }

  cpSync(candidate, assemblyRoot, { recursive: true });
  const coreManifestPath = join(assemblyRoot, 'package.json');
  const coreManifest = JSON.parse(readFileSync(coreManifestPath, 'utf8')) as {
    version: string;
    private: boolean;
    files: string[];
  };
  const originalVersion = coreManifest.version;
  coreManifest.version = version;
  coreManifest.private = true;

  if (!coreManifest.files.includes('native-basis-qualification.json')) {
    coreManifest.files.push('native-basis-qualification.json');
  }

  writeFileSync(coreManifestPath, `${JSON.stringify(coreManifest, null, 2)}\n`);
  const privateMarker = {
    ...qualification,
    publishable: false,
    productionDefaultChanged: false,
    qualificationOnly: true,
    private: true,
    packageVersion: version,
    originalCandidateVersion: originalVersion,
    purpose: 'Exercise unchanged coordinated adapter peers using the private native implementation; not a publishable release.',
  };
  writeFileSync(join(assemblyRoot, 'native-basis-qualification.json'), `${JSON.stringify(privateMarker, null, 2)}\n`);
  report.privateCore = { version, originalVersion, manifest: sha256File(coreManifestPath), dist: fingerprint(join(assemblyRoot, 'dist')) };

  if (fingerprint(join(assemblyRoot, 'dist')).contentHash !== fingerprint(join(candidate, 'dist')).contentHash) {
    throw new Error('Creating the private coordinated-version package changed its runtime.');
  }

  const sourceDist = join(assemblyRoot, 'dist');
  const runtimeFiles = hashTreeFiles(sourceDist).filter(file => /\.[mc]?js$/.test(file.path));

  const auditCore = (name: string, root: string, site = false): void => {
    const audit = verifyNativeBasisArtifacts(root, { javaScript: 'basis-workers' });
    const files = runtimeFiles.filter(
      file => !site || file.path.startsWith('esm/') || file.path.startsWith('basis/') || file.path === 'exo.esm.js',
    );

    for (const file of files) {
      if (sha256File(join(root, file.path)).sha256 !== file.sha256) {
        throw new Error(`Runtime file differs in ${name}: ${file.path}`);
      }
    }

    audits.push({ name, ...audit, runtimeFilesCompared: files.length, workers: verifyWorkerClosure(root, sourceDist) });
    save();
  };

  auditCore('private coordinated-version core', sourceDist);

  for (const pkg of coordinated.filter(pkg => pkg.name !== '@codexo/exojs')) {
    const manifest = JSON.parse(readFileSync(join(pkg.dir, 'package.json'), 'utf8')) as { scripts?: { build?: string } };

    if (manifest.scripts?.build !== undefined) {
      checked({ command: 'pnpm', args: ['--filter', pkg.name, 'build'], cwd: repository });
    }
  }

  for (const name of ['@codexo/exojs-build', '@codexo/exojs-assets', '@codexo/exojs-cli']) {
    checked({ command: 'pnpm', args: ['--filter', name, 'build'], cwd: repository });
  }

  process.env.EXOJS_SITE_CHANNEL = 'next';
  delete process.env.EXOJS_SITE_BASE;
  delete process.env.EXOJS_SITE_LOCAL_TEST;
  process.env.EXOJS_PACKAGE_PATH = repository;
  checked({ command: process.execPath, args: ['--import', 'tsx', 'site/scripts/sync-exo-vendor.ts'], cwd: repository });
  const vendor = resolve('site/public/vendor/exojs');
  report.defaultVendor = {
    workers: verifyWorkerClosure(vendor, resolve('dist')),
    bundledAudit: verifyNativeBasisArtifacts(join(vendor, 'basis')),
    esmAudit: verifyNativeBasisArtifacts(join(vendor, 'esm/assets/factories/basis')),
  };

  process.env.EXOJS_PACKAGE_PATH = assemblyRoot;
  buildSite();
  const siteDist = resolve('site/dist');
  const siteManifest = readSiteBuildManifest(siteDist);
  const siteProblems = verifySiteTree(siteDist, siteManifest);
  const builtProjectIdentity = JSON.parse(readFileSync(join(siteDist, 'vendor/project-packages.json'), 'utf8')) as { sourceSha: string };

  if (siteManifest.sourceSha !== sourceSha || builtProjectIdentity.sourceSha !== sourceSha) {
    throw new Error('The Playground site and its exported packages disagree with the pinned source identity.');
  }

  if (siteProblems.length > 0) {
    throw new Error(`The actual native site build differs from its manifest:\n${siteProblems.join('\n')}`);
  }

  report.site = {
    manifest: sha256File(join(siteDist, 'site-build.json')),
    sourceSha: siteManifest.sourceSha,
    channel: siteManifest.channel,
    basePath: siteManifest.basePath,
    files: siteManifest.fileCount,
    bytes: siteManifest.totalBytes,
    contentHash: siteManifest.contentHash,
  };
  auditCore('built Playground core', join(siteDist, 'vendor/exojs'), true);

  const packages = coordinated.map(pkg => (pkg.name === '@codexo/exojs' ? { ...pkg, dir: assemblyRoot } : pkg));
  assertLockstepVersion(packages);
  const packed = packOfficialTarballs(runner, packages, staging);
  const manifest = buildManifest(version, sourceSha, packed);
  writeFileSync(join(staging, 'release-manifest.json'), serializeManifest(manifest));
  writeFileSync(join(staging, 'checksums.sha256'), renderChecksums(manifest));
  const manifestProblems = verifyManifestArtifacts(manifest, file => join(staging, file));

  if (manifestProblems.length > 0) {
    throw new Error(JSON.stringify(manifestProblems));
  }

  report.packages = manifest.packages;

  for (const pkg of LOCKSTEP_PACKAGES.filter(isEngineExtension)) {
    cpSync(resolve(pkg.dir, 'dist'), join(assemblyRoot, pkg.dir, 'dist'), { recursive: true });
  }

  cpSync(resolve('examples'), join(assemblyRoot, 'examples'), {
    recursive: true,
    filter: path => !['assets', 'shared'].includes(relative(resolve('examples'), path).split(sep)[0]),
  });
  const tree = assembleFullReleaseTree({
    version,
    rootDir: assemblyRoot,
    stagingDir: staging,
    siteDistDir: siteDist,
    outDir: directory,
    manifest,
  });

  if (tree.forbidden.length > 0) {
    throw new Error(`The existing Full ZIP content scan failed: ${JSON.stringify(tree.forbidden)}`);
  }

  writeFileSync(join(tree.treeDir, 'native-basis-qualification.json'), `${JSON.stringify(privateMarker, null, 2)}\n`);
  writeFileSync(
    join(tree.treeDir, 'README-PRIVATE-NATIVE-QUALIFICATION.md'),
    [
      '# Private native texture distribution qualification',
      '',
      'This archive is an unpublished qualification artifact, not an accepted ExoJS release.',
      `Its private native core uses ${version} only to exercise the unchanged coordinated adapter peer ranges.`,
      `The original candidate package version was ${originalVersion}. Runtime bytes are unchanged.`,
      'Core remains private:true. No production manifest, default runtime, npm release or site deployment was changed.',
      'See native-basis-qualification.json, release-manifest.json and the checksum manifests for artifact identity.',
      '',
    ].join('\n'),
  );
  const checksumFiles = hashTreeFiles(tree.treeDir);
  writeFileSync(
    join(tree.treeDir, 'content-checksums.sha256'),
    `${checksumFiles.map(file => `${file.sha256}  ${file.path}`).join('\n')}\n`,
  );
  const assembled = fingerprint(tree.treeDir);
  const archive = compressTree(runner, {
    treeDir: tree.treeDir,
    treeName: `exojs-v${version}-native-private-qualification`,
    outDir: directory,
  });
  report.archive = { file: relative(output, archive.zipPath), bytes: archive.bytes, sha256: archive.sha256, assembled };
  const extracted = join(directory, 'extracted');
  mkdirSync(extracted);
  checked({ command: 'unzip', args: ['-q', archive.zipPath, '-d', extracted], cwd: repository });

  if (fingerprint(extracted).contentHash !== assembled.contentHash) {
    throw new Error('The extracted Full ZIP differs from its actual assembled tree.');
  }

  checked({ command: 'sha256sum', args: ['-c', 'checksums.sha256'], cwd: extracted });
  checked({ command: 'sha256sum', args: ['-c', 'content-checksums.sha256'], cwd: extracted });
  const extractedSite = join(extracted, 'site');
  const extractedSiteProblems = verifySiteTree(extractedSite, siteManifest, {
    allowExtra: path => path === 'serve.mjs' || path === 'README.md',
  });

  if (extractedSiteProblems.length > 0) {
    throw new Error(`The Full ZIP site differs from the built site:\n${extractedSiteProblems.join('\n')}`);
  }

  auditCore('Full ZIP top-level vendor core', join(extracted, 'vendor/exojs'));
  auditCore('Full ZIP site vendor core', join(extractedSite, 'vendor/exojs'), true);
  const projectManifestPath = join(extractedSite, 'vendor/project-packages.json');
  const projectManifest = JSON.parse(readFileSync(projectManifestPath, 'utf8')) as {
    sourceSha: string;
    packages: Record<string, { path: string; version: string; bytes: number; sha256: string }>;
  };

  if (projectManifest.sourceSha !== sourceSha) {
    throw new Error('The extracted Playground project manifest lost its pinned source identity.');
  }

  for (const entry of Object.values(projectManifest.packages)) {
    const file = sha256File(join(extractedSite, entry.path));

    if (file.sha256 !== entry.sha256 || file.bytes !== entry.bytes) {
      throw new Error(`The extracted site project-package manifest differs: ${entry.path}`);
    }
  }

  const coreRecord = manifest.packages.find(pkg => pkg.name === '@codexo/exojs');
  const projectCore = projectManifest.packages['@codexo/exojs'];

  if (
    coreRecord === undefined ||
    projectCore === undefined ||
    coreRecord.sha256 !== projectCore.sha256 ||
    projectCore.version !== version
  ) {
    throw new Error('The Full ZIP and Playground export did not pack the same selected core.');
  }

  report.projectPackages = { manifest: sha256File(projectManifestPath), packages: projectManifest.packages };

  for (const [name, tarball] of [
    ['Full ZIP npm core', join(extracted, 'npm', coreRecord.file)],
    ['Full ZIP Playground project core', join(extractedSite, projectCore.path)],
  ]) {
    const unpacked = join(directory, name.replaceAll(' ', '-').toLowerCase());
    mkdirSync(unpacked);
    checked({ command: 'tar', args: ['-xzf', tarball, '-C', unpacked], cwd: repository });
    const packageRoot = join(unpacked, 'package');
    const metadata = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8')) as { private?: boolean; version: string };

    if (metadata.private !== true || metadata.version !== version || !existsSync(join(packageRoot, 'native-basis-qualification.json'))) {
      throw new Error(`${name} lost its private qualification identity.`);
    }

    auditCore(name, join(packageRoot, 'dist'));
  }

  const peerNames = new Set(['@codexo/exojs', '@codexo/exojs-tiled', '@codexo/exojs/aseprite', '@codexo/exojs/ldtk']);
  consumer = createConsumerProject(manifest.packages.filter(pkg => peerNames.has(pkg.name)).map(pkg => join(extracted, 'npm', pkg.file)));
  report.peerInstall = consumer.install;

  if (!consumer.install.ok) {
    throw new Error(consumer.install.detail);
  }

  const peerImport = runNodeCheck(
    consumer.dir,
    'coordinated native core and real adapter imports',
    'adapters.mjs',
    `${[...peerNames].map(name => `import ${JSON.stringify(name)};`).join('\n')}\nconsole.log('NATIVE_ADAPTERS_OK');\n`,
    'NATIVE_ADAPTERS_OK',
  );
  report.peerImport = peerImport;

  if (!peerImport.ok) {
    throw new Error(peerImport.detail);
  }

  report.status = 'passed';
} catch (error) {
  report.status = 'failed';
  report.error = error instanceof Error ? error.message : String(error);
} finally {
  for (const [name, value] of Object.entries(originalEnvironment)) {
    if (value === undefined) {
      delete process.env[name];
    } else {
      process.env[name] = value;
    }
  }

  try {
    if (consumer !== undefined) {
      rmSync(consumer.dir, { recursive: true, force: true });
    }
  } catch (error) {
    report.status = 'failed';
    report.cleanupError = error instanceof Error ? error.message : String(error);
  }

  try {
    const productionAfter = productionFingerprint();
    report.productionAfter = productionAfter;
    report.productionUnchanged = JSON.stringify(productionBefore) === JSON.stringify(productionAfter);

    if (report.productionUnchanged !== true) {
      report.status = 'failed';
      report.productionError = 'The production package manifest or root dist changed during qualification.';
    }
  } catch (error) {
    report.status = 'failed';
    report.productionUnchanged = false;
    report.productionError = error instanceof Error ? error.message : String(error);
  }

  try {
    const finishedRevision = runner.run({ command: 'git', args: ['rev-parse', 'HEAD'], cwd: repository });
    const finishedState = runner.run({ command: 'git', args: ['status', '--porcelain'], cwd: repository });

    if (finishedRevision.code !== 0 || finishedState.code !== 0) {
      report.status = 'failed';
      report.provenanceError = 'Cannot record the source identity at completion.';
    } else {
      report.finishedHead = finishedRevision.stdout.trim();
      report.dirtyAtFinish = finishedState.stdout.trim().length > 0;
    }
  } catch (error) {
    report.status = 'failed';
    report.provenanceError = error instanceof Error ? error.message : String(error);
  }

  report.finishedAt = new Date().toISOString();
  save();
}

if (report.status !== 'passed') {
  throw new Error(`Private native distribution qualification failed. See ${join(directory, 'report.json')}`);
}

console.info(`Private native Full ZIP and Playground artifacts passed: ${join(directory, 'report.json')}`);
