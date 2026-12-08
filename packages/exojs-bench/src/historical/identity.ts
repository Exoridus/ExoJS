import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

import { extractReleaseArchive, MAX_RELEASE_ARCHIVE_BYTES } from '../../../../scripts/release/archive';
import type { ExecutionStamp } from '../shared/execution';
import { fingerprintProductionExecutable, sha256 } from '../shared/execution';

/** The immutable executable and narrowly reviewed correction this reader can bind. */
export const HISTORICAL_RUNTIME = {
  tag: 'v0.21.0',
  revision: 'adf3b4fbd7e5735094a61661b8d4720cae8772c7',
  tree: '00cdd358a5819a5e5ee980623f6aed06eb45f1cd',
  integrity: 'sha512-BGwjCcEYkvS17Myu5qeKcpl5ZxmzYyxjo6u7fVfizxTZPR48bgBamQpFHN/B/M8ntAiTu8eesJIOquhHDBYMOA==',
  fingerprintSha256: '13aa944d3792905efee0ea28a80afbd6df1e711039b925159ea2c65bcb957ea1',
  moduleCount: 1066,
  workloadSha256: '99c92bcb73a61cd79ea9b1ce48aded5cc0a65f51171c94f72552020cb1342e67',
  workloadFileCount: 108,
} as const;

const PHASER = 'packages/exojs-bench/src/rendering/adapters/phaser.ts';
const REVIEWED_BLOBS: Readonly<Record<string, string>> = {
  [PHASER]: 'd139c9b3031097741069307200905e6f014afdd1',
  'packages/exojs-bench/test/phaser-lifecycle.browser.test.ts': '0e1ffc98df0f114e7ee90521e7f072b95a5eb0f3',
  'packages/exojs-bench/test/phaser-lifecycle.fixture.ts': 'd8d54ebffeede76414cbb563d01bc20e61efdea1',
};
const SOURCE_DIRECTORY = 'packages/exojs-bench/src/';
const MAX_PATCH_BYTES = 32 * 1024 * 1024;
const object = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const hex = (value: unknown): value is string => typeof value === 'string' && /^[a-f\d]{64}$/.test(value);

export interface HistoricalModule {
  readonly path: string;
  readonly bytes: number;
  readonly sha256: string;
}

export interface HistoricalIdentity {
  readonly runtime: {
    readonly tag: string;
    readonly revision: string;
    readonly tree: string;
    readonly integrity: string;
    readonly fingerprintSha256: string;
    readonly moduleCount: number;
    readonly inventorySha256: string;
  };
  readonly harness: {
    readonly baseCommit: string;
    readonly baseTree: string;
    readonly workspaceLockSha256: string;
    readonly patchSha256: string;
    readonly workloadSha256: string;
    readonly workloadFileCount: number;
    readonly correctedPaths: readonly string[];
  };
}

const assertExecution: (value: unknown) => asserts value is ExecutionStamp = value => {
  if (!object(value) || !object(value.source) || !object(value.runtime)) {
    throw new Error('Historical evidence lacks its original execution stamp.');
  }

  const { source, runtime } = value;

  if (source.commit !== HISTORICAL_RUNTIME.revision || source.tree !== HISTORICAL_RUNTIME.tree || source.dirty !== true) {
    throw new Error('Historical harness base is not the reviewed dirty v0.21.0 tag overlay; another identity requires explicit review.');
  }

  if (
    !hex(source.trackedDiffSha256) ||
    !hex(source.workspaceLockSha256) ||
    runtime.kind !== 'production-esm' ||
    runtime.fingerprintSha256 !== HISTORICAL_RUNTIME.fingerprintSha256 ||
    runtime.workloadSha256 !== HISTORICAL_RUNTIME.workloadSha256 ||
    (runtime.revision !== undefined && runtime.revision !== HISTORICAL_RUNTIME.revision) ||
    (runtime.tree !== undefined && runtime.tree !== HISTORICAL_RUNTIME.tree)
  ) {
    throw new Error('Historical source, production executable or workload identity is incompatible with the reviewed overlay.');
  }
};

/** Restricts the complete captured diff before Git can apply it in a disposable directory. */
export const reviewedHistoricalPatchPaths = (patch: Buffer): readonly string[] => {
  const text = patch.toString('utf8');

  if (patch.length === 0 || patch.length > MAX_PATCH_BYTES || !Buffer.from(text).equals(patch) || text.includes('\0')) {
    throw new Error('Historical patch is empty, oversized or not an ordinary UTF-8 Git diff.');
  }

  if (
    /^(?:old mode |new mode |deleted file mode |rename |copy |similarity index |dissimilarity index |GIT binary patch|Binary files )/m.test(
      text,
    )
  ) {
    throw new Error('Historical patch may not delete, rename, copy, change modes or contain binary changes.');
  }

  const sections = text.split(/^diff --git /m);

  if (sections.shift() !== '' || sections.length === 0) {
    throw new Error('Historical patch must contain only the complete reviewed Git diff.');
  }

  const paths = sections.map(section => {
    const header = /^a\/(\S+) b\/(\S+)\n/.exec(section);

    if (!header || header[1] !== header[2] || !Object.hasOwn(REVIEWED_BLOBS, header[1]!)) {
      throw new Error('Historical patch changes an unreviewed path; runner, runtime and workflow changes require explicit review.');
    }

    const path = header[1]!;
    const modes = [...section.matchAll(/^new file mode (.*)$/gm)];

    if (modes.length > 1 || (modes.length === 1 && (path === PHASER || modes[0]![1] !== '100644'))) {
      throw new Error('Historical patch has an unreviewed new file or file mode.');
    }

    const metadata = section.split(/^@@ /m)[0]!;
    const before = [...metadata.matchAll(/^--- (.*)$/gm)];
    const after = [...metadata.matchAll(/^\+\+\+ (.*)$/gm)];
    const indexes = metadata
      .split('\n')
      .filter(line => line.startsWith('index '))
      .map(line => line.split(' '));

    if (
      before.length !== 1 ||
      after.length !== 1 ||
      before[0]![1] !== (modes.length === 1 ? '/dev/null' : `a/${path}`) ||
      after[0]![1] !== `b/${path}` ||
      indexes.length !== 1 ||
      indexes[0]!.length < 2 ||
      indexes[0]!.length > 3 ||
      !/^[a-f\d]+\.\.[a-f\d]+$/.test(indexes[0]![1]!) ||
      (indexes[0]![2] !== undefined && indexes[0]![2] !== '100644')
    ) {
      throw new Error('Historical patch headers or modes differ from the reviewed regular-file paths.');
    }

    return path;
  });

  if (!paths.includes(PHASER) || new Set(paths).size !== paths.length) {
    throw new Error('Historical patch must contain the reviewed Phaser correction exactly once.');
  }

  const statistics = execFileSync('git', ['apply', '--numstat', '-z', '-'], {
    cwd: tmpdir(),
    env: { ...gitEnvironment(), GIT_CEILING_DIRECTORIES: dirname(tmpdir()) },
    input: patch,
    timeout: 30_000,
    maxBuffer: MAX_PATCH_BYTES,
  })
    .toString('utf8')
    .split('\0')
    .filter(Boolean);
  const actualPaths = statistics.map(line => /^\d+\t\d+\t([^\t]+)$/.exec(line)?.[1]).sort();

  if (JSON.stringify(actualPaths) !== JSON.stringify([...paths].sort())) {
    throw new Error('Historical patch contains additional or ambiguous changes outside its reviewed Git headers.');
  }

  return paths.sort();
};

/** Checks every module entry against freshly read tarball bytes, including omissions and duplicates. */
export const assertHistoricalModuleInventory = (value: unknown, modules: readonly HistoricalModule[]): void => {
  let entries: unknown = value;

  if (!Array.isArray(value)) {
    entries = object(value) ? value.moduleInventory : undefined;
  }

  if (!Array.isArray(entries) || entries.length !== modules.length) {
    throw new Error('Historical module inventory is missing or incomplete.');
  }

  const parsed = entries.map((entry: unknown): HistoricalModule => {
    if (
      !object(entry) ||
      typeof entry.path !== 'string' ||
      !entry.path.startsWith('dist/esm/') ||
      entry.path.split('/').some(part => !/^[A-Za-z\d_.-]+$/.test(part) || part === '.' || part === '..') ||
      !Number.isSafeInteger(entry.bytes) ||
      Number(entry.bytes) < 0 ||
      !hex(entry.sha256)
    ) {
      throw new Error('Historical module inventory contains an invalid entry.');
    }

    return { path: entry.path, bytes: Number(entry.bytes), sha256: entry.sha256 };
  });
  const sorted = (values: readonly HistoricalModule[]) => [...values].sort((a, b) => a.path.localeCompare(b.path));

  if (
    new Set(parsed.map(entry => entry.path)).size !== parsed.length ||
    JSON.stringify(sorted(parsed)) !== JSON.stringify(sorted(modules))
  ) {
    throw new Error('Historical module inventory differs from the verified tarball.');
  }
};

const containedBytes = (bundleRoot: string, file: string, maximum: number): Buffer => {
  const root = realpathSync(bundleRoot);
  const path = resolve(root, file);
  const local = relative(root, path);

  if (local === '' || isAbsolute(local) || local === '..' || local.startsWith(`..${sep}`)) {
    throw new Error('Historical evidence input is outside its bundle.');
  }

  let cursor = root;

  for (const part of local.split(sep)) {
    cursor = join(cursor, part);

    if (lstatSync(cursor).isSymbolicLink()) {
      throw new Error('Historical evidence input may not traverse symbolic links.');
    }
  }

  const stat = lstatSync(path);

  if (!stat.isFile() || stat.size > maximum || realpathSync(path) !== path) {
    throw new Error('Historical evidence input is not a bounded regular file.');
  }

  const bytes = readFileSync(path);

  if (bytes.length > maximum) {
    throw new Error('Historical evidence input grew beyond its size limit.');
  }

  return bytes;
};

const gitEnvironment = (): NodeJS.ProcessEnv =>
  Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.toUpperCase().startsWith('GIT_')));
const gitBytes = (root: string, ...args: string[]): Buffer =>
  execFileSync('git', ['--no-replace-objects', ...args], { cwd: root, env: gitEnvironment(), timeout: 30_000, maxBuffer: MAX_PATCH_BYTES });
const blobId = (bytes: Buffer): string => createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');

/** Bind immutable runtime and reviewed overlay identities without editing or qualifying the original evidence. */
export const verifyHistoricalIdentity = ({
  repoRoot,
  bundleRoot,
  execution,
  patchPath,
  tarballPath,
  inventoryPath,
}: {
  readonly repoRoot: string;
  readonly bundleRoot: string;
  readonly execution: unknown;
  readonly patchPath: string;
  readonly tarballPath: string;
  readonly inventoryPath: string;
}): HistoricalIdentity => {
  assertExecution(execution);
  const patch = containedBytes(bundleRoot, patchPath, MAX_PATCH_BYTES);

  if (sha256(patch) !== execution.source.trackedDiffSha256) {
    throw new Error('Historical patch bytes do not match the original tracked diff hash.');
  }

  const correctedPaths = reviewedHistoricalPatchPaths(patch);
  const revision = gitBytes(repoRoot, 'rev-list', '--max-count=1', `refs/tags/${HISTORICAL_RUNTIME.tag}`).toString('utf8').trim();
  const tree = gitBytes(repoRoot, 'show', '-s', '--format=%T', revision).toString('utf8').trim();

  if (revision !== HISTORICAL_RUNTIME.revision || tree !== HISTORICAL_RUNTIME.tree) {
    throw new Error('Local v0.21.0 tag does not resolve to the immutable reviewed runtime revision and tree.');
  }

  const lockHash = sha256(gitBytes(repoRoot, 'show', `${revision}:pnpm-lock.yaml`));

  if (lockHash !== execution.source.workspaceLockSha256) {
    throw new Error('Historical dependency lock differs from the reviewed harness base.');
  }

  const temporary = mkdtempSync(join(tmpdir(), 'exojs-historical-identity-'));

  try {
    const overlay = join(temporary, 'overlay');
    mkdirSync(overlay);

    for (const path of correctedPaths) {
      const entries = gitBytes(repoRoot, 'ls-tree', revision, '--', path).toString('utf8').trim();

      if (entries) {
        if (!entries.startsWith('100644 blob ')) {
          throw new Error('Historical patch base is not a regular reviewed source file.');
        }

        mkdirSync(dirname(join(overlay, path)), { recursive: true });
        writeFileSync(join(overlay, path), gitBytes(repoRoot, 'show', `${revision}:${path}`), { flag: 'wx' });
      }
    }

    execFileSync('git', ['apply', '--whitespace=nowarn', '-'], {
      cwd: overlay,
      env: { ...gitEnvironment(), GIT_CEILING_DIRECTORIES: temporary },
      input: patch,
      timeout: 30_000,
      maxBuffer: MAX_PATCH_BYTES,
    });

    for (const path of correctedPaths) {
      if (blobId(readFileSync(join(overlay, path))) !== REVIEWED_BLOBS[path]) {
        throw new Error(`Historical correction differs from the reviewed blob: ${path}.`);
      }
    }

    const entries = gitBytes(repoRoot, 'ls-tree', '-r', '-z', revision, '--', SOURCE_DIRECTORY)
      .toString('utf8')
      .split('\0')
      .filter(Boolean);
    const sourceFiles = entries
      .map(entry => {
        const match = /^100644 blob [a-f\d]{40}\t(.+)$/.exec(entry);

        if (!match || !match[1]!.startsWith(SOURCE_DIRECTORY)) {
          throw new Error('Historical workload contains an unexpected Git object or file mode.');
        }

        return match[1]!;
      })
      .sort();
    const workloadHash = createHash('sha256').update('exojs-benchmark/v1\0workload\0');

    for (const path of sourceFiles) {
      const bytes = path === PHASER ? readFileSync(join(overlay, path)) : gitBytes(repoRoot, 'show', `${revision}:${path}`);
      workloadHash.update(path).update('\0').update(bytes).update('\0');
    }

    const workloadSha256 = workloadHash.digest('hex');

    if (sourceFiles.length !== HISTORICAL_RUNTIME.workloadFileCount || workloadSha256 !== HISTORICAL_RUNTIME.workloadSha256) {
      throw new Error('Reconstructed historical workload does not match the original complete source fingerprint.');
    }

    const tarball = containedBytes(bundleRoot, tarballPath, MAX_RELEASE_ARCHIVE_BYTES);
    const integrity = `sha512-${createHash('sha512').update(tarball).digest('base64')}`;

    if (integrity !== HISTORICAL_RUNTIME.integrity) {
      throw new Error('Historical npm tarball integrity does not match the immutable published package.');
    }

    const archive = join(temporary, 'runtime.tgz');
    writeFileSync(archive, tarball, { flag: 'wx' });
    const extracted = join(temporary, 'extracted');
    extractReleaseArchive(archive, extracted);
    const packaged = join(extracted, 'package');
    const manifest: unknown = JSON.parse(readFileSync(join(packaged, 'package.json'), 'utf8'));

    if (!object(manifest) || manifest.name !== '@codexo/exojs' || manifest.version !== '0.21.0') {
      throw new Error('Historical tarball manifest is not the published v0.21.0 Core package.');
    }

    const modules: HistoricalModule[] = [];

    const visit = (directory: string): void => {
      for (const entry of readdirSync(directory, { withFileTypes: true })) {
        const path = join(directory, entry.name);

        if (entry.isDirectory()) {
          visit(path);
        } else if (entry.isFile() && !/\.(?:map|d\.[cm]?ts)$/.test(entry.name)) {
          const bytes = readFileSync(path);
          modules.push({ path: relative(packaged, path).replaceAll('\\', '/'), bytes: bytes.length, sha256: sha256(bytes) });
        }
      }
    };

    visit(join(packaged, 'dist/esm'));
    const fingerprintSha256 = fingerprintProductionExecutable(packaged);

    if (modules.length !== HISTORICAL_RUNTIME.moduleCount || fingerprintSha256 !== HISTORICAL_RUNTIME.fingerprintSha256) {
      throw new Error('Historical tarball executable modules do not match the measured production fingerprint.');
    }

    const inventory = containedBytes(bundleRoot, inventoryPath, 8 * 1024 * 1024);
    assertHistoricalModuleInventory(JSON.parse(inventory.toString('utf8')), modules);

    return {
      runtime: {
        tag: HISTORICAL_RUNTIME.tag,
        revision,
        tree,
        integrity,
        fingerprintSha256,
        moduleCount: modules.length,
        inventorySha256: sha256(inventory),
      },
      harness: {
        baseCommit: execution.source.commit,
        baseTree: execution.source.tree,
        workspaceLockSha256: lockHash,
        patchSha256: sha256(patch),
        workloadSha256,
        workloadFileCount: sourceFiles.length,
        correctedPaths,
      },
    };
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
};
