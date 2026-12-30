import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { fingerprintProductionExecutable } from '../../packages/exojs-bench/src/shared/execution.ts';
import { readBenchmarkSession } from '../../packages/exojs-bench/src/unified/evidence.ts';
import { canonicalJson } from '../../packages/exojs-bench/src/unified/plan.ts';
import {
  readReleaseBenchmark,
  RELEASE_BENCHMARK_RESULT,
  renderReleaseBenchmark,
} from '../../packages/exojs-bench/src/unified/release-result.ts';
import { extractReleaseArchive, MAX_RELEASE_ARCHIVE_BYTES } from './archive.ts';
import type { CommandRunner } from './command-runner.ts';
import { type ReleaseManifest, serializeManifest, verifyManifestArtifacts } from './manifest.ts';

/** v0.21 retains its published policy; new publications require final-runtime evidence. */
export const requiresBenchmarkEvidence = (version: string): boolean => {
  const [major, minor] = version.split('.').map(Number);

  return Number.isInteger(major) && Number.isInteger(minor) && (major! > 0 || minor! >= 22);
};

/** Release's view of the canonical benchmark validator; no acquisition is imported. */
export interface BenchmarkEvidence {
  readonly path?: string;
  readonly requested: boolean;
  readonly status: 'qualified' | 'blocked' | 'missing';
  readonly blockers: readonly string[];
  readonly missingCellIds: readonly string[];
  readonly documentSha256?: string;
  readonly runtimeRevision?: string;
  readonly harnessRevision?: string;
  readonly executableFingerprint?: string;
}

interface BenchmarkReceipt {
  engineVersion: string;
  execution: {
    source: { commit: string };
    runtime: { revision?: string; tree?: string; fingerprintSha256: string };
  };
}

interface EvidenceReader {
  readBenchmarkSession(path: string): BenchmarkReceipt;
  validateUnifiedEvidence(session: BenchmarkReceipt): { status: 'qualified' | 'blocked'; blockers: string[]; missingCellIds: string[] };
}

export interface BenchmarkEvidenceOptions {
  readonly rootDir: string;
  readonly revision: string;
  readonly version: string;
  readonly path?: string;
}

/** Discover local canonical sessions or validate a named bundle, without starting measurement. */
export const readBenchmarkEvidence = async (options: BenchmarkEvidenceOptions, validator?: EvidenceReader): Promise<BenchmarkEvidence> => {
  const requested = options.path !== undefined;
  const runs = resolve(options.rootDir, 'packages/exojs-bench/.runs');
  const paths =
    options.path === undefined
      ? [
          resolve(options.rootDir, '.release/benchmark/benchmark.json'),
          ...(existsSync(runs)
            ? readdirSync(runs, { withFileTypes: true })
                .filter(entry => entry.isDirectory())
                .map(entry => join(runs, entry.name, 'benchmark.json'))
                .sort()
                .reverse()
            : []),
        ].filter(existsSync)
      : [resolve(options.rootDir, options.path)];
  const missing: BenchmarkEvidence = {
    requested,
    status: 'missing',
    blockers: ['No compatible unified benchmark evidence was found.'],
    missingCellIds: [],
  };

  if (paths.length === 0) {
    return missing;
  }

  let blocked: BenchmarkEvidence | undefined;

  for (const path of paths) {
    try {
      const contents = readFileSync(path);
      const header = JSON.parse(contents.toString('utf8')) as Partial<BenchmarkReceipt>;

      // Discovery metadata only narrows candidates. The canonical reader below
      // still verifies every result/load hash and the complete session schema.
      if (!requested && (header.engineVersion !== options.version || !header.execution?.runtime?.revision)) {
        continue;
      }

      const modulePath = resolve(options.rootDir, 'packages/exojs-bench/src/unified/evidence.ts');

      if (validator === undefined && !existsSync(modulePath)) {
        throw new Error(
          'The unified benchmark validator is unavailable in this checkout; integrate the canonical benchmark implementation first.',
        );
      }

      const reader = validator ?? ((await import(pathToFileURL(modulePath).href)) as EvidenceReader);
      const session = reader.readBenchmarkSession(path);
      const qualification = reader.validateUnifiedEvidence(session);
      const blockers = [...qualification.blockers];
      const measured = session.execution.runtime.revision;
      const runtimeRevision =
        measured && /^[0-9a-f]{7,40}$/.test(measured)
          ? execFileSync('git', ['rev-parse', '--verify', `${measured}^{commit}`], {
              cwd: options.rootDir,
              encoding: 'utf8',
              stdio: 'pipe',
            }).trim()
          : undefined;

      if (runtimeRevision === undefined) {
        blockers.push('The measured executable revision is missing or malformed.');
      }

      if (session.engineVersion !== options.version) {
        blockers.push(`The measured engine version ${session.engineVersion} does not match ${options.version}.`);
      }

      const tree = execFileSync('git', ['rev-parse', `${runtimeRevision ?? options.revision}^{tree}`], {
        cwd: options.rootDir,
        encoding: 'utf8',
        stdio: 'pipe',
      }).trim();

      if (session.execution.runtime.tree !== tree) {
        blockers.push('The measured executable Git tree does not match its recorded revision.');
      }

      if (qualification.status !== 'qualified' && blockers.length === 0) {
        blockers.push('The canonical evidence validator did not qualify this session.');
      }

      if (!contents.equals(readFileSync(path))) {
        blockers.push('The benchmark document changed while its evidence was being validated.');
      }

      const result: BenchmarkEvidence = {
        path,
        requested,
        status: blockers.length === 0 ? 'qualified' : 'blocked',
        blockers,
        missingCellIds: qualification.missingCellIds,
        documentSha256: createHash('sha256').update(contents).digest('hex'),
        ...(runtimeRevision ? { runtimeRevision } : {}),
        harnessRevision: session.execution.source.commit,
        executableFingerprint: session.execution.runtime.fingerprintSha256,
      };

      if (result.status === 'qualified') {
        return result;
      }

      blocked ??= result;
    } catch (error) {
      blocked ??= {
        path,
        requested,
        status: 'blocked',
        blockers: [error instanceof Error ? error.message : String(error)],
        missingCellIds: [],
      };
    }
  }

  return blocked ?? missing;
};

export const benchmarkAssetNames = (version: string): { archive: string; checksum: string } => {
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version)) {
    throw new Error('Invalid release version for benchmark assets.');
  }

  return { archive: `benchmark-evidence-v${version}.tar.gz`, checksum: `benchmark-evidence-v${version}.sha256` };
};

/** The train only reads this reserved draft; publication targets the separate version tag. */
export const benchmarkEvidenceDraftTag = (version: string): string => {
  benchmarkAssetNames(version);

  return `benchmark-evidence-v${version}`;
};

/**
 * Named assets on the repository's separate unpublished evidence draft are an explicit maintainer
 * review handoff. This reads them; it never creates, edits or publishes a release.
 */
export const downloadApprovedBenchmarkEvidence = (
  runner: CommandRunner,
  rootDir: string,
  version: string,
): { path: string; cleanup: () => void } => {
  const names = benchmarkAssetNames(version);
  const draft = benchmarkEvidenceDraftTag(version);
  const directory = mkdtempSync(join(tmpdir(), 'exo-release-benchmark-'));
  const cleanup = (): void => rmSync(directory, { recursive: true, force: true });

  let identity: string | undefined;

  const requirePrivateDraft = (): void => {
    const state = runner.run({
      command: 'gh',
      args: ['release', 'view', draft, '--json', 'databaseId,isDraft', '--jq', '[.databaseId, .isDraft] | join("|")'],
      cwd: rootDir,
    });

    const current = state.stdout.trim();

    if (state.code !== 0 || !/^\d+\|true$/.test(current) || (identity !== undefined && current !== identity)) {
      throw new Error('Approved benchmark evidence must remain in the same separate unpublished draft. No publication was attempted.');
    }

    identity = current;
  };

  try {
    requirePrivateDraft();
    const result = runner.run({
      command: 'gh',
      args: ['release', 'download', draft, '--pattern', names.archive, '--pattern', names.checksum, '--dir', directory],
      cwd: rootDir,
    });

    if (result.code !== 0 || !existsSync(join(directory, names.archive)) || !existsSync(join(directory, names.checksum))) {
      throw new Error(
        `Approved final-runtime benchmark assets are unavailable for v${version}. Restore the reviewed draft evidence with the measurement helper and re-run this failed publish job. Prepared npm tarballs are reused; no measurements are started. ${result.stderr.trim()}`,
      );
    }

    requirePrivateDraft();

    if (
      statSync(join(directory, names.archive)).size > MAX_RELEASE_ARCHIVE_BYTES ||
      statSync(join(directory, names.checksum)).size > 1024
    ) {
      throw new Error('The benchmark archive or checksum sidecar exceeds its permitted size.');
    }

    const checksum = readFileSync(join(directory, names.checksum), 'utf8').trim();
    const match = /^([a-f0-9]{64}) {2}([^\r\n]+)$/.exec(checksum);

    if (
      match?.[2] !== names.archive ||
      match[1] !==
        createHash('sha256')
          .update(readFileSync(join(directory, names.archive)))
          .digest('hex')
    ) {
      throw new Error('The approved benchmark archive and SHA-256 sidecar do not match. No publication was attempted.');
    }

    const extracted = join(directory, 'evidence');
    extractReleaseArchive(join(directory, names.archive), extracted);
    const path = join(extracted, 'benchmark.json');

    if (!existsSync(path)) {
      throw new Error('The approved benchmark archive must contain benchmark.json at its root.');
    }

    return { path, cleanup };
  } catch (error) {
    cleanup();

    throw error;
  }
};

const assertHarness = (rootDir: string, harnessRevision: string, revision: string): void => {
  if (!/^[a-f0-9]{40}$/.test(harnessRevision)) {
    throw new Error('Invalid harness revision.');
  }

  const inputChanges = execFileSync(
    'git',
    [
      'diff',
      '--name-only',
      '--no-renames',
      harnessRevision,
      revision,
      '--',
      'packages/exojs-bench/src',
      'packages/exojs-bench/package.json',
      'packages/exojs-bench/tsconfig.json',
      'scripts/source-hash.ts',
      'pnpm-lock.yaml',
      'pnpm-workspace.yaml',
      '.nvmrc',
    ],
    { cwd: rootDir, encoding: 'utf8' },
  ).trim();

  if (inputChanges) {
    throw new Error(`Benchmark harness or dependencies changed after measurement: ${inputChanges.split('\n').join(', ')}.`);
  }
};

/** Early rejection only. Raw physical evidence is still mandatory inside the protected job. */
export const checkMeasuredRuntime = (rootDir: string, version: string, revision: string, value: unknown): void => {
  const measured = readReleaseBenchmark(value);
  const fingerprint = fingerprintProductionExecutable(rootDir);

  if (measured.engineVersion !== version || measured.execution.runtime.fingerprintSha256 !== fingerprint) {
    throw new Error('Fresh physical measurement required for this version and production executable.');
  }

  assertHarness(rootDir, measured.execution.source.commit, revision);
};

/** Ephemeral authorization bound to the exact prepared manifest, never a stored qualification label. */
export interface PublicationBenchmark {
  readonly status: 'qualified' | 'blocked';
  readonly manifestSha256: string;
  readonly releaseRevision: string;
  readonly evidence: BenchmarkEvidence;
  readonly blockers: readonly string[];
}

export const manifestFingerprint = (manifest: ReleaseManifest): string =>
  createHash('sha256').update(serializeManifest(manifest)).digest('hex');

export const qualifyPublicationBenchmark = async (
  options: { rootDir: string; stagingDir: string; manifest: ReleaseManifest; path: string },
  validator?: EvidenceReader,
  fingerprintExecutable?: (root: string) => string,
  renderResult = (path: string, digest: string): string => renderReleaseBenchmark(readBenchmarkSession(path), digest),
): Promise<PublicationBenchmark> => {
  const { rootDir, manifest, stagingDir, path } = options;
  const evidence = await readBenchmarkEvidence({ rootDir, revision: manifest.revision, version: manifest.version, path }, validator);
  const blockers = [...evidence.blockers];
  const drift = verifyManifestArtifacts(manifest, file => join(stagingDir, file));

  if (drift.length > 0) {
    blockers.push('Prepared npm artifacts are missing, malformed or differ from the release manifest.');
  }

  if (evidence.status === 'qualified' && evidence.harnessRevision && evidence.documentSha256) {
    try {
      assertHarness(rootDir, evidence.harnessRevision, manifest.revision);

      const canonical: unknown = JSON.parse(renderResult(path, evidence.documentSha256));
      const checkedIn: unknown = JSON.parse(readFileSync(join(rootDir, RELEASE_BENCHMARK_RESULT), 'utf8'));

      if (canonicalJson(checkedIn) !== canonicalJson(canonical)) {
        blockers.push('The committed benchmark results differ from the approved raw evidence.');
      }
    } catch (error) {
      blockers.push(`Cannot verify the versioned benchmark results: ${String(error)}`);
    }
  }

  if (evidence.status === 'qualified' && drift.length === 0) {
    const temporary = mkdtempSync(join(tmpdir(), 'exo-release-executable-'));

    try {
      const extracted = join(temporary, 'tarball');
      const core = manifest.packages.find(pkg => pkg.name === '@codexo/exojs')!;
      extractReleaseArchive(join(stagingDir, core.file), extracted);
      const fingerprint =
        fingerprintExecutable ??
        (
          (await import(pathToFileURL(resolve(rootDir, 'packages/exojs-bench/src/shared/execution.ts')).href)) as {
            fingerprintProductionExecutable(root: string): string;
          }
        ).fingerprintProductionExecutable;
      const actual = fingerprint(join(extracted, 'package'));

      if (actual !== evidence.executableFingerprint) {
        blockers.push('The production modules in the prepared Core tarball do not match the measured executable fingerprint.');
      }
    } catch (error) {
      blockers.push(`Could not verify the prepared production executable: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      rmSync(temporary, { recursive: true, force: true });
    }
  }

  if (evidence.status !== 'qualified' && blockers.length === 0) {
    blockers.push('The final-runtime benchmark evidence did not qualify.');
  }

  return {
    status: blockers.length === 0 ? 'qualified' : 'blocked',
    manifestSha256: manifestFingerprint(manifest),
    releaseRevision: manifest.revision,
    evidence,
    blockers,
  };
};
