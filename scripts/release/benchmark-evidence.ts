import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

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
      ? existsSync(runs)
        ? readdirSync(runs, { withFileTypes: true })
            .filter(entry => entry.isDirectory())
            .map(entry => join(runs, entry.name, 'benchmark.json'))
            .filter(existsSync)
            .sort()
            .reverse()
        : []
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

      if (runtimeRevision !== options.revision) {
        if (!requested) {
          continue;
        }

        blockers.push(`The measured executable revision ${measured ?? 'unknown'} does not match ${options.revision}.`);
      }

      if (session.engineVersion !== options.version) {
        blockers.push(`The measured engine version ${session.engineVersion} does not match ${options.version}.`);
      }

      const tree = execFileSync('git', ['rev-parse', `${options.revision}^{tree}`], {
        cwd: options.rootDir,
        encoding: 'utf8',
        stdio: 'pipe',
      }).trim();

      if (session.execution.runtime.tree !== tree) {
        blockers.push('The measured executable Git tree does not match the selected release revision.');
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
