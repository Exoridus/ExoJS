import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import {
  type FileEntry,
  type StageOptions,
  type PackagingManifest,
  desktopLaunchArguments,
  hashInventory,
  inventoryTree,
  isOutputInsideInput,
  stagePortable,
  validateInventoryPaths,
  validatePackagingManifest,
  verifyRuntimeInventory,
} from '../runtime-artifacts.ts';

const digest = (value: string | Buffer): string => createHash('sha256').update(value).digest('hex');
const json = (filename: string, value: unknown) => writeFile(filename, `${JSON.stringify(value, null, 2)}\n`);

// These tiny synthetic PE/CAB-shaped inputs test packaging validation only. They are never executable artifacts.
interface FixtureContext {
  directory: string;
  options: StageOptions;
  files: FileEntry[];
  dependency: { version: string };
  configuration: PackagingManifest;
}

const fixture = async (task: (context: FixtureContext) => Promise<void>): Promise<void> => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'exo-runtime-artifacts-'));

  try {
    const host = path.join(directory, 'synthetic-host.exe');
    const dos = Buffer.alloc(96);
    dos.write('MZ');
    dos.writeUInt32LE(64, 60);
    dos.write('PE\0\0', 64);
    dos.writeUInt16LE(0x8664, 68);
    await writeFile(host, dos);
    const runtime = path.join(directory, 'runtime');
    const content = path.join(directory, 'content');
    const notices = path.join(directory, 'notices');
    await Promise.all([mkdir(runtime), mkdir(content), mkdir(notices)]);
    await mkdir(path.join(runtime, 'locales'));
    await writeFile(path.join(runtime, 'msedgewebview2.exe'), 'synthetic runtime bytes');
    await writeFile(path.join(runtime, 'locales/en-US.pak'), 'synthetic locale');
    await writeFile(path.join(content, 'index.html'), '<!doctype html><title>Fixture</title>');
    await writeFile(path.join(notices, 'WebView2-SDK-LICENSE.txt'), 'synthetic fixture license');
    await writeFile(path.join(notices, 'WebView2-SDK-NOTICE.txt'), 'synthetic fixture notice');
    const files = await inventoryTree(runtime);
    const archive = path.join(directory, 'synthetic.cab');
    const archiveBytes = Buffer.from('synthetic archive; not a CAB or runtime distribution');
    await writeFile(archive, archiveBytes);
    const lock = path.join(directory, 'lock.json');
    const dependency = {
      version: '1.2.3.4',
      platform: 'windows',
      architecture: 'x64',
      archiveRoot: 'Synthetic.Runtime',
      sha256: digest(archiveBytes),
      archiveBytes: archiveBytes.length,
      extractedFileCount: files.length,
      extractedFileBytes: files.reduce((total, file) => total + file.bytes, 0),
      extractedTreeSha256: hashInventory(files),
    };
    await json(lock, { formatVersion: 1, webview2Fixed: dependency });
    const inventory = path.join(directory, 'inventory.json');
    await json(inventory, {
      version: dependency.version,
      architecture: 'x64',
      files: files.map(file => ({ ...file, path: `${dependency.archiveRoot}/${file.path}` })),
    });
    const manifest = path.join(directory, 'application.json');
    const configuration = {
      formatVersion: 1,
      id: 'com.example.fixture',
      name: 'Artifact fixture',
      version: '1.0.0',
      entry: 'index.html',
      content: 'game',
      profile: 'release',
      runtime: { distribution: 'fixed', path: 'runtime' },
    };
    await json(manifest, configuration);
    const options = {
      host,
      runtime,
      content,
      notices,
      archive,
      lock,
      inventory,
      manifest,
      out: path.join(directory, 'portable'),
      executableName: 'Fixture.exe',
    };
    await task({ directory, options, files, dependency, configuration });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
};

test('portable stage retains the entire verified runtime, content and notices with an explicit unqualified receipt', () =>
  fixture(async ({ options, files }) => {
    const result = await stagePortable(options);
    const artifact = JSON.parse(await readFile(result.artifact, 'utf8'));
    assert.equal(artifact.runtime.files.length, files.length);
    assert.equal(artifact.runtime.treeSha256, hashInventory(files));
    assert.equal(artifact.host.architecture, 'x64');
    assert.equal(artifact.qualification.nativeExecution, 'pending');
    assert.equal(artifact.qualification.signing, 'not-checked');
    assert.equal(await readFile(path.join(result.output, 'runtime/locales/en-US.pak'), 'utf8'), 'synthetic locale');
    assert.equal(await readFile(path.join(result.output, 'notices/WebView2-SDK-LICENSE.txt'), 'utf8'), 'synthetic fixture license');
    assert.equal(
      (await readdir(path.dirname(result.output))).some(name => name.includes('.staging-')),
      false,
    );
    await assert.rejects(stagePortable(options), /already exists/u);
  }));

test('CEF stages the pinned bootstrap and renamed client alongside the complete browser payload', () =>
  fixture(async ({ options, configuration }) => {
    const { host: synthetic, manifest, runtime, lock, out } = options;
    const host = path.join(runtime, 'exo-cef.exe');
    const pe = await readFile(synthetic);
    await writeFile(host, pe);
    await writeFile(path.join(runtime, 'exo-cef.dll'), pe);
    await writeFile(path.join(runtime, 'bootstrap.exe'), pe);
    await writeFile(path.join(runtime, 'ExoJS-LICENSE.txt'), 'fixture ExoJS license');
    await writeFile(path.join(runtime, 'nlohmann-json-LICENSE.txt'), 'fixture JSON license');
    const files = (await inventoryTree(runtime)).filter(file => !/^exo-cef\.|LICENSE\.txt$/iu.test(file.path));
    assert.ok(lock);
    await json(lock, {
      cefWindows: {
        redistributionFileCount: files.length,
        redistributionBytes: files.reduce((total, file) => total + file.bytes, 0),
        redistributionTreeSha256: hashInventory(files),
      },
    });
    await json(manifest, { ...configuration, runtime: { distribution: 'cef' } });
    const result = await stagePortable({ host, manifest, runtime, lock, out, content: options.content, executableName: 'Game.exe' });
    assert.deepEqual(await readFile(result.executable), pe);
    assert.deepEqual(await readFile(path.join(out, 'Game.dll')), pe);
    assert.ok(!(await readdir(out)).includes('bootstrap.exe'));
    assert.equal(await readFile(path.join(out, 'locales/en-US.pak'), 'utf8'), 'synthetic locale');
    await writeFile(path.join(runtime, 'locales/en-US.pak'), 'changed locale');
    await assert.rejects(stagePortable({ ...options, host, out: path.join(out, 'changed') }), /pinned redistribution inventory/u);
  }));

test('archive checksum failure cannot create a portable output', () =>
  fixture(async ({ options, directory }) => {
    await writeFile(options.archive, 'changed archive');
    await assert.rejects(stagePortable(options), /SHA-256/u);
    assert.equal((await readdir(directory)).includes('portable'), false);
  }));

test('rewriting both an extracted file and caller inventory cannot bypass the pinned tree root', () =>
  fixture(async ({ options, dependency }) => {
    await writeFile(path.join(options.runtime, 'msedgewebview2.exe'), 'malicious runtime bytes');
    const forged = await inventoryTree(options.runtime);
    await json(options.inventory, { version: dependency.version, architecture: 'x64', files: forged });
    await assert.rejects(verifyRuntimeInventory(options), /inventory root hash/u);
  }));

test('missing files, extra files and changed inventories fail complete distribution verification', () =>
  fixture(async ({ options, dependency, files }) => {
    await writeFile(path.join(options.runtime, 'unreviewed.dll'), 'extra');
    await assert.rejects(verifyRuntimeInventory(options), /inventory root hash/u);
    await rm(path.join(options.runtime, 'unreviewed.dll'));
    await json(options.inventory, { version: dependency.version, architecture: 'x64', files: files.slice(1) });
    await assert.rejects(verifyRuntimeInventory(options), /file count/u);
    await json(options.inventory, {
      version: dependency.version,
      architecture: 'x64',
      files: files.map(file => ({ ...file, sha256: '0'.repeat(64) })),
    });
    await assert.rejects(verifyRuntimeInventory(options), /content failed/u);
  }));

test('links and Windows junctions are rejected before staging without elevated privileges', () =>
  fixture(async ({ options, directory }) => {
    const outside = path.join(directory, 'outside');
    await mkdir(outside);
    await writeFile(path.join(outside, 'outside.txt'), 'not application content');

    if (process.platform === 'win32') {
      await symlink(outside, path.join(options.content, 'linked'), 'junction');
    } else {
      await symlink(path.join(outside, 'outside.txt'), path.join(options.content, 'linked'));
    }

    await assert.rejects(inventoryTree(options.content), /links/u);
  }));

test('portable path collision policy is enforced independently of filesystem case sensitivity', () => {
  validateInventoryPaths(['index.html', 'assets', 'modules']);
  validateInventoryPaths(['assets/index.html', 'modules/index.html']);
  assert.throws(() => validateInventoryPaths(['index.html', 'INDEX.HTML']), /filename collision/u);
  assert.throws(() => validateInventoryPaths(['assets', 'ASSETS']), /filename collision/u);
  assert.throws(() => validateInventoryPaths(['game/ship.png', 'game/SHIP.PNG']), /filename collision/u);
  assert.throws(() => validateInventoryPaths(['../outside']), /invalid component/u);
});

test('output overlap follows Windows case, drive and UNC boundaries independently of the test host', () => {
  assert.equal(isOutputInsideInput('C:\\Game\\content', 'c:\\game\\CONTENT\\dist', 'win32'), true);
  assert.equal(isOutputInsideInput('C:\\Game\\content', 'c:\\game\\CONTENT', 'win32'), true);
  assert.equal(isOutputInsideInput('C:\\Game\\content', 'C:\\Game\\content-other', 'win32'), false);
  assert.equal(isOutputInsideInput('C:\\Game\\content', 'D:\\Game\\content\\dist', 'win32'), false);
  assert.equal(isOutputInsideInput('C:\\Game\\content', 'C:\\Game\\content\\..\\dist', 'win32'), false);
  assert.equal(isOutputInsideInput('\\\\server\\share\\content', '\\\\SERVER\\SHARE\\CONTENT\\dist', 'win32'), true);
  assert.equal(isOutputInsideInput('\\\\server\\share\\content', '\\\\server\\other\\content\\dist', 'win32'), false);
  assert.equal(isOutputInsideInput('/game/content', '/game/content/dist', 'posix'), true);
  assert.equal(isOutputInsideInput('/game/content', '/game/CONTENT/dist', 'posix'), false);
});

test('physical case-colliding entries are rejected when the filesystem supports distinct spellings', async context =>
  fixture(async ({ options }) => {
    const collision = path.join(options.content, 'INDEX.HTML');

    try {
      await writeFile(collision, 'collision', { flag: 'wx' });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
        context.skip('Filesystem is case-insensitive; the pure production-policy test above covers collision rejection.');

        return;
      }

      throw error;
    }

    await assert.rejects(inventoryTree(options.content), /filename collision/u);
  }));

test('manifest paths cannot traverse, alias devices or collide with metadata', () =>
  fixture(async ({ configuration }) => {
    for (const content of [
      '../outside',
      '/absolute',
      'con',
      'COM¹.txt',
      'x\\y',
      'a:stream',
      'runtime/game',
      'Application.json',
      'Notices',
      '\ud800',
    ]) {
      assert.throws(() => validatePackagingManifest({ ...configuration, content }));
    }

    assert.throws(() => validatePackagingManifest({ ...configuration, runtime: { distribution: 'evergreen' } }), /complete Fixed/u);
    assert.throws(() => validatePackagingManifest({ ...configuration, entry: 'module.js' }), /HTML/u);
  }));

test('staging rejects missing entry, missing notices, wrong executable architecture and output inside an input', () =>
  fixture(async ({ options }) => {
    await assert.rejects(stagePortable({ ...options, out: path.join(options.content, 'out') }), /input tree/u);
    await rm(path.join(options.content, 'index.html'));
    await assert.rejects(stagePortable(options), /entry is missing/u);
    await writeFile(path.join(options.content, 'index.html'), '<title>restored</title>');
    await rm(path.join(options.notices, 'WebView2-SDK-LICENSE.txt'));
    await assert.rejects(stagePortable(options), /required notice/u);
    const host = await readFile(options.host);
    host.writeUInt16LE(0xaa64, 68);
    await writeFile(options.host, host);
    await assert.rejects(stagePortable(options), /Windows x64/u);
  }));

test('launch adapter returns literal shell-free argv and rejects remote or unbounded debugging requests', () => {
  const argv = desktopLaunchArguments({
    manifest: 'game with spaces/application.json',
    url: 'http://127.0.0.1:5173/?fixture=spatial',
    devtools: true,
    debugPort: 9222,
    exitAfterMs: 2000,
    gpuDiagnostics: true,
  });
  assert.deepEqual(argv, [
    '--app',
    path.resolve('game with spaces/application.json'),
    '--url',
    'http://127.0.0.1:5173/?fixture=spatial',
    '--devtools',
    '--debug-port',
    '9222',
    '--gpu-diagnostics',
    '--exit-after-ms',
    '2000',
  ]);

  for (const url of [
    'https://example.com',
    'http://localhost.evil:5173',
    'http://name@localhost:5173',
    'file:///game',
    'http://127.0.0.1',
  ]) {
    assert.throws(() => desktopLaunchArguments({ manifest: 'application.json', url }));
  }

  assert.throws(() => desktopLaunchArguments({ manifest: 'application.json', debugPort: 80 }));
  assert.throws(() => desktopLaunchArguments({ manifest: 'application.json', exitAfterMs: 600001 }));
});
