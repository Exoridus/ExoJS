// @vitest-environment node
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  assertHistoricalModuleInventory,
  HISTORICAL_RUNTIME,
  reviewedHistoricalPatchPaths,
  verifyHistoricalIdentity,
} from '../src/historical/identity';
import { sha256 } from '../src/shared/execution';

const phaser = 'packages/exojs-bench/src/rendering/adapters/phaser.ts';
const testFile = 'packages/exojs-bench/test/phaser-lifecycle.fixture.ts';
const diff = (path = phaser): string =>
  `diff --git a/${path} b/${path}\nindex 1234567..abcdef0 100644\n--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n-old\n+reviewed content still needs its exact Git blob check\n`;
const execution = () => ({
  source: {
    commit: HISTORICAL_RUNTIME.revision,
    tree: HISTORICAL_RUNTIME.tree,
    dirty: true,
    trackedDiffSha256: sha256(diff()),
    workspaceLockSha256: 'a'.repeat(64),
  },
  runtime: {
    kind: 'production-esm',
    fingerprintSha256: HISTORICAL_RUNTIME.fingerprintSha256,
    workloadSha256: HISTORICAL_RUNTIME.workloadSha256,
  },
});

describe('historical patch scope', () => {
  test('accepts only the reviewed source path, with optional regular lifecycle tests', () => {
    expect(reviewedHistoricalPatchPaths(Buffer.from(diff()))).toEqual([phaser]);
    expect(reviewedHistoricalPatchPaths(Buffer.from(diff() + diff(testFile)))).toEqual([phaser, testFile]);
    const added = diff(testFile)
      .replace('index 1234567..abcdef0 100644', 'new file mode 100644\nindex 0000000..abcdef0')
      .replace(`--- a/${testFile}`, '--- /dev/null')
      .replace('@@ -1 +1 @@\n-old\n', '@@ -0,0 +1 @@\n');
    expect(reviewedHistoricalPatchPaths(Buffer.from(diff() + added))).toEqual([phaser, testFile]);
  });

  test.each([
    'src/index.ts',
    'packages/exojs-bench/src/runRelease.ts',
    '.github/workflows/release.yml',
    '../outside',
    'packages/exojs-bench/src/rendering/adapters/phaser.ts/extra',
  ])('rejects unreviewed path %s', path => {
    expect(() => reviewedHistoricalPatchPaths(Buffer.from(diff() + diff(path)))).toThrow(/unreviewed path/);
  });

  test.each([
    'old mode 100644\nnew mode 100755',
    'deleted file mode 100644',
    'rename from elsewhere',
    'copy from elsewhere',
    'GIT binary patch',
  ])('rejects structural patch change %s', metadata => {
    expect(() => reviewedHistoricalPatchPaths(Buffer.from(diff().replace('index ', `${metadata}\nindex `)))).toThrow(
      /delete, rename, copy, change modes|binary/,
    );
  });

  test('rejects missing and repeated Phaser correction, mode changes, and mismatched path headers', () => {
    expect(() => reviewedHistoricalPatchPaths(Buffer.from(diff(testFile)))).toThrow(/exactly once/);
    expect(() => reviewedHistoricalPatchPaths(Buffer.from(diff() + diff()))).toThrow(/exactly once/);
    expect(() => reviewedHistoricalPatchPaths(Buffer.from(diff().replace('100644', '120000')))).toThrow(/headers or modes/);
    expect(() => reviewedHistoricalPatchPaths(Buffer.from(diff().replace(`+++ b/${phaser}`, '+++ b/src/index.ts')))).toThrow(
      /headers or modes/,
    );
    expect(() => reviewedHistoricalPatchPaths(Buffer.from(diff().replace(`--- a/${phaser}`, '--- a/src/index.ts')))).toThrow(
      /headers or modes/,
    );
    expect(() => reviewedHistoricalPatchPaths(Buffer.from(diff().replace('index ', 'new file mode 100644\nindex ')))).toThrow(/new file/);
  });

  test('rejects empty, binary and prefixed diffs', () => {
    expect(() => reviewedHistoricalPatchPaths(Buffer.alloc(0))).toThrow(/empty/);
    expect(() => reviewedHistoricalPatchPaths(Buffer.from([0xff]))).toThrow(/UTF-8/);
    expect(() => reviewedHistoricalPatchPaths(Buffer.from(`extra metadata\n${diff()}`))).toThrow(/complete reviewed Git diff/);
    expect(() => reviewedHistoricalPatchPaths(Buffer.from(`${diff()}\0`))).toThrow(/UTF-8/);
  });

  test('rejects a second traditional diff hidden after a reviewed Git diff', () => {
    const hidden = '--- /dev/null\n+++ b/src/hidden.ts\n@@ -0,0 +1 @@\n+unreviewed\n';
    expect(() => reviewedHistoricalPatchPaths(Buffer.from(diff() + hidden))).toThrow(/additional or ambiguous/);
  });
});

describe('historical module inventory', () => {
  const modules = [
    { path: 'dist/esm/index.js', bytes: 42, sha256: 'a'.repeat(64) },
    { path: 'dist/esm/core/BuildInfo.js', bytes: 10, sha256: 'b'.repeat(64) },
  ];

  test('compares exact byte counts and hashes independently of entry order and wrapper metadata', () => {
    expect(() => assertHistoricalModuleInventory([...modules].reverse(), modules)).not.toThrow();
    expect(() => assertHistoricalModuleInventory({ moduleInventory: modules }, modules)).not.toThrow();
  });

  test('rejects missing, extra, repeated and altered modules', () => {
    for (const inventory of [
      modules.slice(1),
      [...modules, modules[0]],
      [modules[0], modules[0]],
      [{ ...modules[0], bytes: 41 }, modules[1]],
      [{ ...modules[0], sha256: 'c'.repeat(64) }, modules[1]],
    ]) {
      expect(() => assertHistoricalModuleInventory(inventory, modules)).toThrow(/inventory/);
    }
  });

  test.each(['../outside', '/dist/esm/index.js', 'dist/esm/../outside.js', 'dist/esm/a\\b.js'])(
    'rejects unsafe inventory path %s',
    path => {
      expect(() => assertHistoricalModuleInventory([{ ...modules[0], path }, modules[1]], modules)).toThrow(/invalid entry/);
    },
  );
});

describe('historical identity failures preserve original evidence', () => {
  let directory: string;
  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'exojs-identity-test-'));
  });
  afterEach(() => {
    rmSync(directory, { recursive: true, force: true });
  });
  const options = () => ({
    repoRoot: directory,
    bundleRoot: directory,
    execution: execution(),
    patchPath: 'harness.patch',
    tarballPath: 'runtime.tgz',
    inventoryPath: 'inventory.json',
  });

  test('rejects missing metadata and unsupported base, dirty flag, runtime, lock or workload before any reconstruction', () => {
    const stamp = execution();
    const variants: unknown[] = [
      null,
      {},
      { ...stamp, source: { ...stamp.source, commit: 'b'.repeat(40) } },
      { ...stamp, source: { ...stamp.source, tree: 'b'.repeat(40) } },
      { ...stamp, source: { ...stamp.source, dirty: false } },
      { ...stamp, source: { ...stamp.source, workspaceLockSha256: '' } },
      { ...stamp, runtime: { ...stamp.runtime, kind: 'vite-source' } },
      { ...stamp, runtime: { ...stamp.runtime, workloadSha256: 'b'.repeat(64) } },
      { ...stamp, runtime: { ...stamp.runtime, revision: 'b'.repeat(40) } },
      { ...stamp, runtime: { ...stamp.runtime, tree: 'b'.repeat(40) } },
    ];
    const original = JSON.stringify(stamp);

    for (const candidate of variants) {
      expect(() => verifyHistoricalIdentity({ ...options(), execution: candidate })).toThrow(/Historical/);
    }

    expect(JSON.stringify(stamp)).toBe(original);
    expect(Object.hasOwn(stamp.runtime, 'revision')).toBe(false);
    expect(stamp.source.dirty).toBe(true);
  });

  test('rejects patch tampering before reading Git or the package', () => {
    writeFileSync(join(directory, 'harness.patch'), `${diff()}unexpected`);
    expect(() => verifyHistoricalIdentity(options())).toThrow(/tracked diff hash/);
  });

  test('rejects path escapes and symbolic links before reading their contents', () => {
    expect(() => verifyHistoricalIdentity({ ...options(), patchPath: '../outside.patch' })).toThrow(/outside its bundle/);
    mkdirSync(join(directory, 'target'));
    writeFileSync(join(directory, 'target/harness.patch'), diff());
    symlinkSync(join(directory, 'target'), join(directory, 'linked'), 'junction');
    expect(() => verifyHistoricalIdentity({ ...options(), patchPath: 'linked/harness.patch' })).toThrow(/symbolic links/);
  });
});
