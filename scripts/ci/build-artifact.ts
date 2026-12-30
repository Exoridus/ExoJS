import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

/** Production outputs and the checkout and toolchain that built them. */
export interface BuildArtifact {
  schemaVersion: 1;
  revision: string;
  tree: string;
  lockfile: string;
  packageManager: string;
  node: string;
  platform: string;
  arch: string;
  roots: string[];
  files: Array<{ path: string; sha256: string; bytes: number }>;
}

export const BUILD_ARTIFACT_PATH = 'dist/build-artifact.json';
const digest = (data: Uint8Array): string => createHash('sha256').update(data).digest('hex');
const portable = (path: string): string => path.replaceAll('\\', '/');
const git = (root: string, ...args: string[]): string => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();

const identity = (root: string): Omit<BuildArtifact, 'schemaVersion' | 'roots' | 'files'> => {
  if (git(root, 'status', '--porcelain', '--untracked-files=normal') !== '') {
    throw new Error(
      'Build artifact identity requires a clean source tree. Commit source changes before creating or consuming an artifact.',
    );
  }

  const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { packageManager?: string };

  if (!manifest.packageManager) {
    throw new Error('Build artifact identity requires a pinned packageManager.');
  }

  return {
    revision: git(root, 'rev-parse', 'HEAD'),
    tree: git(root, 'rev-parse', 'HEAD^{tree}'),
    lockfile: digest(readFileSync(join(root, 'pnpm-lock.yaml'))),
    packageManager: manifest.packageManager,
    node: process.version,
    platform: process.platform,
    arch: process.arch,
  };
};

const roots = (root: string): string[] => {
  const result = ['dist'];

  for (const entry of readdirSync(join(root, 'packages'), { withFileTypes: true })) {
    if (entry.isDirectory() && existsSync(join(root, 'packages', entry.name, 'dist'))) {
      result.push(`packages/${entry.name}/dist`);
    }
  }

  if (existsSync(join(root, 'packages/exojs-assets/media'))) {
    result.push('packages/exojs-assets/media');
  }

  return result.sort();
};

const inventory = (root: string, directories: readonly string[]): BuildArtifact['files'] => {
  const files: BuildArtifact['files'] = [];

  const visit = (path: string): void => {
    const info = lstatSync(path);
    const name = portable(relative(root, path));

    if (info.isSymbolicLink() || (!info.isDirectory() && !info.isFile())) {
      throw new Error(`Build artifact contains a link or special file: ${name}`);
    }

    if (info.isDirectory()) {
      for (const child of readdirSync(path).sort()) {
        visit(join(path, child));
      }
    } else if (name !== BUILD_ARTIFACT_PATH) {
      const bytes = readFileSync(path);
      files.push({ path: name, sha256: digest(bytes), bytes: bytes.length });
    }
  };

  for (const directory of directories) {
    visit(join(root, directory));
  }

  return files.sort((a, b) => a.path.localeCompare(b.path, 'en'));
};

export const createBuildArtifact = (root: string): BuildArtifact => {
  const directories = roots(root);
  const files = inventory(root, directories);

  if (!files.some(file => file.path === 'dist/esm/index.js')) {
    throw new Error('Build artifact has no production ESM entry. Run pnpm build:all first.');
  }

  const artifact: BuildArtifact = { schemaVersion: 1, ...identity(root), roots: directories, files };
  writeFileSync(join(root, BUILD_ARTIFACT_PATH), `${JSON.stringify(artifact, null, 2)}\n`);

  return artifact;
};

const RELEASE_RESULT = 'packages/exojs-bench/results/release.json';

export const measuredRevision = '39cdeac75126582df1b8431cb04bac6e023d1671';
const measuredResult = 'ecce7c0adc7d0542ac284bbb98bddc1adf63bfe2';

// These files only consume the finished dist. Never exempt build recipes, workflows or harness inputs.
const publicationFiles = new Set([
  'scripts/ci/build-artifact.ts',
  'scripts/ci/trust.ts',
  'scripts/release/RELEASING.md',
  'scripts/release/benchmark-evidence.ts',
  'scripts/release/github-assets.ts',
  'scripts/release/github-release.sh',
  'scripts/release/run.ts',
  'test/ci/build-artifact.test.ts',
  'test/release/benchmark-assets.test.ts',
  'test/release/github-assets.test.ts',
  'test/release/trust.test.ts',
]);

export const measuredPublication = (from: string, paths: readonly string[], result: string): boolean =>
  from === measuredRevision &&
  result === measuredResult &&
  paths.includes(RELEASE_RESULT) &&
  paths.every(path => path === RELEASE_RESULT || publicationFiles.has(path));

/** Only explicit release promotion can reuse the measured dist for a publication tooling correction. */
export const assertPromotableTree = (root: string, from: string, to: string, allowDocumentation = false): boolean => {
  if (!/^[a-f0-9]{40}$/.test(from) || !/^[a-f0-9]{40}$/.test(to)) {
    throw new Error('Artifact promotion requires exact Git commits.');
  }

  const paths = execFileSync('git', ['diff', '--name-only', '--no-renames', '-z', from, to], { cwd: root, encoding: 'utf8' })
    .split('\0')
    .filter(Boolean);
  const productionChanges = paths.filter(path => path !== RELEASE_RESULT && !(allowDocumentation && /\.mdx?$/.test(path)));

  if (productionChanges.length > 0) {
    if (
      allowDocumentation &&
      from === measuredRevision &&
      paths.includes(RELEASE_RESULT) &&
      measuredPublication(from, paths, git(root, 'rev-parse', `${to}:${RELEASE_RESULT}`))
    ) {
      return true;
    }

    throw new Error(`Production inputs changed since qualification: ${productionChanges.slice(0, 10).join(', ')}`);
  }

  return false;
};

/** Reject stale, partial or substituted outputs before a consumer runs. */
export const verifyBuildArtifact = (root: string, from?: string, producer: 'local' | 'ci' = 'local'): BuildArtifact => {
  const value = JSON.parse(readFileSync(join(root, BUILD_ARTIFACT_PATH), 'utf8')) as BuildArtifact;

  if (value.schemaVersion !== 1 || !Array.isArray(value.roots) || !Array.isArray(value.files)) {
    throw new Error('Unsupported or malformed build artifact manifest.');
  }

  const expectedIdentity = identity(root);

  if (producer === 'ci') {
    // The production job runs on Ubuntu x64 even when the measurement host is Windows.
    expectedIdentity.platform = 'linux';
    expectedIdentity.arch = 'x64';
  }

  if (from !== undefined) {
    if (
      assertPromotableTree(root, from, expectedIdentity.revision, true) &&
      digest(readFileSync(join(root, BUILD_ARTIFACT_PATH))) !== '8415522f597df051a6ce88e85321cbd3973c923ee172ba1b7d1d2e83aba5641c'
    ) {
      throw new Error('The measured production manifest changed.');
    }

    expectedIdentity.revision = from;
    expectedIdentity.tree = git(root, 'rev-parse', `${from}^{tree}`);
  }

  for (const [key, expected] of Object.entries(expectedIdentity)) {
    if (value[key as keyof BuildArtifact] !== expected) {
      throw new Error(`Build artifact ${key} differs from this checkout/environment. Rebuild; do not reuse this artifact.`);
    }
  }

  // Derive paths from the checkout, never from untrusted manifest input.
  const directories = roots(root);

  if (JSON.stringify(value.roots) !== JSON.stringify(directories)) {
    throw new Error('Build artifact output roots are incomplete or unexpected.');
  }

  const actual = inventory(root, directories);

  if (JSON.stringify(value.files) !== JSON.stringify(actual)) {
    throw new Error('Build artifact file inventory or SHA-256 differs. Preserve the failed artifact and rebuild from the tested revision.');
  }

  return value;
};

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const command = process.argv[2];

    if (
      !['create', 'verify', 'verify-ci'].includes(command) ||
      (process.argv.length !== 3 && !(command === 'verify' && process.argv.length === 4))
    ) {
      throw new Error('Usage: node scripts/ci/build-artifact.ts <create|verify [qualified-sha]|verify-ci>');
    }

    const result =
      command === 'create'
        ? createBuildArtifact(resolve('.'))
        : verifyBuildArtifact(resolve('.'), process.argv[3], command === 'verify-ci' ? 'ci' : 'local');
    console.log(
      `Build artifact ${command}: ${result.revision}, ${result.files.length} files, ${result.files.reduce((sum, file) => sum + file.bytes, 0)} bytes.`,
    );
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
