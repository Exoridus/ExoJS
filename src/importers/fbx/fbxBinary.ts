import { Codec } from '#core/Codec';

import {
  type FbxArrayType,
  type FbxCompressedArrayRef,
  type FbxDocument,
  type FbxHeaderProfile,
  type FbxNode,
  type FbxParseOptions,
  type FbxPropertyValue,
  type FbxTypedArray,
  headerProfileForVersion,
} from './fbxAst';
import { checkAbort, failFbx, FBX_LIMITS, FbxDecodeBudget } from './fbxLimits';

/** Standard 23-byte FBX binary magic prefix (`Kaydara FBX Binary  \0\x1a\0`). */
export const FBX_BINARY_MAGIC = new Uint8Array([
  0x4b, 0x61, 0x79, 0x64, 0x61, 0x72, 0x61, 0x20, 0x46, 0x42, 0x58, 0x20, 0x42, 0x69, 0x6e, 0x61, 0x72, 0x79, 0x20, 0x20, 0x00, 0x1a, 0x00,
]);

const FBX_BINARY_HEADER_BYTES = 27;
const textDecoder = new TextDecoder('utf-8', { fatal: false });

const ARRAY_ELEMENT_SIZE: Readonly<Record<FbxArrayType, number>> = {
  b: 1,
  c: 1,
  i: 4,
  f: 4,
  l: 8,
  d: 8,
};

const NODE_OVERHEAD_BYTES = 64;
const SCALAR_PROPERTY_OVERHEAD_BYTES = 48;

export const hasFbxBinaryMagic = (bytes: Uint8Array): boolean => {
  if (bytes.byteLength < FBX_BINARY_MAGIC.byteLength) {
    return false;
  }

  // Bytes 0..21 are "Kaydara FBX Binary  \0\x1a"; byte 22 is endianness (0=LE, 1=BE).
  for (let i = 0; i < 22; i++) {
    if (bytes[i] !== FBX_BINARY_MAGIC[i]) {
      return false;
    }
  }

  return bytes[22] === 0 || bytes[22] === 1;
};

interface BinaryNodeHeader {
  readonly endOffset: number;
  readonly numProperties: number;
  readonly propertyListLen: number;
  readonly nameLen: number;
  readonly headerEnd: number;
  readonly isNull: boolean;
}

const readU64Safe = (view: DataView, offset: number, path: string): number => {
  const value = view.getBigUint64(offset, true);

  if (value > BigInt(Number.MAX_SAFE_INTEGER)) {
    return failFbx(path, '64-bit FBX offset or count exceeds safe integer bounds.', 'limit');
  }

  return Number(value);
};

const readNodeHeader = (view: DataView, offset: number, profile: FbxHeaderProfile, path: string): BinaryNodeHeader => {
  if (offset + profile.headerBytes > view.byteLength) {
    return failFbx(path, 'truncated FBX binary node header.');
  }

  let endOffset: number;
  let numProperties: number;
  let propertyListLen: number;
  let nameLen: number;

  if (profile.is64Bit) {
    endOffset = readU64Safe(view, offset, `${path}.endOffset`);
    numProperties = readU64Safe(view, offset + 8, `${path}.numProperties`);
    propertyListLen = readU64Safe(view, offset + 16, `${path}.propertyListLen`);
    nameLen = view.getUint8(offset + 24);
  } else {
    endOffset = view.getUint32(offset, true);
    numProperties = view.getUint32(offset + 4, true);
    propertyListLen = view.getUint32(offset + 8, true);
    nameLen = view.getUint8(offset + 12);
  }

  const isNull = endOffset === 0 && numProperties === 0 && propertyListLen === 0 && nameLen === 0;

  return {
    endOffset,
    numProperties,
    propertyListLen,
    nameLen,
    headerEnd: offset + profile.headerBytes,
    isNull,
  };
};

const decodeLittleEndianArray = (type: FbxArrayType, bytes: Uint8Array, length: number, path: string): FbxTypedArray => {
  const elemSize = ARRAY_ELEMENT_SIZE[type];
  const expectedBytes = length * elemSize;

  if (bytes.byteLength !== expectedBytes) {
    return failFbx(path, `decoded FBX array byte length (${bytes.byteLength}) does not match declared length (${expectedBytes}).`);
  }

  if (type === 'b' || type === 'c') {
    return new Uint8Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + expectedBytes));
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  if (type === 'i') {
    const out = new Int32Array(length);

    for (let i = 0; i < length; i++) {
      out[i] = view.getInt32(i * 4, true);
    }

    return out;
  }

  if (type === 'f') {
    const out = new Float32Array(length);

    for (let i = 0; i < length; i++) {
      out[i] = view.getFloat32(i * 4, true);
    }

    return out;
  }

  if (type === 'd') {
    const out = new Float64Array(length);

    for (let i = 0; i < length; i++) {
      out[i] = view.getFloat64(i * 8, true);
    }

    return out;
  }

  const out = new BigInt64Array(length);

  for (let i = 0; i < length; i++) {
    out[i] = view.getBigInt64(i * 8, true);
  }

  return out;
};

interface BinaryParseState {
  readonly bytes: Uint8Array;
  readonly view: DataView;
  readonly profile: FbxHeaderProfile;
  readonly budget: FbxDecodeBudget;
  readonly decodeUncompressedArrays: boolean;
  readonly signal: AbortSignal | undefined;
  nodeCount: number;
}

const readFixedScalar = (
  state: BinaryParseState,
  code: number,
  cursor: number,
  propertyEnd: number,
  path: string,
): { readonly property: FbxPropertyValue; readonly nextOffset: number } | undefined => {
  switch (code) {
    case 0x5a: {
      if (cursor + 1 > propertyEnd) {
        return failFbx(path, 'truncated int8 property.');
      }

      state.budget.add(SCALAR_PROPERTY_OVERHEAD_BYTES, path);

      return { property: { kind: 'int8', value: state.view.getInt8(cursor) }, nextOffset: cursor + 1 };
    }

    case 0x59: {
      if (cursor + 2 > propertyEnd) {
        return failFbx(path, 'truncated int16 property.');
      }

      state.budget.add(SCALAR_PROPERTY_OVERHEAD_BYTES, path);

      return { property: { kind: 'int16', value: state.view.getInt16(cursor, true) }, nextOffset: cursor + 2 };
    }

    case 0x43: {
      if (cursor + 1 > propertyEnd) {
        return failFbx(path, 'truncated boolean property.');
      }

      state.budget.add(SCALAR_PROPERTY_OVERHEAD_BYTES, path);
      const rawByte = state.view.getUint8(cursor);

      return { property: { kind: 'bool', value: (rawByte & 1) !== 0, rawByte }, nextOffset: cursor + 1 };
    }

    case 0x49: {
      if (cursor + 4 > propertyEnd) {
        return failFbx(path, 'truncated int32 property.');
      }

      state.budget.add(SCALAR_PROPERTY_OVERHEAD_BYTES, path);

      return { property: { kind: 'int32', value: state.view.getInt32(cursor, true) }, nextOffset: cursor + 4 };
    }

    case 0x46: {
      if (cursor + 4 > propertyEnd) {
        return failFbx(path, 'truncated float32 property.');
      }

      state.budget.add(SCALAR_PROPERTY_OVERHEAD_BYTES, path);

      return { property: { kind: 'float32', value: state.view.getFloat32(cursor, true) }, nextOffset: cursor + 4 };
    }

    case 0x44: {
      if (cursor + 8 > propertyEnd) {
        return failFbx(path, 'truncated float64 property.');
      }

      state.budget.add(SCALAR_PROPERTY_OVERHEAD_BYTES, path);

      return { property: { kind: 'float64', value: state.view.getFloat64(cursor, true) }, nextOffset: cursor + 8 };
    }

    case 0x4c: {
      if (cursor + 8 > propertyEnd) {
        return failFbx(path, 'truncated int64 property.');
      }

      state.budget.add(SCALAR_PROPERTY_OVERHEAD_BYTES, path);

      return { property: { kind: 'int64', value: state.view.getBigInt64(cursor, true) }, nextOffset: cursor + 8 };
    }

    default:
      return undefined;
  }
};

const readBlobProperty = (
  state: BinaryParseState,
  isString: boolean,
  cursor: number,
  propertyEnd: number,
  path: string,
): { readonly property: FbxPropertyValue; readonly nextOffset: number } => {
  if (cursor + 4 > propertyEnd) {
    return failFbx(path, isString ? 'truncated string length.' : 'truncated raw binary length.');
  }

  const length = state.view.getUint32(cursor, true);
  const limit = isString ? FBX_LIMITS.maxStringBytes : FBX_LIMITS.maxImageBytes;

  if (length > limit) {
    return failFbx(path, `payload length (${length}) exceeds limit (${limit}).`, 'limit');
  }

  const start = cursor + 4;
  const end = start + length;

  if (end > propertyEnd) {
    return failFbx(path, isString ? 'truncated string payload.' : 'truncated raw binary payload.');
  }

  state.budget.add(SCALAR_PROPERTY_OVERHEAD_BYTES + length, path);

  if (isString) {
    return { property: { kind: 'string', value: textDecoder.decode(state.bytes.subarray(start, end)) }, nextOffset: end };
  }

  return { property: { kind: 'raw', value: Uint8Array.from(state.bytes.subarray(start, end)) }, nextOffset: end };
};

const readArrayProperty = (
  state: BinaryParseState,
  type: FbxArrayType,
  cursor: number,
  propertyEnd: number,
  path: string,
): { readonly property: FbxPropertyValue; readonly nextOffset: number } => {
  if (cursor + 12 > propertyEnd) {
    return failFbx(path, 'truncated typed array header.');
  }

  const length = state.view.getUint32(cursor, true);
  const encoding = state.view.getUint32(cursor + 4, true);
  const compressedLength = state.view.getUint32(cursor + 8, true);

  if (encoding !== 0 && encoding !== 1) {
    return failFbx(path, `unsupported FBX array encoding ${encoding}.`, 'unsupported');
  }

  const elemSize = ARRAY_ELEMENT_SIZE[type];
  const expectedBytes = length * elemSize;

  if (!Number.isSafeInteger(expectedBytes) || expectedBytes > FBX_LIMITS.maxArrayBytes) {
    return failFbx(path, `declared FBX array size (${expectedBytes} bytes) exceeds limit.`, 'limit');
  }

  const dataStart = cursor + 12;
  const dataEnd = dataStart + compressedLength;

  if (dataEnd > propertyEnd) {
    return failFbx(path, 'truncated FBX array payload.');
  }

  if (encoding === 0 && compressedLength !== expectedBytes) {
    return failFbx(path, `uncompressed FBX array length (${compressedLength}) does not match element size (${expectedBytes}).`);
  }

  if (encoding === 0 && state.decodeUncompressedArrays) {
    state.budget.add(SCALAR_PROPERTY_OVERHEAD_BYTES + expectedBytes, path);
    const decoded = decodeLittleEndianArray(type, state.bytes.subarray(dataStart, dataEnd), length, path);

    return { property: { kind: 'array', type, value: decoded }, nextOffset: dataEnd };
  }

  state.budget.add(SCALAR_PROPERTY_OVERHEAD_BYTES, path);

  const ref: FbxCompressedArrayRef = {
    kind: 'compressed-array',
    type,
    length,
    encoding,
    compressedLength,
    byteOffset: dataStart,
    data: state.bytes.subarray(dataStart, dataEnd),
  };

  return { property: ref, nextOffset: dataEnd };
};

const readProperty = (
  state: BinaryParseState,
  offset: number,
  propertyEnd: number,
  path: string,
): { readonly property: FbxPropertyValue; readonly nextOffset: number } => {
  if (offset + 1 > propertyEnd) {
    return failFbx(path, 'truncated FBX property type tag.');
  }

  const code = state.view.getUint8(offset);
  const cursor = offset + 1;
  const fixed = readFixedScalar(state, code, cursor, propertyEnd, path);

  if (fixed !== undefined) {
    return fixed;
  }

  if (code === 0x53 || code === 0x52) {
    return readBlobProperty(state, code === 0x53, cursor, propertyEnd, path);
  }

  if (code === 0x66 || code === 0x64 || code === 0x6c || code === 0x69 || code === 0x62 || code === 0x63) {
    return readArrayProperty(state, String.fromCharCode(code) as FbxArrayType, cursor, propertyEnd, path);
  }

  return failFbx(path, `unknown FBX property type tag 0x${code.toString(16)}.`);
};

const readNode = (
  state: BinaryParseState,
  offset: number,
  parentEnd: number,
  depth: number,
  parentPath: string,
): { readonly node: FbxNode | null; readonly nextOffset: number } => {
  checkAbort(state.signal);

  if (depth > FBX_LIMITS.maxDepth) {
    return failFbx(parentPath, `FBX node nesting depth exceeds limit (${FBX_LIMITS.maxDepth}).`, 'limit');
  }

  const header = readNodeHeader(state.view, offset, state.profile, parentPath);

  if (header.isNull) {
    return { node: null, nextOffset: header.headerEnd };
  }

  if (++state.nodeCount > FBX_LIMITS.maxNodes) {
    return failFbx(parentPath, `FBX node count exceeds limit (${FBX_LIMITS.maxNodes}).`, 'limit');
  }

  state.budget.add(NODE_OVERHEAD_BYTES, parentPath || '$node');

  const nameStart = header.headerEnd;
  const nameEnd = nameStart + header.nameLen;
  const propertyEnd = nameEnd + header.propertyListLen;
  const effectiveEnd = header.endOffset === 0 && header.nameLen > 0 && propertyEnd <= parentEnd ? propertyEnd : header.endOffset;

  if (effectiveEnd < nameEnd || effectiveEnd > parentEnd) {
    return failFbx(parentPath, `invalid FBX node endOffset (${header.endOffset}, parentEnd=${parentEnd}).`);
  }

  const name = textDecoder.decode(state.bytes.subarray(nameStart, nameEnd));
  const nodePath = parentPath === '' ? name : `${parentPath}.${name}`;

  if (header.numProperties > FBX_LIMITS.maxPropertiesPerNode) {
    return failFbx(nodePath, `property count (${header.numProperties}) exceeds limit.`, 'limit');
  }

  if (propertyEnd > effectiveEnd) {
    return failFbx(nodePath, 'FBX property list extends past node endOffset.');
  }

  const properties: FbxPropertyValue[] = [];
  let cursor = nameEnd;

  for (let i = 0; i < header.numProperties; i++) {
    const result = readProperty(state, cursor, propertyEnd, `${nodePath}[${i}]`);
    properties.push(result.property);
    cursor = result.nextOffset;
  }

  if (cursor !== propertyEnd) {
    return failFbx(nodePath, `FBX property list byte length mismatch (read ${cursor - nameEnd}, declared ${header.propertyListLen}).`);
  }

  const children: FbxNode[] = [];

  if (propertyEnd < effectiveEnd) {
    let childCursor = propertyEnd;
    let terminated = false;

    while (childCursor < effectiveEnd) {
      const child = readNode(state, childCursor, effectiveEnd, depth + 1, nodePath);
      childCursor = child.nextOffset;

      if (child.node === null) {
        terminated = true;
        break;
      }

      children.push(child.node);
    }

    if (!terminated || childCursor !== effectiveEnd) {
      return failFbx(nodePath, 'nested FBX child list did not terminate cleanly with a null sentinel at endOffset.');
    }
  }

  return {
    node: { name, properties, children },
    nextOffset: effectiveEnd,
  };
};

/**
 * Synchronously parse an FBX 7.4 binary container structure without inflating
 * compressed arrays. Used both for synchronous typed-import analysis and as the
 * first stage of full async parsing.
 */
export const parseFbxBinaryStructure = (
  bytes: Uint8Array,
  options: FbxParseOptions & { readonly decodeUncompressedArrays?: boolean; readonly budget?: FbxDecodeBudget } = {},
): FbxDocument => {
  checkAbort(options.signal);
  const maxSource = options.maxSourceBytes ?? FBX_LIMITS.sourceBytes;

  if (bytes.byteLength < FBX_BINARY_HEADER_BYTES) {
    return failFbx('$header', 'FBX binary input is shorter than the 27-byte header.');
  }

  if (bytes.byteLength > maxSource) {
    return failFbx('$source', `FBX source (${bytes.byteLength} bytes) exceeds limit (${maxSource} bytes).`, 'limit');
  }

  if (!hasFbxBinaryMagic(bytes)) {
    return failFbx('$header', 'invalid FBX binary magic header.');
  }

  if (bytes[22] === 1) {
    return failFbx('$header.endian', 'big-endian FBX binary files are unsupported; export standard little-endian FBX 7.4.', 'unsupported');
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const version = view.getUint32(23, true);

  if (version !== 7400) {
    const detail =
      version >= 7500
        ? `FBX binary version ${version} (64-bit node headers) is not supported yet; export FBX 7.4.`
        : `FBX binary version ${version} is unsupported; export FBX 7.4.`;

    return failFbx('$header.version', detail, 'unsupported');
  }

  const profile = headerProfileForVersion(version);
  const budget = options.budget ?? new FbxDecodeBudget(options.maxDecodedBytes ?? FBX_LIMITS.decodedBytes);
  const state: BinaryParseState = {
    bytes,
    view,
    profile,
    budget,
    decodeUncompressedArrays: options.decodeUncompressedArrays ?? false,
    signal: options.signal,
    nodeCount: 0,
  };

  const nodes: FbxNode[] = [];
  let cursor = FBX_BINARY_HEADER_BYTES;
  let terminated = false;

  while (cursor < bytes.byteLength) {
    const result = readNode(state, cursor, bytes.byteLength, 0, '');
    cursor = result.nextOffset;

    if (result.node === null) {
      terminated = true;
      break;
    }

    nodes.push(result.node);
  }

  if (!terminated) {
    return failFbx('$eof', 'FBX binary root node list is missing its terminating null sentinel.');
  }

  return {
    format: 'binary',
    version,
    headerProfile: profile,
    nodes,
  };
};

const inflateNode = async (node: FbxNode, budget: FbxDecodeBudget, signal: AbortSignal | undefined, path: string): Promise<FbxNode> => {
  checkAbort(signal);
  let changed = false;
  const properties: FbxPropertyValue[] = [];

  for (const [i, prop] of node.properties.entries()) {
    if (prop.kind !== 'compressed-array') {
      properties.push(prop);
      continue;
    }

    changed = true;
    const propPath = `${path}[${i}]`;
    const expectedBytes = prop.length * ARRAY_ELEMENT_SIZE[prop.type];
    budget.add(expectedBytes, propPath);

    let rawBytes: Uint8Array;

    if (prop.encoding === 0) {
      rawBytes = prop.data;
    } else {
      try {
        rawBytes = await Codec.decompress(prop.data, 'deflate', expectedBytes);
      } catch (error) {
        return failFbx(propPath, 'failed to inflate zlib-compressed FBX array.', 'invalid', error);
      }

      if (rawBytes.byteLength !== expectedBytes) {
        return failFbx(
          propPath,
          `inflated FBX array byte length (${rawBytes.byteLength}) does not match declared length (${expectedBytes}).`,
        );
      }
    }

    const decoded = decodeLittleEndianArray(prop.type, rawBytes, prop.length, propPath);
    properties.push({ kind: 'array', type: prop.type, value: decoded });
  }

  const children: FbxNode[] = [];

  for (const child of node.children) {
    const childPath = `${path}.${child.name}`;
    const inflated = await inflateNode(child, budget, signal, childPath);
    children.push(inflated);

    if (inflated !== child) {
      changed = true;
    }
  }

  return changed ? { name: node.name, properties, children } : node;
};

/** Parse an FBX 7.4 binary document and inflate all compressed numeric arrays with bounded allocation checks. */
export const parseFbxBinary = async (bytes: Uint8Array, options: FbxParseOptions = {}): Promise<FbxDocument> => {
  const budget = new FbxDecodeBudget(options.maxDecodedBytes ?? FBX_LIMITS.decodedBytes);
  const structure = parseFbxBinaryStructure(bytes, { ...options, decodeUncompressedArrays: true, budget });
  const nodes: FbxNode[] = [];

  for (const node of structure.nodes) {
    nodes.push(await inflateNode(node, budget, options.signal, node.name));
  }

  return {
    ...structure,
    nodes,
  };
};
