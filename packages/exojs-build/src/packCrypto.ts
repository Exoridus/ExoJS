import { webcrypto } from 'node:crypto';

import { type AssetPackBlock, invalidPackStringCharacters, packHash } from './assetPackFormat.js';

export interface AssetPackVerificationOptions {
  readonly trustedKeys?: ReadonlyMap<string, webcrypto.CryptoKey>;
  readonly requireSignature?: boolean;
  readonly keyProvider?: (keyId: string, domain: string) => Promise<webcrypto.CryptoKey>;
  readonly maxIndexBytes?: number;
  readonly maxReadBytes?: number;
}

export interface AssetPackSigning {
  readonly keyId: string;
  readonly key: webcrypto.CryptoKey;
}

export const packBlockAad = (
  domain: string,
  keyId: string,
  codec: string,
  decodedSize: number,
  contentHash: string,
): Uint8Array<ArrayBuffer> =>
  new TextEncoder().encode(JSON.stringify(['ExoPack/block', 1, domain, keyId, codec, decodedSize, contentHash]));

export const packSignatureInput = (header: Uint8Array, index: Uint8Array): Uint8Array<ArrayBuffer> => {
  const prefix = new TextEncoder().encode('ExoPack/index/v1\0');
  const bytes = new Uint8Array(prefix.length + header.length + index.length);

  bytes.set(prefix);
  bytes.set(header, prefix.length);
  bytes.set(index, prefix.length + header.length);

  return bytes;
};

export const packSignatureEnvelope = (keyId: string, signature: Uint8Array): Uint8Array<ArrayBuffer> => {
  if (keyId.length === 0 || keyId.length > 128 || invalidPackStringCharacters(keyId) || signature.length !== 64) {
    throw new Error('Invalid ExoPack signing key id or Ed25519 signature length');
  }

  return new TextEncoder().encode(JSON.stringify({ algorithm: 'Ed25519', keyId, signature: Buffer.from(signature).toString('hex') }));
};

export const signPackIndex = async (header: Uint8Array, index: Uint8Array, signing: AssetPackSigning): Promise<Uint8Array<ArrayBuffer>> => {
  if (signing.key.algorithm.name !== 'Ed25519' || signing.key.type !== 'private') {
    throw new Error('ExoPack signing requires an Ed25519 private key');
  }

  const signature = new Uint8Array(await webcrypto.subtle.sign('Ed25519', signing.key, packSignatureInput(header, index)));

  return packSignatureEnvelope(signing.keyId, signature);
};

export const verifyPackIndex = async (
  header: Uint8Array,
  index: Uint8Array,
  envelope: Uint8Array,
  policy: AssetPackVerificationOptions,
): Promise<void> => {
  if (envelope.length === 0) {
    if (policy.requireSignature === true) {
      throw new Error('ExoPack signature is required');
    }

    return;
  }

  const parsed: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(envelope));

  if (typeof parsed !== 'object' || parsed === null) {
    throw new Error('Invalid ExoPack signature envelope');
  }

  const { algorithm, keyId, signature } = parsed as Record<string, unknown>;

  if (
    algorithm !== 'Ed25519' ||
    typeof keyId !== 'string' ||
    keyId.length === 0 ||
    keyId.length > 128 ||
    invalidPackStringCharacters(keyId) ||
    typeof signature !== 'string' ||
    !/^[\da-f]{128}$/u.test(signature)
  ) {
    throw new Error('Unsupported or malformed ExoPack signature');
  }

  const key = policy.trustedKeys?.get(keyId);

  if (
    key?.algorithm.name !== 'Ed25519' ||
    key.type !== 'public' ||
    !(await webcrypto.subtle.verify('Ed25519', key, Buffer.from(signature, 'hex'), packSignatureInput(header, index)))
  ) {
    throw new Error('ExoPack signature authentication failed or key is untrusted');
  }
};

export const decryptStoredPackBlock = async (
  bytes: Uint8Array<ArrayBuffer>,
  block: AssetPackBlock,
  domain: string,
  policy: AssetPackVerificationOptions,
): Promise<Uint8Array<ArrayBuffer>> => {
  if (packHash(bytes) !== block.hash || bytes.length !== block.storedSize) {
    throw new Error('ExoPack stored block integrity failure');
  }

  if (block.keyId === undefined || block.nonce === undefined) {
    return bytes;
  }

  if (policy.keyProvider === undefined) {
    throw new Error(`ExoPack key provider required for ${JSON.stringify(block.keyId)}`);
  }

  const key = await policy.keyProvider(block.keyId, domain);

  if (key.algorithm.name !== 'AES-GCM' || (key.algorithm as webcrypto.AesKeyAlgorithm).length !== 256) {
    throw new Error('ExoPack requires an AES-256-GCM key');
  }

  return new Uint8Array(
    await webcrypto.subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: block.nonce,
        additionalData: packBlockAad(domain, block.keyId, block.codec, block.decodedSize, block.contentHash),
        tagLength: 128,
      },
      key,
      bytes,
    ),
  );
};
