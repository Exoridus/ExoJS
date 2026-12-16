// @vitest-environment node
import { webcrypto } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import {
  type AssetPackBuildOptions,
  type AssetPackBuildResult,
  type AssetPackEncryption,
  type AssetPackInput,
  writeAssetPack,
} from '../src/assetPack';
import { AssetPackFile } from '../src/AssetPackFile';
import { decodeAssetPackHeader, encodeAssetPackHeader, packHash } from '../src/assetPackFormat';
import { type AssetPackVerificationOptions } from '../src/packCrypto';

let work: string;

beforeEach(async () => {
  work = await mkdtemp(join(tmpdir(), 'exopack-block-reuse-'));
});

afterEach(async () => {
  await rm(work, { recursive: true, force: true });
});

// Every fixture uses a fresh test-only key and shares one process-local sequence
// across all incremental builds using that key.
// Production keys require the durable AssetPackNonceSequence contract.
const nonceSequence = () => {
  let counter = 0;

  return {
    next: vi.fn(async () => {
      const bytes = new Uint8Array(12);
      new DataView(bytes.buffer).setUint32(8, ++counter);

      return bytes;
    }),
  };
};

const protection = async (enabled: boolean) => {
  const nonces = nonceSequence();

  if (!enabled) {
    return { options: {} as AssetPackBuildOptions, verification: {} as AssetPackVerificationOptions, nonces };
  }

  const pair = await webcrypto.subtle.generateKey('Ed25519', true, ['sign', 'verify']);

  if (!('privateKey' in pair)) {
    throw new Error('The Ed25519 fixture requires an asymmetric key pair.');
  }

  const raw = webcrypto.getRandomValues(new Uint8Array(32));
  const key = await webcrypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['decrypt']);
  const verification: AssetPackVerificationOptions = {
    requireSignature: true,
    trustedKeys: new Map([['publisher', pair.publicKey]]),
    keyProvider: async () => key,
  };
  const options: AssetPackBuildOptions = {
    domain: 'block-reuse',
    signing: { keyId: 'publisher', key: pair.privateKey },
    encryption: { keyId: 'content-v1', key: raw, nonces },
    verification,
  };

  return { options, verification, nonces };
};

const inputs = (bytes: Uint8Array, shared: boolean): AssetPackInput[] => [
  ...(shared ? [{ key: 'a-small.bin', type: 'binary', bytes: new Uint8Array(9).fill(11) }] : []),
  { key: 'b-large.bin', type: 'binary', bytes },
  ...(shared ? [{ key: 'c-small.bin', type: 'binary', bytes: new Uint8Array(7).fill(29) }] : []),
];

const assertPayload = async (
  pack: AssetPackBuildResult,
  expected: Uint8Array,
  verification: AssetPackVerificationOptions,
  shared = false,
): Promise<void> => {
  const reader = new AssetPackFile(pack.path, verification);

  try {
    expect(await reader.read('b-large.bin')).toEqual(expected);

    if (shared) {
      expect(await reader.read('a-small.bin')).toEqual(new Uint8Array(9).fill(11));
      expect(await reader.read('c-small.bin')).toEqual(new Uint8Array(7).fill(29));
    }
  } finally {
    await reader.close();
  }
};

describe.each([false, true])('ExoPack unchanged blocks inside a modified asset (signed/encrypted=%s)', encrypted => {
  test.each(['patch', 'compact'] as const)('one changed byte writes one block in %s layout', async layout => {
    const { options, verification, nonces } = await protection(encrypted);
    const original = Uint8Array.from({ length: 256 }, (_, index) => index);
    const changed = original.slice();
    changed[80] ^= 127;
    const initial = await writeAssetPack(join(work, 'initial.exopack'), inputs(original, false), {
      ...options,
      blockSize: 64,
      alignment: 256,
      compression: 'none',
      layout: 'patch',
    });
    const beforeNonces = nonces.next.mock.calls.length;
    const updated = await writeAssetPack(join(work, 'updated.exopack'), inputs(changed, false), {
      ...options,
      blockSize: 64,
      alignment: layout === 'patch' ? 256 : 8,
      compression: 'none',
      layout,
      previous: initial.path,
    });

    expect(updated.reusedBlocks).toBe(3);
    expect(updated.writtenBlocks).toBe(1);
    expect(updated.blocks).toBe(4);
    expect(nonces.next.mock.calls.length - beforeNonces).toBe(encrypted ? 1 : 0);

    for (const [index, old] of initial.manifest.blocks.entries()) {
      const reused = updated.manifest.blocks.find(block => block.hash === old.hash);

      if (index === 1) {
        expect(reused).toBeUndefined();
      } else {
        expect(reused).toBeDefined();
        expect(reused?.nonce).toEqual(old.nonce);
        expect(reused?.contentHash).toBe(old.contentHash);

        if (layout === 'patch') {
          expect(reused?.offset).toBe(old.offset);
        } else {
          expect(reused?.offset).not.toBe(old.offset);
        }
      }
    }

    await assertPayload(updated, changed, verification);
  });

  test('preserves shared leading/trailing blocks and the original interior boundaries', async () => {
    const { options, verification, nonces } = await protection(encrypted);
    const original = Uint8Array.from({ length: 256 }, (_, index) => index);
    const changed = original.slice();
    changed[80] ^= 127;
    const settings = { ...options, blockSize: 64, alignment: 8, compression: 'none' as const, layout: 'patch' as const };
    const initial = await writeAssetPack(join(work, 'initial.exopack'), inputs(original, true), settings);
    const beforeNonces = nonces.next.mock.calls.length;
    const updated = await writeAssetPack(join(work, 'updated.exopack'), inputs(changed, true), { ...settings, previous: initial.path });

    expect(initial.blocks).toBe(5);
    expect(updated.reusedBlocks).toBe(4);
    expect(updated.writtenBlocks).toBe(1);
    expect(nonces.next.mock.calls.length - beforeNonces).toBe(encrypted ? 1 : 0);

    for (const [index, old] of initial.manifest.blocks.entries()) {
      if (index !== 1) {
        expect(updated.manifest.blocks.find(block => block.hash === old.hash)?.offset).toBe(old.offset);
      }
    }

    await assertPayload(updated, changed, verification, true);
  });

  test.each([false, true])('auto replaces expanded forced-deflate blocks (changed asset=%s)', async changedAsset => {
    const { options, verification } = await protection(encrypted);
    const original = Uint8Array.from({ length: 256 }, (_, index) => index);
    const changed = original.slice();

    if (changedAsset) {
      changed[80] ^= 127;
    }

    const initial = await writeAssetPack(join(work, 'initial.exopack'), inputs(original, false), {
      ...options,
      blockSize: 64,
      compression: 'deflate-raw',
    });
    const tagSize = encrypted ? 16 : 0;

    expect(initial.manifest.blocks.every(block => block.storedSize - tagSize >= block.decodedSize)).toBe(true);

    const updated = await writeAssetPack(join(work, 'updated.exopack'), inputs(changed, false), {
      ...options,
      blockSize: 64,
      compression: 'auto',
      previous: initial.path,
    });

    expect(updated.reusedBlocks).toBe(0);
    expect(updated.manifest.blocks.every(block => block.codec === 'none')).toBe(true);
    await assertPayload(updated, changed, verification);
  });
});

describe('ExoPack block reuse policy boundaries', () => {
  test('auto retains beneficial deflate when only the AES-GCM tag makes the stored block larger', async () => {
    const { options, verification, nonces } = await protection(true);
    const original = new Uint8Array(8).fill(1);
    const initial = await writeAssetPack(join(work, 'initial.exopack'), inputs(original, false), {
      ...options,
      blockSize: 8,
      compression: 'deflate-raw',
    });

    expect(initial.manifest.blocks[0]?.storedSize).toBeGreaterThan(original.length);
    expect(initial.manifest.blocks[0]!.storedSize - 16).toBeLessThan(original.length);
    const beforeNonces = nonces.next.mock.calls.length;
    const updated = await writeAssetPack(join(work, 'updated.exopack'), inputs(original, false), {
      ...options,
      blockSize: 8,
      compression: 'auto',
      previous: initial.path,
    });

    expect(updated.reusedBlocks).toBe(1);
    expect(updated.writtenBlocks).toBe(0);
    expect(nonces.next.mock.calls.length).toBe(beforeNonces);
    expect(updated.manifest.blocks[0]?.codec).toBe('deflate-raw');
    await assertPayload(updated, original, verification);
  });

  test.each([
    ['none', 'deflate-raw'],
    ['deflate-raw', 'none'],
  ] as const)('explicit recompression from %s to %s invalidates old representations', async (before, after) => {
    const original = Uint8Array.from({ length: 256 }, (_, index) => index);
    const changed = original.slice();
    changed[80] ^= 127;
    const initial = await writeAssetPack(join(work, 'initial.exopack'), inputs(original, false), { blockSize: 64, compression: before });
    const updated = await writeAssetPack(join(work, 'updated.exopack'), inputs(changed, false), {
      blockSize: 64,
      compression: after,
      previous: initial.path,
    });

    expect(updated.reusedBlocks).toBe(0);
    expect(updated.manifest.blocks.every(block => block.codec === after)).toBe(true);
    await assertPayload(updated, changed, {});
  });

  test('a smaller decoded-block limit does not reuse oversized previous blocks', async () => {
    const original = Uint8Array.from({ length: 256 }, (_, index) => index);
    const changed = original.slice();
    changed[80] ^= 127;
    const initial = await writeAssetPack(join(work, 'initial.exopack'), inputs(original, false), { blockSize: 64, compression: 'none' });
    const updated = await writeAssetPack(join(work, 'updated.exopack'), inputs(changed, false), {
      blockSize: 32,
      compression: 'none',
      previous: initial.path,
    });

    expect(updated.reusedBlocks).toBe(0);
    expect(updated.blocks).toBe(8);
    expect(updated.manifest.blocks.every(block => block.decodedSize <= 32)).toBe(true);
    await assertPayload(updated, changed, {});
  });

  test.each(['key', 'domain'] as const)('%s rotation cannot reuse old ciphertext', async rotation => {
    const { options, verification } = await protection(true);
    const original = Uint8Array.from({ length: 256 }, (_, index) => index);
    const changed = original.slice();
    changed[80] ^= 127;
    const settings = { ...options, blockSize: 64, alignment: 8, compression: 'none' as const, layout: 'patch' as const };
    const initial = await writeAssetPack(join(work, 'initial.exopack'), inputs(original, false), settings);
    const encryption: AssetPackEncryption =
      rotation === 'key' ? { keyId: 'content-v2', key: new Uint8Array(32).fill(37), nonces: nonceSequence() } : options.encryption!;
    const updated = await writeAssetPack(join(work, 'updated.exopack'), inputs(changed, false), {
      ...settings,
      encryption,
      domain: rotation === 'domain' ? 'rotated-domain' : (options.domain ?? 'default'),
      previous: initial.path,
    });
    const key = await webcrypto.subtle.importKey('raw', new Uint8Array(encryption.key), 'AES-GCM', false, ['decrypt']);

    expect(updated.reusedBlocks).toBe(0);
    expect(updated.manifest.blocks.every(block => !initial.manifest.blocks.some(old => old.hash === block.hash))).toBe(true);
    await assertPayload(updated, changed, { ...verification, keyProvider: async () => key });
  });

  test('a changed actual key under the same key id fails instead of trusting the old ciphertext', async () => {
    const { options } = await protection(true);
    const original = Uint8Array.from({ length: 256 }, (_, index) => index);
    const changed = original.slice();
    changed[80] ^= 127;
    const settings = { ...options, blockSize: 64, compression: 'none' as const };
    const initial = await writeAssetPack(join(work, 'initial.exopack'), inputs(original, false), settings);

    await expect(
      writeAssetPack(join(work, 'updated.exopack'), inputs(changed, false), {
        ...settings,
        encryption: { ...options.encryption!, key: new Uint8Array(32).fill(37), nonces: nonceSequence() },
        previous: initial.path,
      }),
    ).rejects.toThrow();
    expect(await readdir(work)).toEqual(['initial.exopack']);
  });
});

test('whole-asset reuse verifies the asset digest before replacing the output', async () => {
  const initial = await writeAssetPack(
    join(work, 'initial.exopack'),
    [{ key: 'b-large.bin', type: 'binary', bytes: new Uint8Array(64).fill(1) }],
    { compression: 'none' },
  );
  const forged = await readFile(initial.path);
  const header = decodeAssetPackHeader(forged.subarray(0, 160), forged.length);
  const claimed = new Uint8Array(64).fill(2);
  forged.set(Buffer.from(packHash(claimed), 'hex'), header.indexOffset + 64 + 48);
  forged.set(
    encodeAssetPackHeader({ ...header, indexHash: packHash(forged.subarray(header.indexOffset, header.indexOffset + header.indexLength)) }),
    0,
  );
  await writeFile(initial.path, forged);
  const output = join(work, 'output.exopack');
  const retained = new Uint8Array([9, 8, 7]);
  await writeFile(output, retained);

  await expect(writeAssetPack(output, inputs(claimed, false), { previous: initial.path, compression: 'none' })).rejects.toThrow(
    /previous asset.*integrity/iu,
  );
  expect(new Uint8Array(await readFile(output))).toEqual(retained);
  expect((await readdir(work)).sort()).toEqual(['initial.exopack', 'output.exopack']);
});
