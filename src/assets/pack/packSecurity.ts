import { AssetPackError } from './AssetPackError';
import { invalidPackStringCharacters } from './packFormat';

/** Metadata authenticated independently of a block's physical location. */
export interface PackBlockAuthentication {
  readonly domain: string;
  readonly keyId: string;
  readonly codec: string;
  readonly decodedSize: number;
  readonly contentHash: string;
}

/** AES-GCM metadata for one independently decryptable block. */
export interface PackBlockEncryption extends PackBlockAuthentication {
  readonly nonce: Uint8Array<ArrayBuffer>;
}

/** Keys provisioned by the application, never by an untrusted container. */
export interface PackSignaturePolicy {
  readonly trustedKeys?: ReadonlyMap<string, CryptoKey>;
  readonly requireSignature?: boolean;
}

/** Resolve a content key without placing secret key material in the container. */
export type AssetPackKeyProvider = (keyId: string, domain: string, signal?: AbortSignal) => Promise<CryptoKey>;

const SHA256_HEX = /^[\da-f]{64}$/;
const SIGNATURE_HEX = /^[\da-f]{128}$/;

const subtleCrypto = (): SubtleCrypto => {
  const subtle = typeof crypto === 'undefined' ? undefined : (crypto.subtle as SubtleCrypto | undefined);

  if (subtle === undefined) {
    throw new AssetPackError('unsupported', 'Integrity verification requires WebCrypto in a secure context.');
  }

  return subtle;
};

const hexBytes = (hex: string): Uint8Array<ArrayBuffer> => {
  const bytes = new Uint8Array(hex.length / 2);

  for (let index = 0; index < bytes.length; index++) {
    bytes[index] = Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16);
  }

  return bytes;
};

/** SHA-256 of exactly this view, excluding adjacent bytes in its backing buffer. */
export const hashPackBytes = async (bytes: Uint8Array<ArrayBuffer>): Promise<string> => {
  const digest = new Uint8Array(await subtleCrypto().digest('SHA-256', bytes));

  let hex = '';

  for (const byte of digest) {
    hex += byte.toString(16).padStart(2, '0');
  }

  return hex;
};

/** Verify received or cached bytes before decoding them. */
export const verifyPackHash = async (bytes: Uint8Array<ArrayBuffer>, expected: string): Promise<void> => {
  if (!SHA256_HEX.test(expected)) {
    throw new AssetPackError('format', 'The expected SHA-256 digest is malformed.');
  }

  if ((await hashPackBytes(bytes)) !== expected) {
    throw new AssetPackError('integrity', 'The acquired bytes do not match their SHA-256 digest.');
  }
};

/** The version 1 AAD encoding is specified independently from physical block placement. */
export const encodePackBlockAad = (metadata: PackBlockAuthentication): Uint8Array<ArrayBuffer> => {
  if (
    typeof metadata.domain !== 'string' ||
    typeof metadata.keyId !== 'string' ||
    metadata.keyId.length === 0 ||
    (metadata.codec !== 'none' && metadata.codec !== 'deflate-raw') ||
    !Number.isSafeInteger(metadata.decodedSize) ||
    metadata.decodedSize < 0 ||
    !SHA256_HEX.test(metadata.contentHash)
  ) {
    throw new AssetPackError('format', 'The block authentication metadata is malformed.');
  }

  return new TextEncoder().encode(
    JSON.stringify(['ExoPack/block', 1, metadata.domain, metadata.keyId, metadata.codec, metadata.decodedSize, metadata.contentHash]),
  );
};

/** Return plaintext only after the complete GCM tag has been authenticated. */
export const decryptPackBlock = async (
  bytes: Uint8Array<ArrayBuffer>,
  metadata: PackBlockEncryption,
  key: CryptoKey,
): Promise<Uint8Array<ArrayBuffer>> => {
  if (metadata.nonce.byteLength !== 12 || bytes.byteLength < 16) {
    throw new AssetPackError('format', 'AES-GCM blocks require a 12-byte nonce and a 16-byte authentication tag.');
  }

  if (
    key.type !== 'secret' ||
    key.algorithm.name !== 'AES-GCM' ||
    (key.algorithm as AesKeyAlgorithm).length !== 256 ||
    !key.usages.includes('decrypt')
  ) {
    throw new AssetPackError('authentication', 'The key provider did not return an AES-256-GCM decryption key.');
  }

  const additionalData = encodePackBlockAad(metadata);

  try {
    return new Uint8Array(
      await subtleCrypto().decrypt({ name: 'AES-GCM', iv: metadata.nonce, additionalData, tagLength: 128 }, key, bytes),
    );
  } catch (error) {
    if (error instanceof AssetPackError) {
      throw error;
    }

    throw new AssetPackError('authentication', 'Block authentication failed.', { cause: error });
  }
};

const signatureEnvelope = (envelopeBytes: Uint8Array<ArrayBuffer>): { keyId: string; signature: string } => {
  let envelope: unknown;

  try {
    envelope = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(envelopeBytes));
  } catch (error) {
    throw new AssetPackError('format', 'The signature envelope is not valid UTF-8 JSON.', { cause: error });
  }

  if (typeof envelope !== 'object' || envelope === null || Array.isArray(envelope)) {
    throw new AssetPackError('format', 'The signature envelope is not an object.');
  }

  const record = envelope as Record<string, unknown>;

  if (record.algorithm !== 'Ed25519') {
    throw new AssetPackError('unsupported', 'The signature algorithm is unsupported.');
  }

  if (
    typeof record.keyId !== 'string' ||
    record.keyId.length === 0 ||
    record.keyId.length > 128 ||
    invalidPackStringCharacters(record.keyId) ||
    typeof record.signature !== 'string' ||
    !SIGNATURE_HEX.test(record.signature)
  ) {
    throw new AssetPackError('format', 'The signature key identifier or signature bytes are malformed.');
  }

  return { keyId: record.keyId, signature: record.signature };
};

/** Authenticate the fixed header and exact index bytes before parsing the index. */
export const verifyPackSignature = async (
  header: Uint8Array<ArrayBuffer>,
  index: Uint8Array<ArrayBuffer>,
  envelopeBytes: Uint8Array<ArrayBuffer>,
  policy: PackSignaturePolicy = {},
): Promise<void> => {
  if (header.byteLength !== 160 || envelopeBytes.byteLength > 4096) {
    throw new AssetPackError('format', 'The signature header or envelope has an invalid size.');
  }

  const signed = (new DataView(header.buffer, header.byteOffset, header.byteLength).getUint32(16, true) & 1) !== 0;

  if (signed !== (envelopeBytes.byteLength !== 0)) {
    throw new AssetPackError('format', 'The signature envelope contradicts the header feature flags.');
  }

  if (!signed) {
    if (policy.requireSignature === true) {
      throw new AssetPackError('authentication', 'The application requires a signed content index.');
    }

    return;
  }

  const record = signatureEnvelope(envelopeBytes);
  const key = policy.trustedKeys?.get(record.keyId);

  if (key?.type !== 'public' || key.algorithm.name !== 'Ed25519' || !key.usages.includes('verify')) {
    throw new AssetPackError('authentication', 'The signature has no matching trusted Ed25519 verification key.');
  }

  const prefix = new TextEncoder().encode('ExoPack/index/v1\0');
  const message = new Uint8Array(prefix.byteLength + header.byteLength + index.byteLength);

  message.set(prefix);
  message.set(header, prefix.byteLength);
  message.set(index, prefix.byteLength + header.byteLength);

  let valid: boolean;

  try {
    valid = await subtleCrypto().verify('Ed25519', key, hexBytes(record.signature), message);
  } catch (error) {
    if (error instanceof AssetPackError) {
      throw error;
    }

    throw new AssetPackError('authentication', 'Index signature verification failed.', { cause: error });
  }

  if (!valid) {
    throw new AssetPackError('authentication', 'The index signature is invalid.');
  }
};
