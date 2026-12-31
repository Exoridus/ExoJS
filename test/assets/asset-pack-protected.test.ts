// @vitest-environment node
import { createCipheriv, createHash, randomBytes, webcrypto } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { AssetPack } from '#assets/exopack/AssetPack';

import {
  type AssetPackBuildOptions,
  type AssetPackInput,
  type AssetPackNonceSequence,
  encodeAssetPack,
  writeAssetPack,
} from '../../packages/exojs-build/src/assetPack';
import { AssetPackFile } from '../../packages/exojs-build/src/AssetPackFile';
import { FileNonceSequence } from '../../packages/exojs-build/src/FileNonceSequence';

const text = (value: string): Uint8Array<ArrayBuffer> => new TextEncoder().encode(value);
const digest = (value: Uint8Array): Uint8Array<ArrayBuffer> => Uint8Array.from(createHash('sha256').update(value).digest());
const material = (length: number, salt: number): Uint8Array<ArrayBuffer> =>
  Uint8Array.from({ length }, (_, index) => (index * 197 + (index >>> 4) + salt) & 255);
const fileBytes = async (path: string): Promise<Uint8Array<ArrayBuffer>> => Uint8Array.from(await readFile(path));
// Node's CryptoKey type also declares newer encapsulation usages than lib.dom.
const runtimeTrust = (id: string, key: webcrypto.CryptoKey): ReadonlyMap<string, CryptoKey> => new Map([[id, key as unknown as CryptoKey]]);

let work: string;
let rawKey: Uint8Array<ArrayBuffer>;
let decryptKey: CryptoKey;
let sequence: AssetPackNonceSequence;
const closeables: Array<{ close(): void | Promise<void> }> = [];

const fixtureNonces = async (directory: string, key: Uint8Array): Promise<AssetPackNonceSequence> => {
  if (process.platform === 'linux') {
    const durable = new FileNonceSequence(directory, key);

    await durable.initialize();

    return durable;
  }

  // Every test generates a fresh key. This in-memory allocator only exercises
  // cryptographic interoperability and does not claim restart durability.
  let counter = 0n;

  return {
    next() {
      const nonce = new Uint8Array(12);

      new DataView(nonce.buffer).setBigUint64(4, counter++, false);

      return Promise.resolve(nonce);
    },
  };
};

beforeEach(async () => {
  work = await mkdtemp(join(tmpdir(), 'exopack-protected-'));
  rawKey = Uint8Array.from(randomBytes(32));
  decryptKey = await crypto.subtle.importKey('raw', rawKey, 'AES-GCM', false, ['decrypt']);
  sequence = await fixtureNonces(join(work, 'nonce-ledger'), rawKey);
});

afterEach(async () => {
  await Promise.all(closeables.splice(0).map(async item => item.close()));
  await rm(work, { recursive: true, force: true });
});

const encryption = (): NonNullable<AssetPackBuildOptions['encryption']> => ({ keyId: 'content-1', key: rawKey, nonces: sequence });

const openRuntime = async (
  bytes: Uint8Array<ArrayBuffer>,
  options: ConstructorParameters<typeof AssetPack>[1] = {},
): Promise<AssetPack> => {
  const pack = new AssetPack(bytes, { keyProvider: async () => decryptKey, ...options });

  closeables.push(pack);
  await pack.open();

  return pack;
};

const openFile = async (path: string, options: ConstructorParameters<typeof AssetPackFile>[1] = {}): Promise<AssetPackFile> => {
  const file = new AssetPackFile(path, { keyProvider: async () => decryptKey, ...options });

  closeables.push(file);
  await file.open();

  return file;
};

/** Repair the unkeyed digest so malformed authenticated metadata reaches AEAD. */
const changeIndex = (
  bytes: Uint8Array<ArrayBuffer>,
  change: (index: Uint8Array<ArrayBuffer>, view: DataView) => void,
): Uint8Array<ArrayBuffer> => {
  const changed = bytes.slice();
  const header = new DataView(changed.buffer);
  const offset = Number(header.getBigUint64(32, true));
  const length = Number(header.getBigUint64(40, true));
  const index = changed.subarray(offset, offset + length);

  change(index, new DataView(index.buffer, index.byteOffset, index.byteLength));
  changed.set(digest(index), 64);

  return changed;
};

describe('ExoPack protected build and acquisition', () => {
  test('forced deflate and encryption admit incompressible maximum-size blocks', async () => {
    const size = 16 * 1024 * 1024;
    const cipher = createCipheriv('aes-256-ctr', new Uint8Array(32), new Uint8Array(16));
    const input = Uint8Array.from(cipher.update(new Uint8Array(size)));
    const path = join(work, 'incompressible.exopack');
    const built = await writeAssetPack(path, [{ key: 'random.bin', type: 'binary', bytes: input }], {
      blockSize: size,
      compression: 'deflate-raw',
      encryption: encryption(),
    });

    expect(built.blocks).toBe(1);
    expect(built.manifest.blocks[0]!.storedSize).toBeGreaterThan(size + 1024);
    expect(built.manifest.blocks[0]!.storedSize).toBeLessThanOrEqual(size + Math.ceil(size / 1000) + 64);
    const pack = await openRuntime(await fileBytes(path));
    const file = await openFile(path);
    const expected = digest(input);

    expect(digest(await pack.read('random.bin'))).toEqual(expected);
    expect(digest(await file.read('random.bin'))).toEqual(expected);
  });

  test.each(['signing', 'encryption'])('incremental builds cannot implicitly remove %s', async protection => {
    const previous = join(work, 'protected.exopack');
    const output = join(work, 'next.exopack');
    const inputs = [{ key: 'secret.bin', type: 'binary', bytes: material(100, 4) }];
    const signing = (await webcrypto.subtle.generateKey('Ed25519', true, ['sign', 'verify'])) as webcrypto.CryptoKeyPair;
    const original: AssetPackBuildOptions =
      protection === 'signing' ? { signing: { keyId: 'release', key: signing.privateKey } } : { encryption: encryption() };

    await writeAssetPack(previous, inputs, original);
    await writeFile(output, 'previous qualified activation');
    await expect(
      writeAssetPack(output, inputs, { previous, verification: { trustedKeys: new Map([['release', signing.publicKey]]) } }),
    ).rejects.toThrow(/remove|protection/iu);
    expect(await readFile(output, 'utf8')).toBe('previous qualified activation');
  });

  test('an explicit asset encryption request never becomes plaintext when its key is missing', async () => {
    await expect(encodeAssetPack([{ key: 'secret.bin', type: 'binary', bytes: material(100, 4), encrypt: true }])).rejects.toThrow(
      /encryption without a key/iu,
    );
  });

  test.each(['key', 'domain', 'key-id'])(
    'rejects a lone Unicode surrogate in the %s before producing ambiguous UTF-8 identity',
    async field => {
      const inputs = [{ key: field === 'key' ? 'bad\uD800.bin' : 'valid.bin', type: 'binary', bytes: material(100, 4) }];
      const options: AssetPackBuildOptions = {
        domain: field === 'domain' ? 'bad\uD800' : 'valid-domain',
        encryption: { ...encryption(), keyId: field === 'key-id' ? 'bad\uD800' : 'valid-key' },
      };

      await expect(encodeAssetPack(inputs, options)).rejects.toThrow();
    },
  );

  test('signed encrypted multi-block content round-trips through both readers without eager keys', async () => {
    const signing = (await webcrypto.subtle.generateKey('Ed25519', true, ['sign', 'verify'])) as webcrypto.CryptoKeyPair;
    const trustedKeys = new Map([['release-1', signing.publicKey]]);
    const input = material(3500, 7);
    const path = join(work, 'signed.exopack');

    await writeAssetPack(
      path,
      [
        { key: 'public.txt', type: 'text', bytes: text('visible'), encrypt: false },
        { key: 'textures/player.png', type: 'binary', format: 'ktx2', bytes: input, dependencies: ['public.txt'] },
      ],
      { blockSize: 1024, encryption: encryption(), signing: { keyId: 'release-1', key: signing.privateKey } },
    );

    const keyProvider = vi.fn(async () => decryptKey);
    const pack = await openRuntime(await fileBytes(path), {
      trustedKeys: runtimeTrust('release-1', signing.publicKey),
      requireSignature: true,
      keyProvider,
    });

    expect(keyProvider).not.toHaveBeenCalled();
    expect(pack.entry('textures/player.png')?.format).toBe('ktx2');
    expect(pack.entry('textures/player.png')?.dependencies).toEqual(['public.txt']);
    expect(pack.entry('textures/player.png')?.spans).toHaveLength(4);
    expect(await pack.read('public.txt')).toEqual(text('visible'));
    expect(keyProvider).not.toHaveBeenCalled();
    expect(await pack.read('textures/player.png', { offset: 1400, length: 19 })).toEqual(input.subarray(1400, 1419));
    expect(keyProvider).toHaveBeenCalledTimes(1);
    expect(await pack.read('textures/player.png')).toEqual(input);

    const file = await openFile(path, { trustedKeys, requireSignature: true });

    expect(await file.read('textures/player.png')).toEqual(input);
    expect(await file.read('public.txt')).toEqual(text('visible'));
  });

  test('requires an externally trusted signing key and authenticates changed index metadata', async () => {
    const signing = (await webcrypto.subtle.generateKey('Ed25519', true, ['sign', 'verify'])) as webcrypto.CryptoKeyPair;
    const bytes = await encodeAssetPack([{ key: 'a.bin', type: 'binary', bytes: material(100, 4) }], {
      signing: { keyId: 'release', key: signing.privateKey },
    });

    await expect(openRuntime(bytes)).rejects.toMatchObject({ code: 'authentication' });
    const wrong = (await webcrypto.subtle.generateKey('Ed25519', true, ['sign', 'verify'])) as webcrypto.CryptoKeyPair;

    await expect(openRuntime(bytes, { trustedKeys: runtimeTrust('release', wrong.publicKey) })).rejects.toMatchObject({
      code: 'authentication',
    });
    const changed = changeIndex(bytes, index => {
      index[64 + 48] = (index[64 + 48] ?? 0) ^ 1;
    });

    await expect(openRuntime(changed, { trustedKeys: runtimeTrust('release', signing.publicKey) })).rejects.toMatchObject({
      code: 'authentication',
    });
  });

  test('wrong encryption keys and key-provider refusals fail closed', async () => {
    const encoded = await encodeAssetPack([{ key: 'secret.bin', type: 'binary', bytes: material(1000, 8) }], { encryption: encryption() });
    const wrongKey = await crypto.subtle.importKey('raw', randomBytes(32), 'AES-GCM', false, ['decrypt']);
    const wrong = await openRuntime(encoded, { keyProvider: async () => wrongKey });

    await expect(wrong.read('secret.bin')).rejects.toMatchObject({ code: 'authentication' });
    const denied = new Error('entitlement denied');
    const keyProvider = vi.fn(async (): Promise<CryptoKey> => {
      throw denied;
    });
    const refused = await openRuntime(encoded, { keyProvider });

    await expect(refused.read('secret.bin')).rejects.toBe(denied);
    expect(keyProvider).toHaveBeenCalledTimes(1);
  });

  test.each(['domain', 'content-hash', 'tag'])('authenticates %s even when an attacker repairs unkeyed digests', async field => {
    const encoded = await encodeAssetPack([{ key: 'secret.bin', type: 'binary', bytes: material(1000, 9) }], {
      encryption: encryption(),
      compression: 'none',
      domain: 'qualified-content',
    });
    const altered = changeIndex(encoded, (index, view) => {
      const blockAt = 64 + view.getUint32(8, true) * 112;

      if (field === 'domain') {
        const stringsAt = blockAt + view.getUint32(12, true) * 112 + view.getUint32(16, true) * 16 + view.getUint32(20, true) * 8;
        const domainAt = stringsAt + view.getUint32(32, true);

        index[domainAt] = 120;
      } else if (field === 'content-hash') {
        index[blockAt + 72] = (index[blockAt + 72] ?? 0) ^ 1;
      } else {
        const blockOffset = Number(view.getBigUint64(blockAt, true));
        const storedSize = view.getUint32(blockAt + 8, true);
        const container = new Uint8Array(index.buffer);

        container[blockOffset + storedSize - 1] = (container[blockOffset + storedSize - 1] ?? 0) ^ 1;
        index.set(digest(container.subarray(blockOffset, blockOffset + storedSize)), blockAt + 40);
      }
    });
    const pack = await openRuntime(altered);

    await expect(pack.read('secret.bin')).rejects.toMatchObject({ code: 'authentication' });
    const path = join(work, `tampered-${field}.exopack`);

    await writeFile(path, altered);
    const file = await openFile(path);

    await expect(file.read('secret.bin')).rejects.toThrow();
  });

  test.each([11, 12])('rejects a broken nonce provider returning %s-byte repeated values', async length => {
    const input: AssetPackInput[] = [{ key: 'large.bin', type: 'binary', bytes: material(3000, 1) }];

    await expect(
      encodeAssetPack(input, {
        blockSize: 1024,
        compression: 'none',
        encryption: { keyId: 'broken-provider', key: rawKey, nonces: { next: async () => new Uint8Array(length) } },
      }),
    ).rejects.toThrow(/nonce/iu);
  });

  test('rejects a nonce collision with an earlier encrypted container', async () => {
    const previous = join(work, 'previous.exopack');
    const broken = { keyId: 'broken-provider', key: rawKey, nonces: { next: async () => new Uint8Array(12) } };

    await writeAssetPack(previous, [{ key: 'a.bin', type: 'binary', bytes: material(100, 1) }], { encryption: broken });
    await expect(
      writeAssetPack(join(work, 'next.exopack'), [{ key: 'a.bin', type: 'binary', bytes: material(100, 2) }], {
        previous,
        encryption: broken,
      }),
    ).rejects.toThrow(/nonce/iu);
  });

  test('compact relocation reuses unchanged ciphertext while modified content receives fresh nonces', async () => {
    const previous = join(work, 'previous.exopack');
    const next = join(work, 'next.exopack');
    const stable = material(1024, 2);
    const build = { blockSize: 1024, compression: 'none' as const, encryption: encryption() };
    const first = await writeAssetPack(
      previous,
      [
        { key: 'a.bin', type: 'binary', bytes: material(2048, 1) },
        { key: 'b.bin', type: 'binary', bytes: stable },
        { key: 'c.bin', type: 'binary', bytes: material(1024, 3) },
      ],
      build,
    );
    const second = await writeAssetPack(
      next,
      [
        { key: 'b.bin', type: 'binary', bytes: stable },
        { key: 'c.bin', type: 'binary', bytes: material(1024, 4) },
      ],
      { ...build, previous },
    );
    const before = first.manifest.blocks[first.manifest.entries.find(entry => entry.key === 'b.bin')!.spans[0]!.block]!;
    const after = second.manifest.blocks[second.manifest.entries.find(entry => entry.key === 'b.bin')!.spans[0]!.block]!;
    const oldBytes = await fileBytes(previous);
    const newBytes = await fileBytes(next);

    expect(second.reusedBlocks).toBe(1);
    expect(second.writtenBlocks).toBe(1);
    expect(after.offset).not.toBe(before.offset);
    expect(after.nonce).toEqual(before.nonce);
    expect(newBytes.subarray(after.offset, after.offset + after.storedSize)).toEqual(
      oldBytes.subarray(before.offset, before.offset + before.storedSize),
    );
    const oldNonces = new Set(first.manifest.blocks.map(block => Buffer.from(block.nonce ?? []).toString('hex')));
    const changed = second.manifest.blocks.find(block => block.hash !== after.hash)!;

    expect(oldNonces.has(Buffer.from(changed.nonce ?? []).toString('hex'))).toBe(false);
    expect(await (await openRuntime(newBytes)).read('b.bin')).toEqual(stable);
  });

  test('patch layout preserves reused physical offsets and validates the new version', async () => {
    const previous = join(work, 'base.exopack');
    const next = join(work, 'patched.exopack');
    const stable = material(1024, 6);
    const options = { blockSize: 1024, alignment: 4096, compression: 'none' as const, encryption: encryption() };
    const first = await writeAssetPack(
      previous,
      [
        { key: 'a.bin', type: 'binary', bytes: stable },
        { key: 'b.bin', type: 'binary', bytes: material(1024, 7) },
      ],
      options,
    );
    const second = await writeAssetPack(
      next,
      [
        { key: 'a.bin', type: 'binary', bytes: stable },
        { key: 'b.bin', type: 'binary', bytes: material(1024, 8) },
      ],
      { ...options, layout: 'patch', previous },
    );
    const reused = second.manifest.blocks.find(block => block.hash === first.manifest.blocks[0]!.hash)!;

    expect(reused.offset).toBe(first.manifest.blocks[0]!.offset);
    expect(second.byteLength).toBeGreaterThan(first.byteLength);
    expect(second.reusedBlocks).toBe(1);
    expect(await (await openRuntime(await fileBytes(next))).read('a.bin')).toEqual(stable);
    expect(await (await openFile(next)).read('b.bin')).toEqual(material(1024, 8));
  });

  test('changed compression and maximum block size invalidate incompatible reuse', async () => {
    const firstPath = join(work, 'plain.exopack');
    const secondPath = join(work, 'compressed.exopack');
    const thirdPath = join(work, 'split.exopack');
    const inputs = [{ key: 'a.txt', type: 'text', bytes: text('scene element '.repeat(400)) }];

    await writeAssetPack(firstPath, inputs, { blockSize: 8192, compression: 'none', encryption: encryption() });
    const second = await writeAssetPack(secondPath, inputs, {
      previous: firstPath,
      blockSize: 8192,
      compression: 'deflate-raw',
      encryption: encryption(),
    });
    const third = await writeAssetPack(thirdPath, inputs, {
      previous: secondPath,
      blockSize: 1024,
      compression: 'deflate-raw',
      encryption: encryption(),
    });

    expect(second.reusedBlocks).toBe(0);
    expect(second.manifest.blocks.every(block => block.codec === 'deflate-raw')).toBe(true);
    expect(third.reusedBlocks).toBe(0);
    expect(third.manifest.blocks.every(block => block.decodedSize <= 1024)).toBe(true);
    expect(await (await openRuntime(await fileBytes(thirdPath))).read('a.txt')).toEqual(inputs[0]!.bytes);
  });

  test('security domain and key-id rotation rebuild incompatible encrypted blocks', async () => {
    const previous = join(work, 'old.exopack');
    const inputs = [{ key: 'a.bin', type: 'binary', bytes: material(1000, 5) }];

    await writeAssetPack(previous, inputs, { domain: 'old-domain', encryption: encryption() });
    const domainPath = join(work, 'new-domain.exopack');
    const changedDomain = await writeAssetPack(domainPath, inputs, { previous, domain: 'new-domain', encryption: encryption() });

    expect(changedDomain.reusedBlocks).toBe(0);
    expect(await (await openRuntime(await fileBytes(domainPath))).read('a.bin')).toEqual(inputs[0]!.bytes);
    const nextKey = Uint8Array.from(randomBytes(32));
    const nextSequence = await fixtureNonces(join(work, 'rotated-ledger'), nextKey);
    const rotatedPath = join(work, 'rotated.exopack');
    const rotated = await writeAssetPack(rotatedPath, inputs, {
      previous,
      domain: 'old-domain',
      encryption: { keyId: 'content-2', key: nextKey, nonces: nextSequence },
    });
    const rotatedKey = await crypto.subtle.importKey('raw', nextKey, 'AES-GCM', false, ['decrypt']);

    expect(rotated.reusedBlocks).toBe(0);
    expect(await (await openRuntime(await fileBytes(rotatedPath), { keyProvider: async () => rotatedKey })).read('a.bin')).toEqual(
      inputs[0]!.bytes,
    );
  });
});
