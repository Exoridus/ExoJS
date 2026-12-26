import assert from 'node:assert/strict';
import { spawn, type ChildProcessByStdio } from 'node:child_process';
import { mkdtemp, mkdir, open, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import type { Readable } from 'node:stream';
import type { DesktopRuntime } from '../../typescript/src/DesktopRuntime.ts';

import { connectDesktop } from '../../typescript/src/connectDesktop.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const temporary = await mkdtemp(path.join(os.tmpdir(), 'exo-native-http-'));
const app = path.join(temporary, 'app');
let server: ChildProcessByStdio<null, Readable, Readable>;
let origin: string;
let desktop: DesktopRuntime;
let log = '';
const largeOffset = 5 * 1024 * 1024 * 1024 + 97;
const pattern = Uint8Array.from({ length: 1_048_576 }, (_, index) => index % 251);
const largeBytes = new Uint8Array([5, 17, 81, 255, 0, 79, 45, 93]);

before(
  async () => {
    await mkdir(path.join(app, 'game'), { recursive: true });
    await writeFile(path.join(app, 'game/index.html'), '<!doctype html><script type="module" src="main.js"></script>');
    await writeFile(path.join(app, 'game/main.js'), 'export const answer = 42;');
    await writeFile(path.join(app, 'game/add.wasm'), new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]));
    await writeFile(path.join(app, 'game/content.exopack'), new Uint8Array([69, 88, 79, 80, 65, 67, 75, 0]));
    await writeFile(path.join(app, 'game/data.bin'), pattern);
    await writeFile(path.join(app, 'game/empty.bin'), new Uint8Array());
    const sparse = await open(path.join(app, 'game/large.bin'), 'w');
    await sparse.truncate(largeOffset + largeBytes.length);
    await sparse.write(largeBytes, 0, largeBytes.length, largeOffset);
    await sparse.close();
    await writeFile(path.join(temporary, 'outside.txt'), 'outside-root-secret');
    await symlink(path.join(temporary, 'outside.txt'), path.join(app, 'game/link.txt'));
    const manifest = {
      formatVersion: 1,
      id: 'org.exojs.http.test',
      name: 'HTTP test',
      version: '1.0',
      entry: 'index.html',
      content: 'game',
      profile: 'development',
      capabilities: { files: { saves: true, config: false, cache: false } },
      crossOriginIsolation: true,
    };
    const manifestPath = path.join(app, 'application.json');
    await writeFile(manifestPath, JSON.stringify(manifest));
    const binary = process.env.EXO_RUNTIME_TEST_SERVER ?? path.join(root, '.workspace/runtime/build/exo-runtime-test-server');
    server = spawn(binary, ['--manifest', manifestPath, '--user-data', path.join(temporary, 'storage'), '--port', '0'], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    server.stderr.setEncoding('utf8');
    server.stderr.on('data', chunk => {
      log += chunk;
    });
    const ready = await new Promise<{ origin: string }>((resolve, reject) => {
      let output = '';
      const timer = setTimeout(() => reject(new Error('Native service startup timed out.')), 10_000);
      server.stdout.setEncoding('utf8');
      server.stdout.on('data', chunk => {
        output += chunk;

        if (output.includes('\n')) {
          clearTimeout(timer);

          try {
            resolve(JSON.parse(output.slice(0, output.indexOf('\n'))));
          } catch (error) {
            reject(error);
          }
        }
      });
      server.once('error', error => {
        clearTimeout(timer);
        reject(error);
      });
      server.once('exit', code => {
        clearTimeout(timer);
        reject(new Error(`Native service exited ${code}: ${log}`));
      });
    });
    origin = ready.origin;
    const connected = await connectDesktop({ endpoint: origin });
    assert.ok(connected);
    desktop = connected;
  },
  { timeout: 15_000 },
);

after(async () => {
  desktop?.dispose();

  if (server !== undefined) {
    server.kill('SIGTERM');
    await new Promise<void>(resolve => {
      if (server.exitCode !== null || server.signalCode !== null) {
        resolve();

        return;
      }

      const timer = setTimeout(() => {
        server.kill('SIGKILL');
        resolve();
      }, 3000);
      server.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
    });
  }

  await rm(temporary, { recursive: true, force: true });
});

test('real native metadata exposes unavailable window controls honestly', () => {
  assert.equal(desktop.environment.host.name, 'exo-native-test-server');
  assert.equal(desktop.environment.capabilities.window.fullscreen, false);
  assert.equal(desktop.environment.capabilities.shutdown, false);
});

test('HTML, JS and WASM have correct native MIME/security responses', async () => {
  for (const [file, type] of [
    ['index.html', 'text/html'],
    ['main.js', 'text/javascript'],
    ['add.wasm', 'application/wasm'],
    ['content.exopack', 'application/vnd.exojs.pack'],
  ]) {
    const response = await fetch(`${origin}/${file}`);
    assert.equal(response.status, 200);
    assert.ok(response.headers.get('Content-Type')?.startsWith(type));
    assert.equal(response.headers.get('Cross-Origin-Opener-Policy'), 'same-origin');
    assert.equal(response.headers.get('Cross-Origin-Embedder-Policy'), 'require-corp');
    assert.equal(response.headers.get('X-Content-Type-Options'), 'nosniff');
    assert.match(response.headers.get('Content-Security-Policy') ?? '', /frame-ancestors 'none'/u);
    assert.match(response.headers.get('Content-Security-Policy') ?? '', /script-src[^;]*blob:/u);
    assert.match(response.headers.get('Content-Security-Policy') ?? '', /'wasm-unsafe-eval'/u);
    await response.arrayBuffer();
  }
});

test('installed content exposes strong ETags and version-bound ranges', async () => {
  const head = await fetch(`${origin}/data.bin`, { method: 'HEAD' });
  assert.equal(head.status, 200);
  const etag = head.headers.get('etag');
  assert.match(etag ?? '', /^"[^"]+"$/u);
  const range = await fetch(`${origin}/data.bin`, { headers: { Range: 'bytes=32-47', 'If-Match': etag! } });
  assert.equal(range.status, 206);
  assert.equal(range.headers.get('etag'), etag);
  assert.deepEqual(new Uint8Array(await range.arrayBuffer()), pattern.slice(32, 48));
  const stale = await fetch(`${origin}/data.bin`, { headers: { Range: 'bytes=0-3', 'If-Match': '"stale"' } });
  assert.equal(stale.status, 412);
  await stale.arrayBuffer();

  const firstWrite = await fetch(`${origin}/__exo/fs/saves/probe.bin`, { method: 'PUT', body: new Uint8Array([1]) });
  assert.equal(firstWrite.status, 200);
  const firstEtag = (await fetch(`${origin}/__exo/fs/saves/probe.bin`)).headers.get('etag');
  assert.match(firstEtag ?? '', /^"[^"]+"$/u);
  const secondWrite = await fetch(`${origin}/__exo/fs/saves/probe.bin`, { method: 'PUT', body: new Uint8Array([2]) });
  assert.equal(secondWrite.status, 200);
  const rejected = await fetch(`${origin}/__exo/fs/saves/probe.bin`, { headers: { 'If-Match': firstEtag! } });
  assert.equal(rejected.status, 412);
  await rejected.arrayBuffer();
  const latest = await fetch(`${origin}/__exo/fs/saves/probe.bin`);
  assert.notEqual(latest.headers.get('etag'), firstEtag);
  assert.deepEqual(new Uint8Array(await latest.arrayBuffer()), new Uint8Array([2]));
});

test('native random reads return independently verified bytes', async () => {
  const file = await desktop.openFile('content', 'data.bin');
  assert.equal(file.size, 1_048_576n);

  for (const offset of [0, 179, 65531, 1_048_576 - 4096]) {
    assert.deepEqual(await file.read(BigInt(offset), 4096), pattern.slice(offset, offset + 4096));
  }

  file.close();
});

test('native sparse-file access beyond 4 GiB preserves 64-bit size and offsets', async () => {
  const file = await desktop.openFile('content', 'large.bin');
  assert.equal(file.size, BigInt(largeOffset + largeBytes.length));
  assert.deepEqual(await file.read(BigInt(largeOffset), largeBytes.length), largeBytes);
  assert.deepEqual(await file.read(BigInt(largeOffset - 8), 8), new Uint8Array(8));
  file.close();
});

test('zero length file and EOF semantics do not fabricate bytes', async () => {
  const file = await desktop.openFile('content', 'empty.bin');
  assert.equal(file.size, 0n);
  assert.deepEqual(await file.read(0n, 0), new Uint8Array());
  await assert.rejects(file.read(0n, 1), { code: 'bounds' });
  file.close();
});

test('native handler supports suffix/open-ended ranges and refuses multi-ranges', async () => {
  for (const [range, expected] of [
    ['bytes=-8', pattern.slice(-8)],
    ['bytes=1048572-', pattern.slice(-4)],
  ] as const) {
    const response = await fetch(`${origin}/data.bin`, { headers: { Range: range } });
    assert.equal(response.status, 206);
    assert.deepEqual(new Uint8Array(await response.arrayBuffer()), expected);
  }

  for (const range of ['bytes=0-1,4-5', 'bytes=1048576-', 'bytes=9-3', 'bytes=-0']) {
    const response = await fetch(`${origin}/data.bin`, { headers: { Range: range } });
    assert.equal(response.status, 416);
    await response.arrayBuffer();
  }
});

test('eight concurrent native reads remain byte-exact', async () => {
  const file = await desktop.openFile('content', 'data.bin');
  const reads = Array.from({ length: 8 }, (_, index) => file.read(BigInt(index * 8192), 4096));
  const results = await Promise.all(reads);
  results.forEach((value, index) => assert.deepEqual(value, pattern.slice(index * 8192, index * 8192 + 4096)));
  file.close();
});

test('native save replacement creates parent directories and preserves binary data', async () => {
  const bytes = new Uint8Array([0, 127, 128, 255, 13, 10]);
  await desktop.writeFile('saves', 'slot/nested/save.bin', bytes);
  const file = await desktop.openFile('saves', 'slot/nested/save.bin');
  assert.deepEqual(await file.read(0n, bytes.length), bytes);
  file.close();
  const actual = await readFile(path.join(temporary, 'storage/saves/slot/nested/save.bin'));
  assert.deepEqual(new Uint8Array(actual), bytes);
});

test('host rejects cross-origin requests, disabled roots and content writes independently of TS', async () => {
  const denied = [
    await fetch(`${origin}/__exo/runtime`, { headers: { Origin: 'https://evil.example', 'Sec-Fetch-Site': 'cross-site' } }),
    await fetch(`${origin}/__exo/fs/config/config.json`),
    await fetch(`${origin}/__exo/fs/content/data.bin`, { method: 'PUT', body: 'invalid' }),
    await fetch(`${origin}/index.html`, { headers: { 'Sec-Fetch-Dest': 'iframe' } }),
  ];

  for (const response of denied) {
    assert.equal(response.status, 403);
    await response.arrayBuffer();
  }
});

test('native serving refuses symlink escapes and alternate path syntax', async () => {
  for (const route of [
    '/link.txt',
    '/__exo/fs/content/link.txt',
    '/__exo/fs/content/save%3Astream',
    '/__exo/fs/content/%252e%252e/outside.txt',
    '/__exo/fs/content/COM0',
  ]) {
    const response = await fetch(`${origin}${route}`);
    assert.ok(response.status >= 400, `${route} unexpectedly returned ${response.status}`);
    assert.equal((await response.text()).includes('outside-root-secret'), false);
  }
});

test('client AbortSignal cancels a real transport request without poisoning later reads', async () => {
  const file = await desktop.openFile('content', 'data.bin');
  const cancellation = new AbortController();
  const read = file.read(0n, 1_048_576, cancellation.signal);
  cancellation.abort();
  await assert.rejects(read, { name: 'AbortError' });
  assert.deepEqual(await file.read(0n, 8), pattern.slice(0, 8));
  file.close();
});
