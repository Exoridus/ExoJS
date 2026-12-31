import { array, fail, GLTF_LIMITS, type GltfRecord, type GltfSource, integer, isGltfArrayBuffer, record, string } from './gltfData';

export interface GltfContainer {
  readonly json: GltfRecord;
  readonly binary: ArrayBuffer | undefined;
  readonly suppliedBuffers: ReadonlyArray<ArrayBuffer | undefined>;
}

const jsonMagic = 0x4e4f534a;
const binaryMagic = 0x004e4942;

const decodeJson = (bytes: Uint8Array): GltfRecord => {
  if (bytes.byteLength > GLTF_LIMITS.sourceBytes) {
    return fail('$', 'JSON source exceeds the source byte budget.', 'limit');
  }

  let text: string;
  let value: unknown;

  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    value = JSON.parse(text);
  } catch {
    return fail('$', 'invalid UTF-8 JSON.');
  }

  return record(value, '$');
};

/** Representation validation only; no fetching or native resource allocation. */
export const readGltfContainer = (source: GltfSource): GltfContainer => {
  if (!isGltfArrayBuffer(source)) {
    const direct = record(source, '$source');
    const supplied = array(direct.buffers, '$source.buffers', GLTF_LIMITS.buffers, true);

    for (const [index, buffer] of supplied.entries()) {
      if (buffer !== undefined && !isGltfArrayBuffer(buffer)) {
        fail(`$source.buffers[${index}]`, 'expected ArrayBuffer.');
      }
    }

    return { json: record(direct.json, '$'), binary: undefined, suppliedBuffers: supplied as ReadonlyArray<ArrayBuffer | undefined> };
  }

  if (source.byteLength > GLTF_LIMITS.bufferBytes + GLTF_LIMITS.sourceBytes) {
    return fail('$', 'source exceeds the total byte budget.', 'limit');
  }

  const bytes = new Uint8Array(source);
  const view = new DataView(source);

  if (source.byteLength < 4 || view.getUint32(0, true) !== 0x46546c67) {
    return { json: decodeJson(bytes), binary: undefined, suppliedBuffers: [] };
  }

  if (source.byteLength < 20 || view.getUint32(4, true) !== 2 || view.getUint32(8, true) !== source.byteLength) {
    return fail('$glb.header', 'expected a complete GLB 2 container with an exact total length.');
  }

  return readGlb(source, bytes, view);
};

const readGlb = (source: ArrayBuffer, bytes: Uint8Array, view: DataView): GltfContainer => {
  let offset = 12;
  let chunk = 0;
  let json: GltfRecord | undefined;
  let binary: ArrayBuffer | undefined;

  while (offset < source.byteLength) {
    if (source.byteLength - offset < 8) {
      return fail('$glb.chunks', 'truncated chunk header.');
    }

    const length = view.getUint32(offset, true);
    const type = view.getUint32(offset + 4, true);
    offset += 8;

    if (length % 4 !== 0 || length > source.byteLength - offset) {
      return fail(`$glb.chunks[${chunk}]`, 'unaligned or truncated chunk.');
    }

    if (chunk === 0 && type !== jsonMagic) {
      return fail('$glb.chunks[0]', 'the first chunk must contain JSON.');
    }

    if (type === jsonMagic) {
      if (chunk !== 0 || json !== undefined) {
        return fail('$glb.chunks', 'duplicate or misplaced JSON chunk.');
      }

      json = decodeJson(bytes.subarray(offset, offset + length));
    } else if (type === binaryMagic) {
      if (chunk !== 1 || binary !== undefined) {
        return fail('$glb.chunks', 'the optional BIN chunk must occur once, immediately after JSON.');
      }

      binary = source.slice(offset, offset + length);
    }

    // Unknown chunks are deliberately ignored, as required by GLB 2.
    offset += length;
    chunk++;
  }

  if (json === undefined) {
    return fail('$glb', 'missing JSON chunk.');
  }

  return { json, binary, suppliedBuffers: [] };
};

export interface GltfDataUri {
  readonly mimeType: string;
  readonly bytes: ArrayBuffer;
}

/** Strict base64 data URI decoding, bounded before allocating its decoded representation. */
export const readGltfDataUri = (source: string, path: string, maximum = GLTF_LIMITS.bufferBytes): GltfDataUri => {
  const comma = source.indexOf(',');

  if (!source.startsWith('data:') || comma === -1 || !source.slice(5, comma).toLowerCase().endsWith(';base64')) {
    return fail(path, 'expected a base64 data URI.');
  }

  const mimeType = source.slice(5, comma - 7).toLowerCase();
  const encoded = source.slice(comma + 1);

  if (encoded.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/u.test(encoded)) {
    return fail(path, 'invalid base64 data URI.');
  }

  let padding = 0;

  if (encoded.endsWith('=')) {
    padding = encoded.endsWith('==') ? 2 : 1;
  }

  const length = (encoded.length / 4) * 3 - padding;

  if (length > maximum) {
    return fail(path, 'data URI exceeds the byte budget.', 'limit');
  }

  const decoded = atob(encoded);
  const bytes = new Uint8Array(length);

  for (let index = 0; index < length; index++) {
    bytes[index] = decoded.charCodeAt(index);
  }

  return { mimeType, bytes: bytes.buffer };
};

export const readBufferLength = (buffer: GltfRecord, path: string): number =>
  integer(buffer.byteLength, `${path}.byteLength`, 1, GLTF_LIMITS.bufferBytes);

export const readUri = (value: unknown, path: string): string => {
  const uri = string(value, path, GLTF_LIMITS.sourceBytes);

  if (uri.length === 0 || /^(?:javascript|file):/iu.test(uri)) {
    return fail(path, 'unsupported resource URI scheme.', 'unsupported');
  }

  return uri;
};
