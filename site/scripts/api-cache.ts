import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, globSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { waitForValidationLock } from '../../scripts/lib/validation-lock.ts';

const site = resolve(import.meta.dirname, '..');
const root = resolve(site, '..');
export const cache = join(site, '.api-cache');
export const apiFile = join(cache, 'api.json');
const receipt = join(cache, 'fingerprint');
const digest = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex');

// Include untracked source additions and removals. Subpaths share transitive
// types, so a change anywhere in the source graph can affect several projects.
export const apiPatterns = [
  'src/**/*',
  'packages/*/src/**/*',
  'packages/*/package.json',
  'packages/*/tsconfig*.json',
  'packages/exojs-config/typescript/*.json',
  'package.json',
  'site/package.json',
  'tsconfig.json',
  'pnpm-lock.yaml',
  'pnpm-workspace.yaml',
  'patches/*',
  'site/scripts/api-cache.ts',
  'site/scripts/build-api.ts',
  'site/scripts/sort-union-members.ts',
  'site/src/lib/api-schema.ts',
  'site/src/lib/api-reference.ts',
];

// Changes to the file set can change module resolution. For edits to existing
// TypeScript files only the programs that actually read them must be converted.
export const apiInputs = (cwd: string) => {
  const common = createHash('sha256').update(process.version);
  const sources = new Map<string, string>();

  for (const file of globSync(apiPatterns, { cwd, withFileTypes: true })
    .filter(entry => entry.isFile())
    .map(entry => join(entry.parentPath, entry.name))
    .sort()) {
    const path = file.slice(cwd.length + 1).replaceAll('\\', '/');
    const hash = digest(readFileSync(file));
    common.update(path).update('\0');

    if (/^(?:packages\/[^/]+\/)?src\/.*\.tsx?$/.test(path)) {
      sources.set(path, hash);
    } else {
      common.update(hash);
    }
  }

  const base = common.digest('hex');
  const fingerprint = (files: string[]) => digest(base + JSON.stringify(files.map(file => [file, sources.get(file)])));

  return { sources, fingerprint, key: fingerprint([...sources.keys()]) };
};

export const publish = (file: string, bytes: Buffer | string): void => {
  const temporary = `${file}.${process.pid}.tmp`;
  writeFileSync(temporary, bytes);
  renameSync(temporary, file);
};

const generate = (clean: boolean): Buffer => {
  // A fresh process isolates compiler state and releases the programs between passes.
  const output = join(cache, 'candidate.json');

  try {
    execFileSync(process.execPath, ['--import', 'tsx', 'scripts/build-api.ts', ...(clean ? ['--clean'] : [])], {
      cwd: site,
      stdio: 'inherit',
    });

    return readFileSync(output);
  } finally {
    rmSync(output, { force: true });
  }
};

export const ensureApi = async (check = false): Promise<void> => {
  const matches = (key: string, hash: string): boolean =>
    hash !== '' && existsSync(receipt) && readFileSync(receipt, 'utf8') === key + hash;
  const outputHash = () => (existsSync(apiFile) ? digest(readFileSync(apiFile)) : '');

  if (!check && matches(apiInputs(root).key, outputHash())) {
    console.log('[api] Reusing verified pages');

    return;
  }

  mkdirSync(cache, { recursive: true });
  const lock = await waitForValidationLock(
    join(cache, 'generate.lock'),
    AbortSignal.timeout(900_000),
    () => console.log('[api] Waiting for generation'),
    'file',
  );

  try {
    const key = apiInputs(root).key;
    const previous = outputHash();

    if (!check && matches(key, previous)) {
      console.log('[api] Reusing verified pages');

      return;
    }

    const pages = generate(check);

    if (check && !generate(true).equals(pages)) {
      throw new Error('Independent API generations produced different bytes.');
    }

    if (key !== apiInputs(root).key) {
      throw new Error('API inputs changed during generation. Retry with a consistent source tree.');
    }

    const hash = digest(pages);

    if (check && matches(key, previous) && hash !== previous) {
      throw new Error('Cached API pages differ from a clean generation.');
    }

    if (hash !== previous) {
      publish(apiFile, pages);
    }

    publish(receipt, key + hash);
    console.log(`[api] ${check ? 'Verified' : 'Generated'} ${Object.keys(JSON.parse(pages.toString())).length} pages (${hash})`);
  } finally {
    lock.release();
  }
};

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const check = process.argv.includes('--check');

  if (check && execFileSync('git', ['ls-files', '--', 'site/src/content/api', 'site/.api-cache'], { cwd: root }).length) {
    throw new Error('Generated API files must not be tracked.');
  }

  await ensureApi(check);
}
