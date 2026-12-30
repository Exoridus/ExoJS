import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { fingerprintProductionExecutable } from '../../packages/exojs-bench/src/shared/execution';
import { affectsProduction, createBuildArtifact, verifyBuildArtifact } from '../../scripts/ci/build-artifact';
import { planCi } from '../../scripts/ci/lanes';
import { findProduction, type ReleaseTrustRun, restoreProduction } from '../../scripts/ci/trust';
import { composeSite } from '../../scripts/pages/compose-site';
import { createSiteBuildManifest, SITE_BUILD_FILE } from '../../scripts/pages/site-manifest';
import { routeHashes } from '../../scripts/pages/verify-routes';
import { historicalZipDigest, historyPins, websiteReleases } from '../../scripts/pages/versioned/compose-deployment';
import { checkMeasuredRuntime, qualifyPublicationBenchmark } from '../../scripts/release/benchmark-evidence';
import { createExecRunner, createRecordingRunner, fail, ok } from '../../scripts/release/command-runner';
import { assembleFullReleaseTree, compressTree, CORE_BUNDLE_FILES } from '../../scripts/release/full-zip';
import { LOCKSTEP_PACKAGES } from '../../scripts/release/lockstep-packages';
import {
  integrityOf,
  type ReleaseManifest,
  sha256File,
  verifyFullReleaseZip,
  verifyManifestArtifacts,
} from '../../scripts/release/manifest';
import { defaultPublishOptions, publishRelease } from '../../scripts/release/publish';
import { zipSync } from '../../site/node_modules/fflate';

const repository = 'Exoridus/ExoJS';
const version = '0.24.0';
const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
let root: string;
const path = (name: string) => join(root, name);
const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();

const write = (name: string, value: string | Buffer) => {
  mkdirSync(dirname(path(name)), { recursive: true });
  writeFileSync(path(name), value);
};

const commit = () => {
  git('add', '.');
  git('commit', '-qm', 'candidate');

  return git('rev-parse', 'HEAD');
};

const channel = (name: 'next' | 'stable', sha: string) => {
  const dir = `.release/${name}`;

  for (const route of ['', 'guide/', 'api/', 'playground/', 'benchmarks/']) {
    write(`${dir}/${route}index.html`, name + route);
  }

  const manifest = createSiteBuildManifest(path(dir), {
    channel: name,
    basePath: name === 'next' ? '/ExoJS/next/' : '/ExoJS/',
    packageVersion: version,
    assetProfile: 'standard',
    sourceSha: sha,
    createdAt: '2026-01-01T00:00:00Z',
    localTest: false,
  });
  write(`${dir}/${SITE_BUILD_FILE}`, JSON.stringify(manifest));

  return {
    dir: path(dir),
    source: {
      kind: name === 'next' ? ('ci' as const) : ('release' as const),
      workflowId: 1,
      runId: 2,
      runAttempt: 1,
      artifactId: 3,
      artifactName: name,
      digest: `sha256:${'1'.repeat(64)}`,
    },
  };
};

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'exo-train-'));
  git('init', '-q');
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@invalid');
  write('.gitignore', 'dist/\n.release*\ntest-results/\n');
  write('package.json', JSON.stringify({ version, packageManager: 'pnpm@11.25.0' }));
  write('pnpm-lock.yaml', 'lockfileVersion: 9.0\n');

  for (const name of ['README.md', 'CHANGELOG.md', 'LICENSE', 'examples/examples.json', 'packages/exojs-bench/results/release.json']) {
    write(name, '{}');
  }

  write('src/engine.ts', 'export const engine=1');
  commit();
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

const build = () => {
  for (const pkg of LOCKSTEP_PACKAGES) {
    write(`${pkg.dir}/dist/esm/index.js`, 'export const value = 1;');
  }

  for (const bundle of CORE_BUNDLE_FILES) {
    write(`dist/${bundle}`, '// core');
  }

  write('dist/basis/NOTICE', 'fixture');
  const recorded = { ...createBuildArtifact(root), platform: 'linux', arch: 'x64' };
  const dist = Buffer.from(
    zipSync({
      ...Object.fromEntries(recorded.files.map(file => [file.path, readFileSync(path(file.path))])),
      'dist/build-artifact.json': Buffer.from(JSON.stringify(recorded)),
    }),
  );
  const reports = Buffer.from(
    zipSync(
      Object.fromEntries(
        ['production-stripping', 'build'].map(name => [`${name}.junit.xml`, Buffer.from('<testsuite tests="1" failures="0"/>')]),
      ),
    ),
  );
  const run: ReleaseTrustRun = {
    id: 1,
    run_attempt: 1,
    path: '.github/workflows/ci.yml',
    head_sha: recorded.revision,
    head_branch: 'next',
    event: 'push',
    status: 'completed',
    conclusion: 'success',
    repository: { full_name: repository },
    head_repository: { full_name: repository },
  };

  const api = <T>(endpoint: string): T => {
    if (endpoint.startsWith('workflows/')) {
      return { workflow_runs: [run] } as T;
    }

    if (endpoint.includes('/attempts/')) {
      return { jobs: [{ run_id: run.id, head_sha: run.head_sha, name: 'verdict', status: 'completed', conclusion: 'success' }] } as T;
    }

    return {
      artifacts: [
        { id: 2, name: 'dist', expired: false, digest: `sha256:${hash(dist)}` },
        { id: 3, name: 'junit-build', expired: false, digest: `sha256:${hash(reports)}` },
      ],
    } as T;
  };

  const fingerprint = fingerprintProductionExecutable(root);

  for (const output of recorded.roots) {
    rmSync(path(output), { recursive: true });
  }

  return { run, api, recorded, fingerprint, download: (id: number) => (id === 2 ? dist : reports) };
};

describe('offline release train, no registry, GitHub or hardware access', () => {
  it('scopes a Next results push only when all unchanged tests and coverage passed', () => {
    vi.stubEnv('GITHUB_REF_NAME', 'next');
    const { api, run } = build();
    const result = 'packages/exojs-bench/results/release.json';
    write(result, 'changed');
    commit();
    expect(findProduction(root, repository, api, 'promotion')).toBeUndefined();

    const proof = <T>(endpoint: string): T => {
      if (!endpoint.includes('/attempts/')) {
        return api<T>(endpoint);
      }

      const jobs = [
        'verdict',
        'test (unit)',
        'test (unit-packages)',
        'test (unit-perf)',
        'coverage',
        'skip-budget',
        'gates (typecheck)',
        'gates (sync)',
        'gates (lint)',
      ].map(name => ({ run_id: run.id, head_sha: run.head_sha, status: 'completed', conclusion: 'success', name }));

      return { jobs } as T;
    };

    expect(findProduction(root, repository, proof, 'promotion')).toBeDefined();
    const options = { eventName: 'push', refName: 'next', changedFiles: [result], reuseNextQualification: true };
    const plan = planCi(options);
    expect(plan).toMatchObject({ site: true, build: true, produceGallery: true, smoke: true, skipBudget: true, unitCoverage: false });
    expect(plan.gates.map(lane => lane.run)).toEqual(['pnpm verify:bench-results']);
    expect(plan.test.map(lane => lane.id)).toEqual(['release-data']);
    expect(plan.test[0]?.run).toContain('release-data.junit.xml');
    expect(plan.smokeMatrix).toEqual(planCi({ ...options, reuseNextQualification: false }).smokeMatrix);
    expect(planCi({ ...options, changedFiles: [result, 'src/index.ts'] }).unitCoverage).toBe(true);
    expect(planCi({ ...options, fullQualification: true }).unitCoverage).toBe(true);
  });

  it.each([
    'docs/guide.md',
    'site/src/pages/home.astro',
    'test/rendering/new.ts',
    '.github/workflows/deploy-pages.yml',
    'packages/exojs-bench/results/release.json',
  ])('restores unchanged production for %s and scopes test reuse', change => {
    const { api, recorded, download, fingerprint } = build();
    write(change, 'changed');
    const revision = commit();
    const candidate = findProduction(root, repository, api, 'build')!;
    vi.stubEnv('GITHUB_REF_NAME', 'main');
    expect(findProduction(root, repository, api, 'promotion') !== undefined).toBe(change.endsWith('release.json'));
    expect(restoreProduction(root, candidate, download, true)).toBe(change.startsWith('docs/') || change.endsWith('release.json'));
    const previous = verifyBuildArtifact(root, recorded.revision, 'ci');
    expect(fingerprintProductionExecutable(root)).toBe(fingerprint);
    const current = createBuildArtifact(root, previous);
    expect(current).toMatchObject({ revision, builtFrom: recorded.revision, files: recorded.files });
    expect(verifyBuildArtifact(root)).toEqual(current);
    expect(() => findProduction(root, repository, api, 'release')).toThrow('No CI');
  });

  it('matches the measured producer even when a later full dispatch built the release checkout again', () => {
    const { api, run } = build();
    write('packages/exojs-bench/results/release.json', JSON.stringify({ execution: { runtime: { revision: run.head_sha.slice(0, 9) } } }));
    const head = commit();
    const current = { ...run, id: 10, head_sha: head, head_branch: 'main', event: 'workflow_dispatch' };

    const query = <T>(endpoint: string): T => {
      if (endpoint.includes(`head_sha=${head}`)) {
        return { workflow_runs: [current] } as T;
      }

      if (endpoint.includes(`head_sha=${run.head_sha}`)) {
        return { workflow_runs: [{ ...run, id: 11, event: 'workflow_dispatch' }, run] } as T;
      }

      if (endpoint.startsWith('runs/11/attempts')) {
        return { jobs: [{ run_id: 11, head_sha: run.head_sha, name: 'verdict', status: 'completed', conclusion: 'success' }] } as T;
      }

      if (endpoint.startsWith('runs/11/artifacts')) {
        return { artifacts: [{ name: 'dist', id: 44, expired: false, digest: `sha256:${'e'.repeat(64)}` }] } as T;
      }

      if (endpoint.startsWith('runs/10/attempts')) {
        return { jobs: [{ run_id: 10, head_sha: head, name: 'verdict', status: 'completed', conclusion: 'success' }] } as T;
      }

      if (endpoint.startsWith('runs/10/artifacts')) {
        return {
          artifacts: ['full-qualification', 'dist'].map((name, i) => ({
            name,
            id: 30 + i,
            expired: false,
            digest: `sha256:${'1'.repeat(64)}`,
          })),
        } as T;
      }

      return api<T>(endpoint);
    };

    expect(findProduction(root, repository, query, 'release')?.dist.id).toBe(2);
    current.conclusion = 'failure';
    expect(() => findProduction(root, repository, query, 'release')).toThrow('successful repository CI');
  });

  it('requires a new build and measurement on changed runtime inputs', () => {
    const { api, recorded, fingerprint } = build();
    write('src/engine.ts', 'export const engine=2');
    const revision = commit();
    expect(findProduction(root, repository, api, 'build')).toBeUndefined();
    write('dist/esm/index.js', 'export const value=2');
    const result = JSON.parse(readFileSync(join(import.meta.dirname, '../../packages/exojs-bench/results/release.json'), 'utf8'));
    result.engineVersion = version;
    result.execution.source.commit = recorded.revision;
    result.execution.runtime.fingerprintSha256 = fingerprint;
    expect(() => checkMeasuredRuntime(root, version, revision, result)).toThrow('Fresh physical measurement');

    for (const file of [
      'package.json',
      'packages/a/src/licence.md',
      'examples/assets/ship.png',
      'unknown',
      'scripts/build.ts',
      'pnpm-lock.yaml',
      '.github/workflows/ci.yml',
      '.github/actions/setup/action.yml',
    ]) {
      expect(affectsProduction(file)).toBe(true);
    }
  });

  it('rejects tampered bytes, a failed exact verdict and unauthorized release sources', () => {
    const { api, run } = build();
    const candidate = findProduction(root, repository, api, 'build')!;
    expect(() => restoreProduction(root, candidate, () => Buffer.from('bad'))).toThrow('digest mismatch');
    expect(existsSync(path('dist'))).toBe(false);
    expect(() => findProduction(root, repository, api, 'release')).toThrow('No CI');
    Object.assign(run, { head_branch: 'main', conclusion: 'failure' });
    expect(() => findProduction(root, repository, api, 'release')).toThrow('successful repository CI');
  });

  it('retains the first website release by tag, manifest and ZIP hash and rejects substitutions', () => {
    git('tag', 'v0.22.0');
    const source = git('rev-parse', 'HEAD');
    const metadata = Buffer.from(
      JSON.stringify({
        version: '0.23.0',
        tag: 'v0.23.0',
        revision: source,
        fullZip: { file: 'exojs-v0.23.0-full.zip', sha256: 'd'.repeat(64) },
      }),
    );
    git('tag', '-a', 'v0.23.0', '-m', `ExoJS v0.23.0, release-manifest sha256 ${hash(metadata)}`);
    write('README.md', 'new version');
    const stable = commit();
    git('tag', '-a', 'v0.24.0', '-m', `ExoJS v0.24.0, release-manifest sha256 ${'e'.repeat(64)}`);
    git('tag', 'v0.25.0'); // Abandoned publication. It must not be fetched.
    const published = ['v0.22.0', 'v0.23.0', 'v0.24.0'];
    expect(() => historyPins(root, 'v0.24.0', stable, [...published, 'v0.23.1'])).toThrow('Incomplete release history');
    const pins = historyPins(root, 'v0.24.0', stable, published);
    expect([...websiteReleases('v0.24.0', stable, pins)]).toEqual([
      ['v0.23.0', source],
      ['v0.24.0', stable],
    ]);
    expect(historicalZipDigest(metadata, pins[0]!)).toBe(`sha256:${'d'.repeat(64)}`);
    expect(() => historicalZipDigest(Buffer.from('{}'), pins[0]!)).toThrow('digest mismatch');
  });

  it('assembles the ordinary release once, blocks missing evidence, and resumes identical bytes after an interrupted registry write', async () => {
    const { api, run, download, recorded } = build();
    Object.assign(run, { head_branch: 'main' });
    const candidate = findProduction(root, repository, api, 'release')!;
    restoreProduction(root, candidate, download);
    const stable = channel('stable', recorded.revision);
    const next = channel('next', recorded.revision);
    const outDir = path('.release/pages');
    const result = composeSite({ stable, next, outDir });
    expect(result.problems).toEqual([]);
    expect(Object.keys(routeHashes(outDir))).toHaveLength(11);
    const stagingDir = path('.release');
    const resolveFile = (file: string) => join(stagingDir, file);
    write('.release/package/dist/esm/index.js', readFileSync(path('dist/esm/index.js')));
    const packages = LOCKSTEP_PACKAGES.map(({ name }, i) => {
      const file = `fixture-${i}.tgz`;
      execFileSync('tar', ['-czf', resolveFile(file), '-C', stagingDir, 'package']);

      return { name, file, version, ...sha256File(resolveFile(file)) };
    });
    const manifest: ReleaseManifest = {
      version,
      revision: recorded.revision,
      shortRevision: recorded.revision.slice(0, 7),
      tag: `v${version}`,
      generatedAt: '2026-01-01T00:00:00Z',
      publishOrder: packages.map(pkg => pkg.name),
      packages,
    };
    const tree = assembleFullReleaseTree({ version, rootDir: root, stagingDir, outDir: stagingDir, siteDistDir: stable.dir, manifest });
    expect(tree.forbidden).toEqual([]);
    const zip = compressTree(createExecRunner(), { ...tree, outDir: stagingDir });
    manifest.fullZip = { file: `${tree.treeName}.zip`, sha256: zip.sha256, bytes: zip.bytes };
    expect(verifyFullReleaseZip(manifest, resolveFile)).toEqual([]);
    expect(verifyManifestArtifacts(manifest, resolveFile)).toEqual([]);
    const raw = resolveFile('benchmark.json');
    write('.release/benchmark.json', '{}');
    const input = { rootDir: root, stagingDir, manifest, path: raw };
    const blocked = await qualifyPublicationBenchmark(input);
    expect(blocked.status).toBe('blocked');
    const held = new Set<string>();
    const runner = createRecordingRunner(({ args }) => {
      if (args[0] === 'view') {
        const pkg = packages.find(item => args[1] === `${item.name}@${version}`)!;

        if (!held.has(pkg.name)) {
          return fail('E404');
        }

        return ok(args[2] === 'dist.integrity' ? integrityOf(resolveFile(pkg.file)) : version);
      }

      const pkg = packages.find(item => args[1] === resolveFile(item.file))!;

      if (held.size === 1 && interrupted) {
        return fail('ETIMEDOUT');
      }

      held.add(pkg.name);

      return ok();
    });
    let interrupted = true;
    const options = { ...defaultPublishOptions(version), dryRun: false, checkExisting: true };
    expect(publishRelease(manifest, { ...options, benchmark: blocked }, runner, resolveFile).ok).toBe(false);
    expect(runner.invocations).toHaveLength(0);
    // Only the validator boundary is simulated. The production fingerprint, tar extraction,
    // inventory, source and retry checks use real files in this temporary Git repository.
    const benchmark = await qualifyPublicationBenchmark(
      input,
      {
        readBenchmarkSession: () => ({
          engineVersion: version,
          execution: {
            source: { commit: recorded.revision },
            runtime: {
              revision: recorded.revision,
              tree: recorded.tree,
              fingerprintSha256: fingerprintProductionExecutable(root),
            },
          },
        }),
        validateUnifiedEvidence: () => ({ status: 'qualified', blockers: [], missingCellIds: [] }),
      },
      fingerprintProductionExecutable,
      () => '{}',
    );
    expect(benchmark.blockers).toEqual([]);
    expect(publishRelease(manifest, { ...options, benchmark }, runner, resolveFile).ok).toBe(false);
    expect(held.size).toBe(1);
    interrupted = false;
    const resumed = publishRelease(manifest, { ...options, benchmark }, runner, resolveFile);
    expect(resumed.ok).toBe(true);
    expect(resumed.packages[0]?.publish).toBe('already-published');
    expect(held.size).toBe(packages.length);
    write(`.release/${manifest.fullZip.file}`, 'substitution');
    expect(verifyFullReleaseZip(manifest, resolveFile)).not.toEqual([]);
  });
});
