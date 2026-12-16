import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { AssetPack } from '@codexo/exojs/exopack';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { encodeAssetPack } from '../../exojs-build/src/assetPack';
import { startStaticServer, type StaticServer } from '../src/staticServer';

let root: string;
let server: StaticServer;
let bytes: Uint8Array;
const source = Uint8Array.from({ length: 128 * 1024 }, (_, index) => index % 251);

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'exo-serve-pack-'));
  bytes = new Uint8Array(
    await encodeAssetPack([{ key: 'world.bin', type: 'binary', bytes: source }], { blockSize: 4096, compression: 'none' }),
  );
  await writeFile(join(root, 'content.exopack'), bytes);
  await writeFile(join(root, 'empty.bin'), new Uint8Array());
  server = await startStaticServer({ root, port: 0, host: '127.0.0.1', spaFallback: false });
});

afterAll(async () => {
  await server?.close();
  await rm(root, { recursive: true, force: true });
});

describe('ExoPack through the actual exo serve implementation', () => {
  test('mounts with default version policy and acquires only covering block ranges', async () => {
    const pack = new AssetPack(new URL('content.exopack', server.url).href);

    try {
      await pack.open();
      expect(pack.stats.fetchedBlocks).toBe(0);
      expect(pack.stats.sourceBytes).toBeLessThan(bytes.length);
      const slice = await pack.read('world.bin', { offset: 8197, length: 100 });

      expect(slice).toEqual(source.subarray(8197, 8297));
      expect(pack.stats.fetchedBlocks).toBe(1);
    } finally {
      await pack.close();
    }
  });

  test('returns a strong content digest for HEAD and rejects mismatched or weak If-Match', async () => {
    const url = new URL('content.exopack', server.url);
    const head = await fetch(url, { method: 'HEAD' });
    const tag = `"${createHash('sha256').update(bytes).digest('hex')}"`;

    expect(head.status).toBe(200);
    expect(head.headers.get('etag')).toBe(tag);
    expect(head.headers.get('content-length')).toBe(String(bytes.length));
    expect((await head.arrayBuffer()).byteLength).toBe(0);

    for (const candidate of ['"different-version"', `W/${tag}`]) {
      const response = await fetch(url, { headers: { Range: 'bytes=0-159', 'If-Match': candidate } });

      expect(response.status).toBe(412);
      expect(response.headers.get('content-range')).toBeNull();
      await response.arrayBuffer();
    }

    const matching = await fetch(url, { headers: { Range: 'bytes=0-159', 'If-Match': `"another", ${tag}` } });

    expect(matching.status).toBe(206);
    expect(new Uint8Array(await matching.arrayBuffer())).toEqual(bytes.subarray(0, 160));
  });

  test('rejects a stale source after atomic replacement and accepts a fresh reader', async () => {
    const path = join(root, 'updated.exopack');
    await writeFile(path, bytes);
    const pack = new AssetPack(new URL('updated.exopack', server.url).href);

    try {
      await pack.open();
      const replacement = await encodeAssetPack([{ key: 'world.bin', type: 'binary', bytes: new Uint8Array(source.length).fill(42) }], {
        blockSize: 4096,
        compression: 'none',
      });
      const staged = join(root, 'replacement.exopack');
      await writeFile(staged, new Uint8Array(replacement));
      await rename(staged, path);
      await expect(pack.read('world.bin', { offset: 17, length: 30 })).rejects.toThrow();
      const current = new AssetPack(new URL('updated.exopack', server.url).href);

      try {
        expect(await current.read('world.bin', { offset: 17, length: 30 })).toEqual(new Uint8Array(30).fill(42));
      } finally {
        await current.close();
      }
    } finally {
      await pack.close();
    }
  });

  test('changes the validator after an in-place same-size modification', async () => {
    const path = join(root, 'mutable.bin');
    await writeFile(path, new Uint8Array([1, 2, 3]));
    const url = new URL('mutable.bin', server.url);
    const before = await fetch(url, { method: 'HEAD' });
    await writeFile(path, new Uint8Array([3, 2, 1]));
    const response = await fetch(url, { headers: { Range: 'bytes=0-0', 'If-Match': before.headers.get('etag') ?? '' } });

    expect(response.status).toBe(412);
    expect(response.headers.get('etag')).not.toBe(before.headers.get('etag'));
    await response.arrayBuffer();
    expect(await readFile(path)).toEqual(Buffer.from([3, 2, 1]));
  });

  test('handles empty ordinary files and refuses a suffix range over them', async () => {
    const whole = await fetch(new URL('empty.bin', server.url));

    expect(whole.status).toBe(200);
    expect((await whole.arrayBuffer()).byteLength).toBe(0);
    const range = await fetch(new URL('empty.bin', server.url), { headers: { Range: 'bytes=-10' } });

    expect(range.status).toBe(416);
    expect(range.headers.get('content-range')).toBe('bytes */0');
    await range.arrayBuffer();
  });
});
