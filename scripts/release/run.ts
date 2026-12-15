#!/usr/bin/env tsx
/**
 * Coordinated-release driver - the local/CI entrypoint for the two-stage,
 * build-once release pipeline.
 *
 *   tsx scripts/release/run.ts prepare   [--build] [--skip-attw] [--skip-consumers] [--skip-zip]
 *   tsx scripts/release/run.ts full-zip
 *   tsx scripts/release/run.ts publish   [--execute] [--no-check-existing]
 *   tsx scripts/release/run.ts bootstrap <package> [--execute] [--skip-build]
 *   tsx scripts/release/run.ts publish-independent <package> [--execute] [--skip-build]
 *   tsx scripts/release/run.ts registry-plan [--version X.Y.Z]
 *
 * `prepare` builds (optionally), freezes the exact source revision (failing on
 * a dirty tree or unknown revision), packs one tarball per lockstep package WITHOUT
 * rebuilding them, hashes them into `release-manifest.json` + `checksums.sha256`,
 * runs attw and the external-consumer smoke against those exact tarballs, and
 * assembles the Full GitHub Release ZIP. `publish` consumes only the prepared
 * artifacts - it re-hashes them (build-once guard) and never builds. The real
 * publish is gated behind `--execute`; the default is a dry-run.
 *
 * `bootstrap` is the one-off first publish of a package name npm has never
 * seen, which the coordinated release cannot do - see `bootstrap-publish.ts`.
 * `publish-independent` publishes a further version of a package that is off
 * the engine's lockstep line, which no coordinated release ever touches. Both
 * stand outside the build-once pipeline and touch one package each.
 *
 * `registry-plan` prints and records (`.release/registry-plan.{json,txt}`) the
 * ordered registry actions of the release of `--version` (default: the current
 * Core version), including which legacy shims it publishes and deprecates and
 * why the others are not republished. It is a dry run only: it reads the
 * working tree and release tags and has no execute mode.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { checkAllTarballTypes } from './attw.ts';
import {
  downloadApprovedBenchmarkEvidence,
  type PublicationBenchmark,
  qualifyPublicationBenchmark,
  requiresBenchmarkEvidence,
} from './benchmark-evidence.ts';
import { bootstrapPublish, bootstrapTargets } from './bootstrap-publish.ts';
import { createExecRunner } from './command-runner.ts';
import { verifyExternalConsumers } from './external-consumers.ts';
import { assembleFullReleaseTree, compressTree, treeBytes } from './full-zip.ts';
import { shimReleaseStatus } from './legacy-shims.ts';
import { LEGACY_SHIMS, LOCKSTEP_PACKAGES } from './lockstep-packages.ts';
import { type ReleaseManifest, renderChecksums, serializeManifest, verifyFullReleaseZip } from './manifest.ts';
import { prepareRelease } from './prepare.ts';
import { defaultPublishOptions, publishRelease, renderPublishSummary } from './publish.ts';
import { buildRegistryPlan, RegistryPlanError, renderRegistryPlan, writeRegistryPlan } from './registry-plan.ts';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const releaseDir = resolve(repoRoot, '.release');
const stagingDir = resolve(releaseDir, 'artifacts');
const siteDistDir = resolve(repoRoot, 'site', 'dist');
const manifestPath = resolve(stagingDir, 'release-manifest.json');

const runner = createExecRunner({ echo: true, logDirectory: resolve(repoRoot, '.workspace/logs') });
const argv = process.argv.slice(2);
const has = (flag: string): boolean => argv.includes(flag);

const log = (message: string): void => {
  process.stdout.write(`${message}\n`);
};

// A `never` return only ends control flow for the caller when the callee is a
// function declaration or a constant with an explicit type annotation.
type Abort = (message: string) => never;

const die: Abort = message => {
  process.stderr.write(`\n✗ ${message}\n`);
  process.exit(1);
};

const ensureBuilt = (): void => {
  // The scaffolder (`cli` profile) emits a flat `dist/`; only the libraries carry `dist/esm`.
  const dists = LOCKSTEP_PACKAGES.map(p => resolve(repoRoot, p.dir, 'profile' in p && p.profile === 'cli' ? 'dist' : 'dist/esm'));
  const missing = dists.filter(d => !existsSync(d));

  if (missing.length > 0) {
    die(`Not built — missing ${missing.join(', ')}. Run "pnpm build" + extension builds, or pass --build.`);
  }
};

const build = (): void => {
  log('\n→ Building core + extensions (build-once)…');

  // Every lockstep package except Core lives in its own directory and is built
  // with `pnpm --filter <name> build`; pnpm resolves workspace-dependency order
  // itself (e.g. tilemap before tiled/ldtk). Core is the repository root and
  // its `pnpm build` is that root build.
  //
  // Keyed on the directory rather than on `isExtension`: the scaffolder is a
  // lockstep package that is not an extension, and building it with the root
  // `pnpm build` compiles the engine instead of the CLI - which then packs with
  // no `dist/` at all, because packing deliberately skips `prepack`.
  for (const pkg of LOCKSTEP_PACKAGES) {
    const args = pkg.dir === '.' ? ['build'] : ['--filter', pkg.name, 'build'];
    const r = runner.run({ command: 'pnpm', args, cwd: repoRoot });

    if (r.code !== 0) {
      die(`build failed for ${pkg.name}:\n${r.stderr || r.stdout}`);
    }
  }
};

const writeManifest = (manifest: ReleaseManifest): void => {
  writeFileSync(manifestPath, serializeManifest(manifest), 'utf8');
  writeFileSync(resolve(stagingDir, 'checksums.sha256'), renderChecksums(manifest), 'utf8');
};

/** Resolve and freeze the revision. Fails on dirty tree or unknown revision. */
const freezeRevision = (): string => {
  log('\n→ Freezing revision…');

  // `git diff`, not `git diff-index`: the build rewrites generated files whose
  // content is unchanged, which leaves them stat-dirty. `diff-index` answers
  // from the stat cache alone and reports that as a modified working tree, so a
  // release prepared straight after a build failed on a tree that `git status`
  // calls clean. `diff` hashes the content and answers the question actually
  // being asked here.
  const dirtyResult = runner.run({ command: 'git', args: ['diff', '--quiet', 'HEAD', '--'] });

  if (dirtyResult.code !== 0) {
    // Name the paths: "the tree is dirty" is unactionable in a CI log that has
    // just run a build over generated files, and the reason is usually one
    // committed artefact the build legitimately rewrites.
    const changed = runner.run({ command: 'git', args: ['diff', '--name-only', 'HEAD', '--'] });
    const paths = changed.stdout
      .split('\n')
      .map((line: string) => line.trim())
      .filter(Boolean);
    die(
      [
        'Working tree is dirty — a release must be prepared from a clean tree. Commit or stash changes first.',
        ...(paths.length ? ['', `${paths.length} differing path(s):`, ...paths.slice(0, 20).map((p: string) => `    ${p}`)] : []),
      ].join('\n'),
    );
  }

  const explicit = process.env['EXOJS_REVISION'];
  const resolved = runner.run({ command: 'git', args: ['rev-parse', 'HEAD'], cwd: repoRoot });
  const revision = resolved.stdout.trim();

  if (resolved.code !== 0 || !/^[0-9a-f]{40}$/.test(revision)) {
    die('Cannot determine the exact checkout revision; release preparation requires Git metadata.');
  }

  if (explicit && explicit !== revision) {
    die(`EXOJS_REVISION ${explicit} differs from checkout ${revision}; refusing to mislabel release artifacts.`);
  }

  log(`  revision: ${revision} (short: ${revision.slice(0, 7)})`);

  return revision;
};

const doPrepare = (): void => {
  mkdirSync(releaseDir, { recursive: true });

  if (has('--build')) {
    build();
  } else {
    ensureBuilt();
  }

  const revision = freezeRevision();

  log('\n→ Packing lockstep tarballs (no rebuild) + manifest + checksums…');
  const prepared = prepareRelease(runner, { rootDir: repoRoot, stagingDir, revision });
  let manifest = prepared.manifest;
  log(`  packed: ${manifest.packages.map(p => `${p.name}@${p.version} (${p.bytes}B)`).join(', ')}`);
  log(`  revision: ${manifest.shortRevision} (${manifest.revision})`);

  if (!has('--skip-attw')) {
    log('\n→ attw (are-the-types-wrong) on each tarball…');
    const attw = checkAllTarballTypes(runner, prepared.tarballs);

    for (const r of attw.results) {
      log(`  ${r.ok ? '✓' : '✗'} ${r.tarball.split(/[\\/]/).pop()}${r.detail ? ` — ${r.detail}` : ''}`);
    }

    if (!attw.ok) {
      die('attw bundler check failed.');
    }
  }

  if (!has('--skip-consumers')) {
    log('\n→ External consumers (Node ESM + TypeScript bundler resolution, offline, outside repo)…');
    // Offline-smoke subset only: `@codexo/exojs-react` is excluded because its
    // `react`/`react-dom` peers cannot be resolved in an offline throwaway
    // project. attw still type-checks every packed tarball (react included).
    // Literal union from `as const` again - the manifest supplies plain strings.
    // The legacy shims a release packs are smoke-tested with it: they peer on Core
    // alone, so they install offline next to the Core tarball.
    const smokeNames: ReadonlySet<string> = new Set([
      ...LOCKSTEP_PACKAGES.filter(p => p.inOfflineSmoke).map(p => p.name),
      ...LEGACY_SHIMS.map(p => p.name),
    ]);
    const smokeTarballs = manifest.packages.filter(p => smokeNames.has(p.name)).map(p => resolve(stagingDir, p.file));
    const consumers = verifyExternalConsumers(smokeTarballs);

    for (const c of consumers.checks) {
      log(`  ${c.ok ? '✓' : '✗'} ${c.name}${c.detail ? ` — ${c.detail}` : ''}`);
    }

    if (!consumers.ok) {
      die('external consumer smoke failed.');
    }
  }

  if (!has('--skip-zip')) {
    log('\n→ Assembling Full GitHub Release ZIP…');

    if (!existsSync(siteDistDir)) {
      die(`Missing ${siteDistDir}. Run "pnpm site:build" first.`);
    }

    const tree = assembleFullReleaseTree({
      version: manifest.version,
      rootDir: repoRoot,
      stagingDir,
      siteDistDir,
      outDir: releaseDir,
      manifest,
    });

    if (tree.forbidden.length > 0) {
      for (const hit of tree.forbidden) {
        log(`  ✗ forbidden: ${hit.file} (${hit.pattern})`);
      }

      die(`Full ZIP contains forbidden content (${tree.forbidden.length} hit(s)).`);
    }

    log(`  tree: ${tree.treeName} (${(treeBytes(tree.treeDir) / 1_048_576).toFixed(1)} MiB)`);
    const zip = compressTree(runner, { treeDir: tree.treeDir, treeName: tree.treeName, outDir: releaseDir });
    manifest = { ...manifest, fullZip: { file: `${tree.treeName}.zip`, sha256: zip.sha256, bytes: zip.bytes } };
    log(`  zip:  ${tree.treeName}.zip (${(zip.bytes / 1_048_576).toFixed(1)} MiB) sha256 ${zip.sha256.slice(0, 16)}…`);
  }

  writeManifest(manifest);
  log(`\n✓ prepare complete — artifacts in ${stagingDir} + ${releaseDir}`);
  log(`  manifest: ${manifestPath}`);
};

const doFullZip = (): void => {
  if (!existsSync(manifestPath)) {
    die('No manifest — run "release:prepare" first.');
  }

  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as ReleaseManifest;

  if (!existsSync(siteDistDir)) {
    die(`Missing ${siteDistDir}. Run "pnpm site:build" first.`);
  }

  const tree = assembleFullReleaseTree({
    version: manifest.version,
    rootDir: repoRoot,
    stagingDir,
    siteDistDir,
    outDir: releaseDir,
    manifest,
  });

  if (tree.forbidden.length > 0) {
    for (const hit of tree.forbidden) {
      log(`  ✗ forbidden: ${hit.file} (${hit.pattern})`);
    }

    die(`Full ZIP contains forbidden content (${tree.forbidden.length} hit(s)).`);
  }

  const zip = compressTree(runner, { treeDir: tree.treeDir, treeName: tree.treeName, outDir: releaseDir });
  writeManifest({ ...manifest, fullZip: { file: `${tree.treeName}.zip`, sha256: zip.sha256, bytes: zip.bytes } });
  log(`✓ ${tree.treeName}.zip (${(zip.bytes / 1_048_576).toFixed(1)} MiB)`);
};

const doPublish = async (): Promise<void> => {
  if (!existsSync(manifestPath)) {
    die('No manifest — run "release:prepare" first.');
  }

  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as ReleaseManifest;

  if (has('--execute')) {
    const zipIssues = verifyFullReleaseZip(manifest, file => resolve(releaseDir, file));

    if (zipIssues.length > 0) {
      die(
        `Release assets are incomplete or changed: ${zipIssues.map(issue => `${issue.file} (${issue.reason})`).join(', ')}. Restore the prepared assets before publication.`,
      );
    }
  }

  let benchmark: PublicationBenchmark | undefined;

  if (requiresBenchmarkEvidence(manifest.version)) {
    const evidenceIndex = argv.indexOf('--benchmark-evidence');
    let evidencePath = evidenceIndex === -1 ? undefined : argv[evidenceIndex + 1];

    if (evidenceIndex !== -1 && (!evidencePath || evidencePath.startsWith('--'))) {
      die('--benchmark-evidence requires a benchmark.json path.');
    }

    let downloaded: ReturnType<typeof downloadApprovedBenchmarkEvidence> | undefined;

    try {
      if (has('--execute') && !evidencePath && process.env['GITHUB_ACTIONS'] === 'true') {
        downloaded = downloadApprovedBenchmarkEvidence(runner, repoRoot, manifest.version);
        evidencePath = downloaded.path;
      }

      benchmark = await qualifyPublicationBenchmark({ rootDir: repoRoot, stagingDir, manifest, path: evidencePath });
    } finally {
      downloaded?.cleanup();
    }

    if (benchmark.status !== 'qualified') {
      const message = `Final-runtime publication evidence is BLOCKED: ${benchmark.blockers.join('; ')}`;

      if (has('--execute')) {
        die(message);
      }

      log(`\n${message}\nContinuing package dry-run checks only. This projection does not qualify a real publication.`);
    } else {
      log(`\n✓ final-runtime benchmark evidence ${benchmark.evidence.documentSha256} matches the prepared production modules`);
    }
  }

  const options = {
    ...defaultPublishOptions(manifest.version),
    dryRun: !has('--execute'),
    checkExisting: !has('--no-check-existing'),
    provenance: has('--execute'),
    ...(benchmark ? { benchmark } : {}),
  };

  log(`\n→ Publish (${options.dryRun ? 'DRY-RUN' : 'EXECUTE'}) — dist-tag ${options.distTag}`);
  log(`  revision: ${manifest.shortRevision}`);
  const report = publishRelease(manifest, options, runner, file => resolve(stagingDir, file));
  const summaryPath = process.env['GITHUB_STEP_SUMMARY'];

  if (summaryPath) {
    appendFileSync(summaryPath, renderPublishSummary(report, manifest.shortRevision));
  }

  if (report.abortReason) {
    die(`publish aborted: ${report.abortReason}`);
  }

  for (const p of report.packages) {
    log(`  ${p.name}@${p.version}: publish=${p.publish}${p.detail ? ` — ${p.detail}` : ''}`);

    if (p.failure) {
      log(`    ${p.failure.kind}: ${p.failure.advice}`);
    }
  }

  if (!report.ok) {
    const done = report.packages.filter(p => p.publish === 'published' || p.publish === 'already-published').map(p => p.name);
    const remaining = report.packages.filter(p => p.publish !== 'published' && p.publish !== 'already-published').map(p => p.name);

    die(
      [
        'publish reported failure.',
        `  on the registry: ${done.join(', ') || 'nothing'}`,
        `  remaining:       ${remaining.join(', ')}`,
        report.packages.some(p => p.publish === 'conflict')
          ? '  A published version differs from the prepared tarball. Do not retry with new artifacts; publish the rest from the run that published it, or release a new patch version.'
          : '  Resume with the same artifacts (re-run the failed job); identical published versions are skipped.',
      ].join('\n'),
    );
  }

  log(`\n✓ publish ${options.dryRun ? 'dry-run' : 'run'} complete (ok).`);
};

const doSinglePackage = (mode: 'bootstrap' | 'release'): void => {
  const command = mode === 'bootstrap' ? 'bootstrap' : 'publish-independent';
  const name = argv.find(arg => !arg.startsWith('--') && arg !== command);

  if (name === undefined) {
    die(
      `${command} needs a package name. Candidates: ${bootstrapTargets()
        .map(target => target.name)
        .join(', ')}`,
    );
  }

  const dryRun = !has('--execute');

  log(`
→ ${command} (${dryRun ? 'DRY-RUN' : 'EXECUTE'}) — ${name}`);

  if (mode === 'bootstrap') {
    log('  This publishes WITHOUT provenance, on purpose: a package that does not exist yet');
    log('  cannot have a trusted publisher configured. Authenticate with a granular token.');
  }

  const report = bootstrapPublish(
    name,
    { dryRun, skipBuild: has('--skip-build'), checkExisting: !has('--no-check-existing'), mode },
    runner,
    repoRoot,
  );
  const summaryPath = process.env['GITHUB_STEP_SUMMARY'];

  if (summaryPath) {
    appendFileSync(
      summaryPath,
      `### Independent package ${name}\n\nMode: ${dryRun ? 'dry run' : 'execute'}. Result: ${report.status ?? 'failed'} at ${report.failedStep ?? 'complete'}.\n\n${report.reason ?? report.followUp ?? ''}\n\n${report.failure?.advice ?? ''}\n`,
    );
  }

  if (!report.ok) {
    die(
      `${command} failed at ${report.failedStep ?? 'unknown step'}: ${report.reason ?? 'no reason reported'}${report.failure ? `\n  ${report.failure.kind}: ${report.failure.advice}` : ''}`,
    );
  }

  log(`
✓ ${name}@${report.version ?? '?'} ${dryRun ? 'would be published' : 'published'}.`);
  log(`  Next: ${report.followUp ?? ''}`);
};

const doRegistryPlan = (): void => {
  const versionIndex = argv.indexOf('--version');
  const core = JSON.parse(readFileSync(resolve(repoRoot, 'package.json'), 'utf8')) as { name: string; version: string };
  const releaseVersion = versionIndex === -1 ? core.version : (argv[versionIndex + 1] ?? '');

  try {
    // Every lockstep package is planned at the release version: before the cut
    // that is what the cut will set, after it what the manifests carry.
    const plan = buildRegistryPlan({
      releaseVersion,
      distTag: defaultPublishOptions(releaseVersion).distTag,
      core: { name: core.name, version: releaseVersion },
      lockstep: LOCKSTEP_PACKAGES.filter(pkg => pkg.dir !== '.').map(pkg => ({ name: pkg.name, version: releaseVersion })),
      shims: LEGACY_SHIMS.map(shim => shimReleaseStatus(repoRoot, shim, releaseVersion)),
    });
    const written = writeRegistryPlan(plan, releaseDir);

    log(`
${renderRegistryPlan(plan)}`);
    log(`  written: ${written.json}`);
    log(`           ${written.text}`);
  } catch (error) {
    if (error instanceof RegistryPlanError) {
      die(`registry plan refused: ${error.message}`);
    }

    throw error;
  }
};

const command = argv[0];

switch (command) {
  case 'prepare':
    doPrepare();
    break;
  case 'full-zip':
    doFullZip();
    break;
  case 'publish':
    await doPublish();
    break;
  case 'bootstrap':
    doSinglePackage('bootstrap');
    break;
  case 'publish-independent':
    doSinglePackage('release');
    break;
  case 'registry-plan':
    doRegistryPlan();
    break;
  default:
    die(`Unknown command "${command ?? ''}". Use: prepare | full-zip | publish | bootstrap | publish-independent | registry-plan.`);
}
