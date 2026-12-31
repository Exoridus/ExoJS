// @vitest-environment node
import { createCipheriv, createHash, generateKeyPairSync, sign, webcrypto } from 'node:crypto';

import {
  decryptPackBlock,
  encodePackBlockAad,
  hashPackBytes,
  type PackBlockEncryption,
  verifyPackHash,
  verifyPackSignature,
} from '#assets/exopack/packSecurity';

const utf8 = (text: string): Uint8Array<ArrayBuffer> => new TextEncoder().encode(text);
const hex = (text: string): Uint8Array<ArrayBuffer> => new Uint8Array(Buffer.from(text, 'hex'));
const hash = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

beforeEach(() => {
  vi.stubGlobal('crypto', webcrypto);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('ExoPack cryptographic boundaries', () => {
  test('SHA-256 uses only the requested view and checks actual bytes', async () => {
    const bytes = utf8('!abc!').subarray(1, 4);
    const expected = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';

    expect(await hashPackBytes(bytes)).toBe(expected);
    await expect(verifyPackHash(bytes, expected)).resolves.toBeUndefined();
    await expect(verifyPackHash(utf8('abd'), expected)).rejects.toMatchObject({ code: 'integrity' });
    await expect(verifyPackHash(bytes, expected.toUpperCase())).rejects.toMatchObject({ code: 'format' });
  });

  test('integrity is never silently skipped without WebCrypto', async () => {
    vi.stubGlobal('crypto', undefined);

    await expect(hashPackBytes(utf8('asset'))).rejects.toMatchObject({ code: 'unsupported' });
  });

  test('platform AES-256-GCM matches independent known-answer bytes', async () => {
    // McGrew/Viega GCM Test Case 14; retained independently in BoringSSL gcm_tests.txt.
    const key = await crypto.subtle.importKey('raw', new Uint8Array(32), 'AES-GCM', false, ['decrypt']);
    const stored = hex('cea7403d4d606b6e074ec5d3baf39d18d0d1c8a799996bf0265b98b5d48ab919');
    const result = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: new Uint8Array(12), tagLength: 128 }, key, stored);

    expect(new Uint8Array(result)).toEqual(new Uint8Array(16));
    stored[31]! ^= 1;

    await expect(crypto.subtle.decrypt({ name: 'AES-GCM', iv: new Uint8Array(12), tagLength: 128 }, key, stored)).rejects.toBeInstanceOf(
      Error,
    );
  });

  test('platform Ed25519 matches the RFC 8032 empty-message vector', async () => {
    const key = await crypto.subtle.importKey(
      'raw',
      hex('d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a'),
      'Ed25519',
      false,
      ['verify'],
    );
    const signature = hex(
      'e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e065224901555fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b',
    );

    expect(await crypto.subtle.verify('Ed25519', key, signature, new Uint8Array(0))).toBe(true);
    signature[0]! ^= 1;
    expect(await crypto.subtle.verify('Ed25519', key, signature, new Uint8Array(0))).toBe(false);
  });

  test('AAD encoding is unambiguous and follows the published array contract', () => {
    const metadata = { domain: 'game/"one"', keyId: 'release\\2026', codec: 'none', decodedSize: 5, contentHash: '0'.repeat(64) };

    expect(new TextDecoder().decode(encodePackBlockAad(metadata))).toBe(
      '["ExoPack/block",1,"game/\\"one\\"","release\\\\2026","none",5,"0000000000000000000000000000000000000000000000000000000000000000"]',
    );
    expect(() => encodePackBlockAad({ ...metadata, decodedSize: Number.MAX_SAFE_INTEGER + 1 })).toThrow();
    expect(() => encodePackBlockAad({ ...metadata, codec: 'unknown' })).toThrow();
  });

  test('authenticates independently produced ciphertext and rejects cross-context substitution', async () => {
    const plaintext = utf8('Independent Node cipher fixture');
    const material = Uint8Array.from({ length: 32 }, (_value, index) => index);
    const nonce = Uint8Array.from({ length: 12 }, (_value, index) => index + 3);
    const metadata: PackBlockEncryption = {
      domain: 'game/base',
      keyId: 'key-2026',
      codec: 'none',
      decodedSize: plaintext.byteLength,
      contentHash: hash(plaintext),
      nonce,
    };
    const independentlyEncoded = utf8(
      JSON.stringify(['ExoPack/block', 1, 'game/base', 'key-2026', 'none', plaintext.byteLength, hash(plaintext)]),
    );
    const cipher = createCipheriv('aes-256-gcm', material, nonce);

    cipher.setAAD(independentlyEncoded);

    const stored = new Uint8Array(Buffer.concat([cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]));
    const key = await crypto.subtle.importKey('raw', material, 'AES-GCM', false, ['decrypt']);

    expect(await decryptPackBlock(stored, metadata, key)).toEqual(plaintext);

    for (const changed of [
      { domain: 'game/premium' },
      { keyId: 'key-2027' },
      { codec: 'deflate-raw' },
      { decodedSize: plaintext.byteLength + 1 },
      { contentHash: '0'.repeat(64) },
      { nonce: new Uint8Array(12) },
    ]) {
      await expect(decryptPackBlock(stored, { ...metadata, ...changed }, key)).rejects.toMatchObject({ code: 'authentication' });
    }

    const wrong = await crypto.subtle.importKey('raw', new Uint8Array(32), 'AES-GCM', false, ['decrypt']);

    await expect(decryptPackBlock(stored, metadata, wrong)).rejects.toMatchObject({ code: 'authentication' });
    stored[stored.length - 1]! ^= 1;

    await expect(decryptPackBlock(stored, metadata, key)).rejects.toMatchObject({ code: 'authentication' });
  });

  test('rejects unsupported key lengths and incomplete authentication tags', async () => {
    const key = await crypto.subtle.importKey('raw', new Uint8Array(16), 'AES-GCM', false, ['decrypt']);
    const metadata = {
      domain: '',
      keyId: 'test',
      codec: 'none',
      decodedSize: 0,
      contentHash: hash(new Uint8Array(0)),
      nonce: new Uint8Array(12),
    };

    await expect(decryptPackBlock(new Uint8Array(16), metadata, key)).rejects.toMatchObject({ code: 'authentication' });
    await expect(decryptPackBlock(new Uint8Array(15), metadata, key)).rejects.toMatchObject({ code: 'format' });
  });

  test('verifies a Node-signed exact header/index and requires external trust', async () => {
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    const header = new Uint8Array(160);
    const index = utf8('binary index fixture');

    new DataView(header.buffer).setUint32(16, 1, true);

    const signed = Buffer.concat([utf8('ExoPack/index/v1\0'), header, index]);
    const signature = sign(null, signed, privateKey).toString('hex');
    const envelope = utf8(
      JSON.stringify({
        algorithm: 'Ed25519',
        keyId: 'trusted',
        signature,
        publicKey: publicKey.export({ type: 'spki', format: 'der' }).toString('hex'),
      }),
    );
    const key = await crypto.subtle.importKey('spki', new Uint8Array(publicKey.export({ type: 'spki', format: 'der' })), 'Ed25519', false, [
      'verify',
    ]);
    const trustedKeys = new Map([['trusted', key]]);

    await expect(verifyPackSignature(header, index, envelope, { trustedKeys })).resolves.toBeUndefined();
    await expect(verifyPackSignature(header, index, envelope)).rejects.toMatchObject({ code: 'authentication' });

    index[0]! ^= 1;

    await expect(verifyPackSignature(header, index, envelope, { trustedKeys })).rejects.toMatchObject({ code: 'authentication' });

    index[0]! ^= 1;
    header[100]! ^= 1;

    await expect(verifyPackSignature(header, index, envelope, { trustedKeys })).rejects.toMatchObject({ code: 'authentication' });
  });

  test('unsigned policy and contradictory signature feature flags fail closed', async () => {
    const header = new Uint8Array(160);

    await expect(verifyPackSignature(header, new Uint8Array(0), new Uint8Array(0))).resolves.toBeUndefined();
    await expect(verifyPackSignature(header, new Uint8Array(0), new Uint8Array(0), { requireSignature: true })).rejects.toMatchObject({
      code: 'authentication',
    });
    new DataView(header.buffer).setUint32(16, 1, true);
    await expect(verifyPackSignature(header, new Uint8Array(0), new Uint8Array(0))).rejects.toMatchObject({ code: 'format' });
    await expect(verifyPackSignature(header, new Uint8Array(0), new Uint8Array(4097))).rejects.toMatchObject({ code: 'format' });
    await expect(verifyPackSignature(header, new Uint8Array(0), hex('ffff'))).rejects.toMatchObject({ code: 'format' });
  });

  test.each(['k'.repeat(129), 'invalid\0key'])('rejects a malformed signing key identifier before trust lookup', async keyId => {
    const header = new Uint8Array(160);

    new DataView(header.buffer).setUint32(16, 1, true);
    const envelope = utf8(JSON.stringify({ algorithm: 'Ed25519', keyId, signature: '0'.repeat(128) }));

    await expect(verifyPackSignature(header, new Uint8Array(0), envelope)).rejects.toMatchObject({ code: 'format' });
  });
});
