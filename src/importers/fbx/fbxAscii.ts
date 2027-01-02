import {
  type FbxDocument,
  type FbxNode,
  type FbxParseOptions,
  type FbxPropertyValue,
  findChild,
  headerProfileForVersion,
  propertyAsNumber,
} from './fbxAst';
import { checkAbort, failFbx, FBX_LIMITS, FbxDecodeBudget } from './fbxLimits';

const textDecoder = new TextDecoder('utf-8', { fatal: true });
const ASCII_NODE_OVERHEAD_BYTES = 64;
const ASCII_SCALAR_OVERHEAD_BYTES = 48;

const decodeBase64ToBytes = (base64: string, path: string, budget: FbxDecodeBudget): Uint8Array => {
  const cleaned = base64.replaceAll(/[\s\r\n]/gu, '');

  if (cleaned.length === 0) {
    return new Uint8Array(0);
  }

  const estimatedBytes = Math.floor((cleaned.length * 3) / 4);

  if (estimatedBytes > FBX_LIMITS.maxImageBytes) {
    return failFbx(path, `ASCII embedded media exceeds maximum image byte limit (${FBX_LIMITS.maxImageBytes}).`, 'limit');
  }

  budget.add(estimatedBytes, path);

  try {
    const binary = globalThis.atob(cleaned);
    const out = new Uint8Array(binary.length);

    for (let i = 0; i < binary.length; i++) {
      out[i] = binary.charCodeAt(i);
    }

    return out;
  } catch (error) {
    return failFbx(path, 'invalid base64 data in ASCII FBX embedded Content block.', 'invalid', error);
  }
};

const INT32_ARRAY_NODES = new Set([
  'PolygonVertexIndex',
  'Edges',
  'Indexes',
  'NormalsIndex',
  'UVIndex',
  'ColorIndex',
  'Materials',
  'TangentsIndex',
  'BinormalsIndex',
  'KeyAttrFlags',
  'KeyAttrRefCount',
  'Smoothing',
]);

const INT64_ARRAY_NODES = new Set(['KeyTime']);

interface AsciiParser {
  readonly text: string;
  readonly length: number;
  readonly budget: FbxDecodeBudget;
  readonly signal: AbortSignal | undefined;
  pos: number;
  line: number;
  nodeCount: number;
}

const isIdentStart = (ch: number): boolean => (ch >= 65 && ch <= 90) || (ch >= 97 && ch <= 122) || ch === 95;
const isIdentChar = (ch: number): boolean => isIdentStart(ch) || (ch >= 48 && ch <= 57) || ch === 45;
const isDigit = (ch: number): boolean => ch >= 48 && ch <= 57;

const skipWhitespaceAndComments = (p: AsciiParser): void => {
  const { text, length } = p;

  while (p.pos < length) {
    const ch = text.charCodeAt(p.pos);

    if (ch === 32 || ch === 9 || ch === 13) {
      p.pos++;
    } else if (ch === 10) {
      p.pos++;
      p.line++;
    } else if (ch === 59) {
      // ';' line comment
      p.pos++;

      while (p.pos < length && text.charCodeAt(p.pos) !== 10) {
        p.pos++;
      }
    } else {
      break;
    }
  }
};

const readIdentifier = (p: AsciiParser): string => {
  const start = p.pos;
  const { text, length } = p;

  while (p.pos < length && isIdentChar(text.charCodeAt(p.pos))) {
    p.pos++;
  }

  return text.slice(start, p.pos);
};

const readString = (p: AsciiParser): string => {
  // Consume opening '"'
  const startLine = p.line;
  p.pos++;
  const start = p.pos;
  const { text, length } = p;

  while (p.pos < length) {
    const ch = text.charCodeAt(p.pos);

    if (ch === 34) {
      const value = text.slice(start, p.pos);
      p.pos++;

      if (value.length > FBX_LIMITS.maxStringBytes) {
        return failFbx(`$ascii:line ${startLine}`, 'ASCII string exceeds maximum string length.', 'limit');
      }

      p.budget.add(value.length, `$ascii:line ${startLine}`);

      return value;
    }

    if (ch === 10) {
      p.line++;
    }

    p.pos++;
  }

  return failFbx(`$ascii:line ${startLine}`, 'unterminated string literal in ASCII FBX.');
};

const readDigits = (p: AsciiParser): boolean => {
  let found = false;

  while (p.pos < p.length && isDigit(p.text.charCodeAt(p.pos))) {
    found = true;
    p.pos++;
  }

  return found;
};

const readNumberToken = (p: AsciiParser): string => {
  const start = p.pos;
  const { text, length } = p;

  if (p.pos < length && (text.charCodeAt(p.pos) === 43 || text.charCodeAt(p.pos) === 45)) {
    p.pos++;
  }

  let hasDigits = readDigits(p);

  if (p.pos < length && text.charCodeAt(p.pos) === 46) {
    p.pos++;

    if (p.pos < length && text.charCodeAt(p.pos) === 35) {
      return failFbx(`$ascii:line ${p.line}`, 'non-finite numeric literal in ASCII FBX.');
    }

    hasDigits = readDigits(p) || hasDigits;
  }

  if (!hasDigits) {
    return failFbx(`$ascii:line ${p.line}`, 'invalid numeric literal in ASCII FBX.');
  }

  if (p.pos < length && (text.charCodeAt(p.pos) === 101 || text.charCodeAt(p.pos) === 69)) {
    p.pos++;

    if (p.pos < length && (text.charCodeAt(p.pos) === 43 || text.charCodeAt(p.pos) === 45)) {
      p.pos++;
    }

    if (!readDigits(p)) {
      return failFbx(`$ascii:line ${p.line}`, 'invalid exponent in ASCII FBX numeric literal.');
    }
  }

  return text.slice(start, p.pos);
};

const parseNumericProperty = (p: AsciiParser): FbxPropertyValue => {
  const token = readNumberToken(p);

  if (!token.includes('.') && !token.includes('e') && !token.includes('E')) {
    const asNum = Number(token);

    if (Number.isInteger(asNum) && asNum >= -2_147_483_648 && asNum <= 2_147_483_647) {
      return { kind: 'int32', value: asNum };
    }

    try {
      return { kind: 'int64', value: BigInt(token) };
    } catch {
      return failFbx(`$ascii:line ${p.line}`, `invalid integer literal "${token}".`);
    }
  }

  const value = Number(token);

  if (!Number.isFinite(value)) {
    return failFbx(`$ascii:line ${p.line}`, `non-finite numeric literal "${token}".`);
  }

  return { kind: 'float64', value };
};

const parseIdentifierProperty = (p: AsciiParser): FbxPropertyValue => {
  const ident = readIdentifier(p);
  const lower = ident.toLowerCase();

  if (lower === 'nan' || lower === 'inf' || lower === 'infinity') {
    return failFbx(`$ascii:line ${p.line}`, `non-finite numeric token "${ident}" in ASCII FBX.`);
  }

  if (ident === 'Y' || ident === 'T') {
    return { kind: 'bool', value: true, rawByte: ident.charCodeAt(0) };
  }

  if (ident === 'N' || ident === 'F') {
    return { kind: 'bool', value: false, rawByte: ident.charCodeAt(0) };
  }

  return { kind: 'string', value: ident };
};

const parseScalarProperty = (p: AsciiParser): FbxPropertyValue => {
  const ch = p.text.charCodeAt(p.pos);

  if (ch === 34) {
    return { kind: 'string', value: readString(p) };
  }

  if (ch === 43 || ch === 45 || ch === 46 || isDigit(ch)) {
    return parseNumericProperty(p);
  }

  if (isIdentStart(ch)) {
    return parseIdentifierProperty(p);
  }

  return failFbx(`$ascii:line ${p.line}`, `unexpected character "${p.text[p.pos] ?? ''}" in ASCII FBX property.`);
};

const expectChar = (p: AsciiParser, expected: number, detail: string): void => {
  if (p.pos >= p.length || p.text.charCodeAt(p.pos) !== expected) {
    failFbx(`$ascii:line ${p.line}`, detail);
  }

  p.pos++;
};

const writeArrayElement = (
  p: AsciiParser,
  token: string,
  index: number,
  nodeName: string,
  int64Out: BigInt64Array | undefined,
  int32Out: Int32Array | undefined,
  float64Out: Float64Array | undefined,
): void => {
  if (int64Out !== undefined) {
    try {
      int64Out[index] = BigInt(token);
    } catch {
      failFbx(`$ascii:line ${p.line}`, `invalid 64-bit integer "${token}" in "${nodeName}".`);
    }

    return;
  }

  if (int32Out !== undefined) {
    const val = Number(token);

    if (!Number.isInteger(val) || val < -2_147_483_648 || val > 2_147_483_647) {
      failFbx(`$ascii:line ${p.line}`, `invalid 32-bit integer "${token}" in "${nodeName}".`);
    }

    int32Out[index] = val;

    return;
  }

  if (float64Out !== undefined) {
    const val = Number(token);

    if (!Number.isFinite(val)) {
      failFbx(`$ascii:line ${p.line}`, `non-finite float "${token}" in "${nodeName}".`);
    }

    float64Out[index] = val;
  }
};

const parseArrayBlock = (p: AsciiParser, count: number, nodeName: string): FbxPropertyValue => {
  const isInt64 = INT64_ARRAY_NODES.has(nodeName);
  const isInt32 = INT32_ARRAY_NODES.has(nodeName);
  const byteLength = count * (isInt32 ? 4 : 8);

  if (!Number.isSafeInteger(byteLength) || byteLength > FBX_LIMITS.maxArrayBytes) {
    return failFbx(`$ascii:line ${p.line}`, `ASCII FBX array "${nodeName}" size (${byteLength} bytes) exceeds limit.`, 'limit');
  }

  p.budget.add(byteLength, `$ascii:${nodeName}`);
  skipWhitespaceAndComments(p);
  expectChar(p, 123, `expected '{' for ASCII FBX array "${nodeName}".`);
  skipWhitespaceAndComments(p);

  const label = readIdentifier(p);

  if (label !== 'a') {
    return failFbx(`$ascii:line ${p.line}`, `expected 'a:' inside ASCII FBX array "${nodeName}", found "${label}".`);
  }

  skipWhitespaceAndComments(p);
  expectChar(p, 58, `expected ':' after 'a' in ASCII FBX array "${nodeName}".`);
  skipWhitespaceAndComments(p);

  const int64Out = isInt64 ? new BigInt64Array(count) : undefined;
  const int32Out = isInt32 ? new Int32Array(count) : undefined;
  const float64Out = !isInt64 && !isInt32 ? new Float64Array(count) : undefined;

  let index = 0;

  while (p.pos < p.length && p.text.charCodeAt(p.pos) !== 125) {
    if (index >= count) {
      return failFbx(`$ascii:line ${p.line}`, `ASCII FBX array "${nodeName}" has more elements than declared (*${count}).`);
    }

    if (isIdentStart(p.text.charCodeAt(p.pos))) {
      return failFbx(`$ascii:line ${p.line}`, `non-numeric token "${readIdentifier(p)}" in ASCII FBX array "${nodeName}".`);
    }

    writeArrayElement(p, readNumberToken(p), index++, nodeName, int64Out, int32Out, float64Out);
    skipWhitespaceAndComments(p);

    if (p.pos < p.length && p.text.charCodeAt(p.pos) === 44) {
      p.pos++;
      skipWhitespaceAndComments(p);
    } else {
      break;
    }
  }

  expectChar(p, 125, `expected '}' closing ASCII FBX array "${nodeName}".`);

  if (index !== count) {
    return failFbx(`$ascii:line ${p.line}`, `ASCII FBX array "${nodeName}" declared *${count} elements but contained ${index}.`);
  }

  if (int64Out !== undefined) {
    return { kind: 'array', type: 'l', value: int64Out };
  }

  if (int32Out !== undefined) {
    return { kind: 'array', type: 'i', value: int32Out };
  }

  return { kind: 'array', type: 'd', value: float64Out ?? new Float64Array(0) };
};

const peekStartsNextNode = (p: AsciiParser): boolean => {
  if (!isIdentStart(p.text.charCodeAt(p.pos))) {
    return false;
  }

  const savedPos = p.pos;
  const savedLine = p.line;
  readIdentifier(p);
  skipWhitespaceAndComments(p);
  const isNext = p.pos < p.length && p.text.charCodeAt(p.pos) === 58;
  p.pos = savedPos;
  p.line = savedLine;

  return isNext;
};

const parseEmbeddedMediaProperty = (p: AsciiParser, name: string): FbxPropertyValue => {
  // FBX ASCII writers emit embedded media as `Content: ,\n\t"base64..."\n\t"base64..."`
  // where each quoted line may be independently padded with `=`.
  p.pos++; // skip leading ','
  skipWhitespaceAndComments(p);
  const decodedChunks: Uint8Array[] = [];
  let totalBytes = 0;

  while (p.pos < p.length && p.text.charCodeAt(p.pos) === 34) {
    const chunk = readString(p);
    const decoded = decodeBase64ToBytes(chunk, `$ascii:${name}`, p.budget);
    totalBytes += decoded.byteLength;

    if (totalBytes > FBX_LIMITS.maxImageBytes) {
      return failFbx(`$ascii:line ${p.line}`, `ASCII embedded media on "${name}" exceeds image byte limit.`, 'limit');
    }

    if (decoded.byteLength > 0) {
      decodedChunks.push(decoded);
    }

    skipWhitespaceAndComments(p);

    if (p.pos < p.length && p.text.charCodeAt(p.pos) === 44) {
      p.pos++;
      skipWhitespaceAndComments(p);
    }
  }

  const combined = new Uint8Array(totalBytes);
  let offset = 0;

  for (const part of decodedChunks) {
    combined.set(part, offset);
    offset += part.byteLength;
  }

  return { kind: 'raw', value: combined };
};

const parsePropertyList = (p: AsciiParser, name: string): FbxPropertyValue[] => {
  const properties: FbxPropertyValue[] = [];

  if (p.pos >= p.length) {
    return properties;
  }

  const ch = p.text.charCodeAt(p.pos);

  if (ch === 123 || ch === 125 || peekStartsNextNode(p)) {
    return properties;
  }

  if (ch === 44) {
    properties.push(parseEmbeddedMediaProperty(p, name));

    return properties;
  }

  for (;;) {
    if (properties.length >= FBX_LIMITS.maxPropertiesPerNode) {
      return failFbx(`$ascii:line ${p.line}`, `property count on "${name}" exceeds limit.`, 'limit');
    }

    p.budget.add(ASCII_SCALAR_OVERHEAD_BYTES, `$ascii:${name}`);
    properties.push(parseScalarProperty(p));
    skipWhitespaceAndComments(p);

    if (p.pos < p.length && p.text.charCodeAt(p.pos) === 44) {
      p.pos++;
      skipWhitespaceAndComments(p);
    } else {
      break;
    }
  }

  return properties;
};

const parseNode = (p: AsciiParser, depth: number): FbxNode => {
  checkAbort(p.signal);

  if (depth > FBX_LIMITS.maxDepth) {
    return failFbx(`$ascii:line ${p.line}`, `ASCII FBX nesting depth exceeds limit (${FBX_LIMITS.maxDepth}).`, 'limit');
  }

  if (++p.nodeCount > FBX_LIMITS.maxNodes) {
    return failFbx(`$ascii:line ${p.line}`, `ASCII FBX node count exceeds limit (${FBX_LIMITS.maxNodes}).`, 'limit');
  }

  p.budget.add(ASCII_NODE_OVERHEAD_BYTES, `$ascii:line ${p.line}`);

  const name = readIdentifier(p);

  if (name === '') {
    return failFbx(`$ascii:line ${p.line}`, 'expected FBX node name.');
  }

  skipWhitespaceAndComments(p);
  expectChar(p, 58, `expected ':' after node name "${name}".`);
  skipWhitespaceAndComments(p);

  if (p.pos < p.length && p.text.charCodeAt(p.pos) === 42) {
    p.pos++;
    const countToken = readNumberToken(p);
    const count = Number(countToken);

    if (!Number.isSafeInteger(count) || count < 0) {
      return failFbx(`$ascii:line ${p.line}`, `invalid array count "*${countToken}" on "${name}".`);
    }

    return { name, properties: [parseArrayBlock(p, count, name)], children: [] };
  }

  const properties = parsePropertyList(p, name);
  const children: FbxNode[] = [];
  skipWhitespaceAndComments(p);

  if (p.pos < p.length && p.text.charCodeAt(p.pos) === 123) {
    p.pos++;
    skipWhitespaceAndComments(p);

    while (p.pos < p.length && p.text.charCodeAt(p.pos) !== 125) {
      children.push(parseNode(p, depth + 1));
      skipWhitespaceAndComments(p);
    }

    expectChar(p, 125, `unterminated '{' block on node "${name}".`);
  }

  return { name, properties, children };
};

/** Synchronously parse an FBX 7.4 ASCII document with bounded limits and finite number validation. */
export const parseFbxAscii = (bytes: Uint8Array, options: FbxParseOptions = {}): FbxDocument => {
  checkAbort(options.signal);
  const maxSource = options.maxSourceBytes ?? FBX_LIMITS.sourceBytes;

  if (bytes.byteLength === 0) {
    return failFbx('$source', 'empty FBX input.');
  }

  if (bytes.byteLength > maxSource) {
    return failFbx('$source', `FBX source (${bytes.byteLength} bytes) exceeds limit (${maxSource} bytes).`, 'limit');
  }

  // Reject binary NUL bytes in ASCII files.
  for (let i = 0; i < Math.min(bytes.byteLength, 512); i++) {
    if (bytes[i] === 0) {
      return failFbx('$source', 'unexpected NUL byte in ASCII FBX input.');
    }
  }

  let text: string;

  try {
    const start = bytes.byteLength >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 3 : 0;
    text = textDecoder.decode(bytes.subarray(start));
  } catch (error) {
    return failFbx('$source', 'ASCII FBX input is not valid UTF-8.', 'invalid', error);
  }

  const budget = new FbxDecodeBudget(options.maxDecodedBytes ?? FBX_LIMITS.decodedBytes);
  const parser: AsciiParser = {
    text,
    length: text.length,
    budget,
    signal: options.signal,
    pos: 0,
    line: 1,
    nodeCount: 0,
  };

  const nodes: FbxNode[] = [];
  skipWhitespaceAndComments(parser);

  while (parser.pos < parser.length) {
    nodes.push(parseNode(parser, 0));
    skipWhitespaceAndComments(parser);
  }

  const headerExt = nodes.find(node => node.name === 'FBXHeaderExtension');
  const versionNode = headerExt === undefined ? undefined : findChild(headerExt, 'FBXVersion');
  const version = propertyAsNumber(versionNode?.properties[0]);

  if (version === undefined || !Number.isInteger(version)) {
    return failFbx('FBXHeaderExtension.FBXVersion', 'missing or invalid FBXVersion in ASCII FBX header.');
  }

  if (version !== 7400) {
    return failFbx('FBXHeaderExtension.FBXVersion', `FBX ASCII version ${version} is unsupported; export FBX 7.4.`, 'unsupported');
  }

  return {
    format: 'ascii',
    version,
    headerProfile: headerProfileForVersion(version),
    nodes,
  };
};
