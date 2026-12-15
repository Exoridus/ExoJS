import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { coreSourceRoots, hashSourceTree, readSourceStamp as readDistSourceStamp } from '../../../../scripts/source-hash.ts';

/** Git and dependency identity of the checkout that supplied a benchmark. */
export interface SourceStamp {
  readonly commit: string;
  readonly tree: string;
  readonly dirty: boolean;
  readonly trackedDiffSha256: string;
  readonly workspaceLockSha256: string;
}

export interface RuntimeStamp {
  readonly kind: 'vite-source' | 'production-esm';
  readonly fingerprintSha256: string;
  readonly workloadSha256: string;
  /** Measured executable's own revision, distinct from the harness checkout. */
  readonly revision?: string;
  readonly tree?: string;
}

/** Runtime identity shared by the two report domains and by release profiles. */
export interface ExecutionStamp {
  readonly source: SourceStamp;
  readonly runtime: RuntimeStamp;
}

export const sha256 = (data: string | Uint8Array): string => createHash('sha256').update(data).digest('hex');
export const REPO_ROOT = resolve(import.meta.dirname, '../../../..');
export const git = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, encoding: 'utf8', timeout: 30_000 }).trim();
export const usesReleaseBuild = (): boolean => process.env['EXOJS_BENCH_RELEASE_BUILD'] === '1';

/** Capture the checkout without recording a hostname or a machine-local path. */
export const readSourceStamp = (cwd = process.cwd()): SourceStamp => {
  const root = git(cwd, 'rev-parse', '--show-toplevel');

  return {
    commit: git(root, 'rev-parse', 'HEAD'),
    tree: git(root, 'rev-parse', 'HEAD^{tree}'),
    dirty: git(root, 'status', '--porcelain').length > 0,
    trackedDiffSha256: sha256(
      execFileSync('git', ['diff', '--binary', 'HEAD'], { cwd: root, timeout: 30_000, maxBuffer: 32 * 1024 * 1024 }),
    ),
    workspaceLockSha256: sha256(readFileSync(resolve(root, 'pnpm-lock.yaml'))),
  };
};

const filesUnder = (root: string, directory: string): string[] =>
  readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const path = resolve(directory, entry.name);

    if (entry.isDirectory()) {
      return filesUnder(root, path);
    }

    return entry.isFile() ? [relative(root, path).replaceAll('\\', '/')] : [];
  });

const hashFiles = (root: string, domain: string, files: string[]): string => {
  const hash = createHash('sha256').update(`exojs-benchmark/v1\0${domain}\0`);

  for (const file of files.sort()) {
    hash.update(file);
    hash.update('\0');
    hash.update(readFileSync(resolve(root, file)));
    hash.update('\0');
  }

  return hash.digest('hex');
};

/** Hashes the shipped modules, including packaged candidates without a Git checkout. */
export const fingerprintProductionExecutable = (root: string): string =>
  hashFiles(
    root,
    'production-esm',
    filesUnder(root, resolve(root, 'dist/esm')).filter(file => !/\.(?:map|d\.[cm]?ts)$/.test(file)),
  );

const fingerprintBenchmarkRuntime = (root: string, kind: RuntimeStamp['kind']): RuntimeStamp => {
  const files = kind === 'vite-source' ? coreSourceRoots(root).flatMap(directory => filesUnder(root, directory)) : [];

  const buildInfo = resolve(root, 'dist/esm/core/BuildInfo.js');
  const revision =
    kind === 'production-esm' && existsSync(buildInfo)
      ? /revision:\s*["']([a-f\d]{7,64}(?:-dirty)?)["']/.exec(readFileSync(buildInfo, 'utf8'))?.[1]
      : undefined;
  let tree: string | undefined;

  if (revision !== undefined) {
    try {
      tree = git(root, 'show', '-s', '--format=%T', revision.replace(/-dirty$/, ''));
    } catch {
      // Imported executable revisions unavailable in this checkout stay explicit.
    }
  }

  return {
    kind,
    fingerprintSha256: kind === 'production-esm' ? fingerprintProductionExecutable(root) : hashFiles(root, kind, files),
    workloadSha256: hashFiles(root, 'workload', filesUnder(root, resolve(root, 'packages/exojs-bench/src'))),
    ...(revision !== undefined && { revision }),
    ...(tree !== undefined && { tree }),
  };
};

/** Source-mode hashes are input fingerprints; production mode hashes the emitted browser modules. */
export const readExecutionStamp = (cwd = REPO_ROOT, production = usesReleaseBuild()): ExecutionStamp => {
  const root = git(cwd, 'rev-parse', '--show-toplevel');
  const stamp = {
    source: readSourceStamp(root),
    runtime: fingerprintBenchmarkRuntime(root, production ? 'production-esm' : 'vite-source'),
  };
  const expected = process.env['EXOJS_BENCH_EXPECTED_EXECUTION'];

  if (expected !== undefined && executionIdentity(stamp) !== expected) {
    throw new Error('The release supervisor and benchmark child see different source, workload or executable identities.');
  }

  return stamp;
};

export const executionIdentity = ({ source, runtime }: ExecutionStamp): string =>
  [
    source.commit,
    source.tree,
    source.dirty,
    source.trackedDiffSha256,
    source.workspaceLockSha256,
    runtime.kind,
    runtime.fingerprintSha256,
    runtime.workloadSha256,
    runtime.revision ?? '',
    runtime.tree ?? '',
  ].join('/');

export const assertSameExecution = (before: ExecutionStamp, after: ExecutionStamp): void => {
  if (executionIdentity(before) !== executionIdentity(after)) {
    throw new Error('Source or served runtime identity changed during acquisition; the measurement cannot be compared.');
  }
};

export const assertReportExecution = (left: ExecutionStamp | undefined, right: ExecutionStamp | undefined): void => {
  if (left === undefined || right === undefined) {
    if (left !== right) {
      throw new Error('Cannot combine reports with recorded and unrecorded runtime identities. Use a fresh output directory.');
    }

    return;
  }

  assertSameExecution(left, right);
};

export const assertProductionBuild = async (stamp: ExecutionStamp, version: string, allowDirty: boolean): Promise<void> => {
  const root = REPO_ROOT;
  const dist = resolve(root, 'dist');
  const builtFrom = readDistSourceStamp(dist);

  if (builtFrom === null || builtFrom !== hashSourceTree(coreSourceRoots(root))) {
    throw new Error('Core dist is missing or stale. Run pnpm build on the benchmark checkout.');
  }

  const { buildInfo } = (await import(pathToFileURL(resolve(dist, 'esm/core/BuildInfo.js')).href)) as {
    buildInfo: { version: string; revision: string; development: boolean };
  };

  const revision = allowDirty ? buildInfo.revision.replace(/-dirty$/, '') : buildInfo.revision;

  if (
    buildInfo.development !== false ||
    buildInfo.version !== version ||
    stamp.runtime.revision?.replace(/-dirty$/, '') !== revision ||
    (!allowDirty && buildInfo.revision.endsWith('-dirty')) ||
    stamp.runtime.tree === undefined ||
    !/^[a-f\d]{7,64}$/.test(revision)
  ) {
    throw new Error('The emitted Core build version or revision does not match this checkout, or is a development build. Run pnpm build.');
  }
};
