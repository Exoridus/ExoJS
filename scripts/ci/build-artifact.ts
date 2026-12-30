import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

/** Production outputs and the checkout and toolchain that built them. */
export interface BuildArtifact {
  schemaVersion: 1;
  /** Qualification checkout. The embedded BuildInfo always retains the original producer. */
  revision: string;
  builtFrom?: string;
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

export const createBuildArtifact = (root: string, previous?: BuildArtifact): BuildArtifact => {
  const directories = roots(root);
  const files = inventory(root, directories);

  if (!files.some(file => file.path === 'dist/esm/index.js')) {
    throw new Error('Build artifact has no production ESM entry. Run pnpm build:all first.');
  }

  const artifact: BuildArtifact = { schemaVersion: 1, ...identity(root), roots: directories, files };

  if (previous) {
    if (JSON.stringify(previous.files) !== JSON.stringify(files) || JSON.stringify(previous.roots) !== JSON.stringify(directories)) {
      throw new Error('Production outputs changed during requalification.');
    }

    artifact.builtFrom = previous.builtFrom ?? previous.revision;
  }

  writeFileSync(join(root, BUILD_ARTIFACT_PATH), `${JSON.stringify(artifact, null, 2)}\n`);

  return artifact;
};

const RELEASE_RESULT = 'packages/exojs-bench/results/release.json';

// build:all reads the workspace packages, compiler inputs and examples/assets.
// Unknown paths, build recipes, lockfiles, runtime notices and source-adjacent
// Markdown are inputs. Website and test changes still go through their own lanes.
export const affectsProduction = (path: string): boolean =>
  path === 'site/package.json' ||
  !(
    /^(?:test|docs)\//.test(path) ||
    /^site\//.test(path) ||
    /^\.github\/workflows\/(?!ci\.yml$)/.test(path) ||
    /^(?:[^/]+|packages\/[^/]+\/(?:README|CHANGELOG))\.mdx?$/.test(path) ||
    /^packages\/[^/]+\/(?:test|docs)\//.test(path) ||
    /^packages\/exojs-bench\/(?:src|results)\//.test(path)
  );

export const productionChanges = (root: string, from: string, to: string): string[] => {
  if (!/^[a-f0-9]{40}$/.test(from) || !/^[a-f0-9]{40}$/.test(to)) {
    throw new Error('Artifact promotion requires exact Git commits.');
  }

  return execFileSync('git', ['diff', '--name-only', '--no-renames', '-z', from, to], { cwd: root, encoding: 'utf8' })
    .split('\0')
    .filter(Boolean);
};

/** Reusing an entire verdict is deliberately stricter than reusing build bytes. */
export const assertPromotableTree = (root: string, from: string, to: string, buildOnly = false): string[] => {
  const paths = productionChanges(root, from, to);
  const changes = paths.filter(path => (buildOnly ? affectsProduction(path) : path !== RELEASE_RESULT));

  if (changes.length > 0) {
    throw new Error(`Production inputs changed since qualification: ${changes.slice(0, 10).join(', ')}`);
  }

  return paths;
};

/** Reject stale, partial or substituted outputs before a consumer runs. */
export const verifyBuildArtifact = (root: string, from?: string, producer: 'local' | 'ci' = 'local', outputs = root): BuildArtifact => {
  const value = JSON.parse(readFileSync(join(outputs, BUILD_ARTIFACT_PATH), 'utf8')) as BuildArtifact;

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
    assertPromotableTree(root, from, expectedIdentity.revision, true);

    if (value.builtFrom !== undefined) {
      assertPromotableTree(root, value.builtFrom, from, true);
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
  const directories = roots(outputs);

  if (JSON.stringify(value.roots) !== JSON.stringify(directories)) {
    throw new Error('Build artifact output roots are incomplete or unexpected.');
  }

  const actual = inventory(outputs, directories);

  if (!actual.some(file => file.path === 'dist/esm/index.js') || JSON.stringify(value.files) !== JSON.stringify(actual)) {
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
        ? createBuildArtifact(
            resolve('.'),
            process.env['EXOJS_REUSE_SHA'] ? verifyBuildArtifact(resolve('.'), process.env['EXOJS_REUSE_SHA'], 'ci') : undefined,
          )
        : verifyBuildArtifact(resolve('.'), process.argv[3], command === 'verify-ci' ? 'ci' : 'local');
    console.log(
      `Build artifact ${command}: ${result.revision}, ${result.files.length} files, ${result.files.reduce((sum, file) => sum + file.bytes, 0)} bytes.`,
    );
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
