import { parseFbxAscii } from './fbxAscii';
import type { FbxDocument, FbxParseOptions } from './fbxAst';
import { hasFbxBinaryMagic, parseFbxBinary, parseFbxBinaryStructure } from './fbxBinary';
import { failFbx } from './fbxLimits';

/**
 * Internal 8-byte magic header for ExoJS cooked spatial model payloads (`EXOSPM\0\0`).
 * Kept internal rather than exposed as a public FBX-specific container format.
 * @internal
 */
export const COOKED_SPATIAL_MODEL_MAGIC = new Uint8Array([0x45, 0x58, 0x4f, 0x53, 0x50, 0x4d, 0x00, 0x00]);

export type FbxInputKind = 'binary' | 'ascii' | 'cooked' | 'unknown';

export const toUint8Array = (input: ArrayBuffer | Uint8Array): Uint8Array => (input instanceof Uint8Array ? input : new Uint8Array(input));

/** @internal */
export const isCookedSpatialModel = (input: ArrayBuffer | Uint8Array): boolean => {
  const bytes = toUint8Array(input);

  if (bytes.byteLength < COOKED_SPATIAL_MODEL_MAGIC.byteLength) {
    return false;
  }

  for (let i = 0; i < COOKED_SPATIAL_MODEL_MAGIC.byteLength; i++) {
    if (bytes[i] !== COOKED_SPATIAL_MODEL_MAGIC[i]) {
      return false;
    }
  }

  return true;
};

const isAsciiLeadByte = (byte: number): boolean =>
  byte === 0x3b || (byte >= 0x41 && byte <= 0x5a) || (byte >= 0x61 && byte <= 0x7a) || byte === 0x5f;

export const detectFbxFormat = (input: ArrayBuffer | Uint8Array): FbxInputKind => {
  const bytes = toUint8Array(input);

  if (isCookedSpatialModel(bytes)) {
    return 'cooked';
  }

  if (hasFbxBinaryMagic(bytes)) {
    return 'binary';
  }

  if (bytes.byteLength === 0) {
    return 'unknown';
  }

  // Check if leading non-whitespace bytes look like ASCII FBX (comment ';' or identifier).
  let offset = bytes.byteLength >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 3 : 0;

  while (offset < bytes.byteLength && offset < 256) {
    const byte = bytes[offset] ?? 0;

    if (byte === 0x20 || byte === 0x09 || byte === 0x0a || byte === 0x0d) {
      offset++;
      continue;
    }

    return isAsciiLeadByte(byte) ? 'ascii' : 'unknown';
  }

  return 'unknown';
};

/**
 * Synchronously parse FBX 7.4 binary or ASCII node structure without inflating
 * compressed binary arrays. Safe for synchronous typed-import analysis and
 * build-time dependency inspection.
 */
export const parseFbxStructure = (input: ArrayBuffer | Uint8Array, options: FbxParseOptions = {}): FbxDocument => {
  const bytes = toUint8Array(input);
  const kind = detectFbxFormat(bytes);

  if (kind === 'binary') {
    return parseFbxBinaryStructure(bytes, options);
  }

  if (kind === 'ascii') {
    return parseFbxAscii(bytes, options);
  }

  return failFbx('$source', 'input is neither a valid FBX 7.4 binary nor ASCII file.');
};

/**
 * Parse an FBX 7.4 binary or ASCII document, inflating all compressed arrays
 * using the native `DecompressionStream` (`Codec.decompress`).
 */
export const parseFbxDocument = async (input: ArrayBuffer | Uint8Array, options: FbxParseOptions = {}): Promise<FbxDocument> => {
  const bytes = toUint8Array(input);
  const kind = detectFbxFormat(bytes);

  if (kind === 'binary') {
    return parseFbxBinary(bytes, options);
  }

  if (kind === 'ascii') {
    return parseFbxAscii(bytes, options);
  }

  return failFbx('$source', 'input is neither a valid FBX 7.4 binary nor ASCII file.');
};
