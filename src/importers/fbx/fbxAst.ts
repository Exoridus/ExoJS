import { failFbx } from './fbxLimits';

/**
 * Node header layout profile.
 * FBX 7.4 uses 32-bit offsets/counts and a 13-byte null sentinel.
 * FBX 7.5+ uses 64-bit offsets/counts and a 25-byte null sentinel.
 * Only 7400 is accepted by the current implementation; this profile isolates
 * the header layout so 7.5+ support can be added cleanly once verified.
 */
export interface FbxHeaderProfile {
  readonly version: number;
  readonly is64Bit: boolean;
  readonly headerBytes: number;
  readonly sentinelBytes: number;
}

export type FbxScalarType = 'Y' | 'C' | 'Z' | 'I' | 'F' | 'D' | 'L' | 'S' | 'R';
export type FbxArrayType = 'f' | 'd' | 'l' | 'i' | 'b' | 'c';

export type FbxTypedArray = Float32Array | Float64Array | BigInt64Array | Int32Array | Uint8Array;

export interface FbxCompressedArrayRef {
  readonly kind: 'compressed-array';
  readonly type: FbxArrayType;
  readonly length: number;
  readonly encoding: 0 | 1;
  readonly compressedLength: number;
  readonly byteOffset: number;
  readonly data: Uint8Array;
}

export type FbxPropertyValue =
  | { readonly kind: 'int8'; readonly value: number }
  | { readonly kind: 'int16'; readonly value: number }
  | { readonly kind: 'bool'; readonly value: boolean; readonly rawByte?: number }
  | { readonly kind: 'int32'; readonly value: number }
  | { readonly kind: 'float32'; readonly value: number }
  | { readonly kind: 'float64'; readonly value: number }
  | { readonly kind: 'int64'; readonly value: bigint }
  | { readonly kind: 'string'; readonly value: string }
  | { readonly kind: 'raw'; readonly value: Uint8Array }
  | { readonly kind: 'array'; readonly type: FbxArrayType; readonly value: FbxTypedArray }
  | FbxCompressedArrayRef;

export interface FbxNode {
  readonly name: string;
  readonly properties: readonly FbxPropertyValue[];
  readonly children: readonly FbxNode[];
}

export interface FbxDocument {
  readonly format: 'binary' | 'ascii';
  readonly version: number;
  readonly headerProfile: FbxHeaderProfile;
  readonly nodes: readonly FbxNode[];
}

export interface FbxParseOptions {
  readonly signal?: AbortSignal;
  /** Maximum input byte size. Defaults to FBX_LIMITS.sourceBytes. */
  readonly maxSourceBytes?: number;
  /** Maximum decoded allocation budget. Defaults to FBX_LIMITS.decodedBytes. */
  readonly maxDecodedBytes?: number;
}

export interface FbxProperty70 {
  readonly name: string;
  readonly type: string;
  readonly label: string;
  readonly flags: string;
  readonly values: readonly FbxPropertyValue[];
}

export const headerProfileForVersion = (version: number): FbxHeaderProfile => {
  const is64Bit = version >= 7500;

  return Object.freeze({
    version,
    is64Bit,
    headerBytes: is64Bit ? 25 : 13,
    sentinelBytes: is64Bit ? 25 : 13,
  });
};

export const findChild = (node: FbxNode | { readonly children: readonly FbxNode[] }, name: string): FbxNode | undefined =>
  node.children.find(child => child.name === name);

export const findRootNode = (document: FbxDocument, name: string): FbxNode | undefined => document.nodes.find(node => node.name === name);

export const findChildren = (node: FbxNode | { readonly children: readonly FbxNode[] }, name: string): FbxNode[] =>
  node.children.filter(child => child.name === name);

export const propertyAsString = (property: FbxPropertyValue | undefined): string | undefined =>
  property?.kind === 'string' ? property.value : undefined;

export const propertyAsNumber = (property: FbxPropertyValue | undefined): number | undefined => {
  if (property === undefined) {
    return undefined;
  }

  switch (property.kind) {
    case 'int8':
    case 'int16':
    case 'int32':
    case 'float32':
    case 'float64':
      return property.value;
    case 'bool':
      return property.value ? 1 : 0;
    case 'int64':
      return Number(property.value);
    default:
      return undefined;
  }
};

export const propertyAsBigInt = (property: FbxPropertyValue | undefined): bigint | undefined => {
  if (property === undefined) {
    return undefined;
  }

  switch (property.kind) {
    case 'int64':
      return property.value;
    case 'int8':
    case 'int16':
    case 'int32':
      return BigInt(property.value);
    case 'float32':
    case 'float64':
      return Number.isInteger(property.value) && Number.isSafeInteger(property.value) ? BigInt(property.value) : undefined;
    default:
      return undefined;
  }
};

export const propertyAsNumberArray = (property: FbxPropertyValue | undefined, path: string): Float64Array | undefined => {
  if (property === undefined) {
    return undefined;
  }

  if (property.kind === 'array') {
    const source = property.value;

    if (source instanceof Float64Array) {
      return source;
    }

    const out = new Float64Array(source.length);

    if (source instanceof BigInt64Array) {
      for (let i = 0; i < source.length; i++) {
        out[i] = Number(source[i] ?? 0n);
      }
    } else {
      for (let i = 0; i < source.length; i++) {
        out[i] = source[i] ?? 0;
      }
    }

    return out;
  }

  if (property.kind === 'compressed-array') {
    return failFbx(path, 'compressed FBX array was not inflated before conversion.');
  }

  return undefined;
};

export const propertyAsInt32Array = (property: FbxPropertyValue | undefined, path: string): Int32Array | undefined => {
  if (property === undefined) {
    return undefined;
  }

  if (property.kind === 'array') {
    const source = property.value;

    if (source instanceof Int32Array) {
      return source;
    }

    const out = new Int32Array(source.length);

    if (source instanceof BigInt64Array) {
      for (let i = 0; i < source.length; i++) {
        out[i] = Number(source[i] ?? 0n);
      }
    } else {
      for (let i = 0; i < source.length; i++) {
        out[i] = (source[i] ?? 0) | 0;
      }
    }

    return out;
  }

  if (property.kind === 'compressed-array') {
    return failFbx(path, 'compressed FBX array was not inflated before conversion.');
  }

  return undefined;
};

export const propertyAsBigInt64Array = (property: FbxPropertyValue | undefined, path: string): BigInt64Array | undefined => {
  if (property === undefined) {
    return undefined;
  }

  if (property.kind === 'array') {
    const source = property.value;

    if (source instanceof BigInt64Array) {
      return source;
    }

    const out = new BigInt64Array(source.length);

    for (let i = 0; i < source.length; i++) {
      const val = source[i] ?? 0;

      if (!Number.isFinite(val)) {
        return failFbx(path, 'non-finite timestamp value in FBX array.');
      }

      out[i] = BigInt(Math.trunc(val));
    }

    return out;
  }

  if (property.kind === 'compressed-array') {
    return failFbx(path, 'compressed FBX array was not inflated before conversion.');
  }

  return undefined;
};

/**
 * Extract numeric array from a child node (handles both binary typed arrays
 * and ASCII `*N { a: ... }` normalized arrays, as well as inline scalar lists).
 */
export const readNodeNumberArray = (node: FbxNode | undefined, path: string): Float64Array | undefined => {
  if (node === undefined) {
    return undefined;
  }

  if (node.properties.length === 1) {
    const direct = propertyAsNumberArray(node.properties[0], path);

    if (direct !== undefined) {
      return direct;
    }
  }

  const aChild = findChild(node, 'a');

  if (aChild !== undefined && aChild.properties.length > 0) {
    const fromA = propertyAsNumberArray(aChild.properties[0], `${path}.a`);

    if (fromA !== undefined) {
      return fromA;
    }

    const out = new Float64Array(aChild.properties.length);

    for (let i = 0; i < aChild.properties.length; i++) {
      const num = propertyAsNumber(aChild.properties[i]);

      if (num === undefined || !Number.isFinite(num)) {
        return failFbx(`${path}.a[${i}]`, 'expected finite numeric value.');
      }

      out[i] = num;
    }

    return out;
  }

  if (node.properties.length > 0) {
    const out = new Float64Array(node.properties.length);

    for (let i = 0; i < node.properties.length; i++) {
      const num = propertyAsNumber(node.properties[i]);

      if (num === undefined || !Number.isFinite(num)) {
        return undefined;
      }

      out[i] = num;
    }

    return out;
  }

  return undefined;
};

export const readNodeInt32Array = (node: FbxNode | undefined, path: string): Int32Array | undefined => {
  if (node === undefined) {
    return undefined;
  }

  if (node.properties.length === 1) {
    const direct = propertyAsInt32Array(node.properties[0], path);

    if (direct !== undefined) {
      return direct;
    }
  }

  const aChild = findChild(node, 'a');

  if (aChild !== undefined && aChild.properties.length > 0) {
    const fromA = propertyAsInt32Array(aChild.properties[0], `${path}.a`);

    if (fromA !== undefined) {
      return fromA;
    }

    const out = new Int32Array(aChild.properties.length);

    for (let i = 0; i < aChild.properties.length; i++) {
      const num = propertyAsNumber(aChild.properties[i]);

      if (num === undefined || !Number.isInteger(num)) {
        return failFbx(`${path}.a[${i}]`, 'expected integer value.');
      }

      out[i] = num | 0;
    }

    return out;
  }

  return undefined;
};

export const readNodeBigInt64Array = (node: FbxNode | undefined, path: string): BigInt64Array | undefined => {
  if (node === undefined) {
    return undefined;
  }

  if (node.properties.length === 1) {
    const direct = propertyAsBigInt64Array(node.properties[0], path);

    if (direct !== undefined) {
      return direct;
    }
  }

  const aChild = findChild(node, 'a');

  if (aChild !== undefined && aChild.properties.length > 0) {
    const fromA = propertyAsBigInt64Array(aChild.properties[0], `${path}.a`);

    if (fromA !== undefined) {
      return fromA;
    }

    const out = new BigInt64Array(aChild.properties.length);

    for (let i = 0; i < aChild.properties.length; i++) {
      const val = propertyAsBigInt(aChild.properties[i]);

      if (val === undefined) {
        return failFbx(`${path}.a[${i}]`, 'expected 64-bit integer value.');
      }

      out[i] = val;
    }

    return out;
  }

  return undefined;
};

/**
 * Read `KeyAttrDataFloat` preserving both float values and raw uint32 bit patterns.
 * In FBX 7.x ASCII files, `KeyAttrDataFloat` stores IEEE 754 float32 bit patterns as integers;
 * in binary files it stores a `Float32Array` whose 3rd element packs two uint16 tangent weights.
 */
export const readNodeKeyAttrDataFloat = (
  node: FbxNode | undefined,
  isAscii: boolean,
  path: string,
): { readonly values: Float64Array; readonly bits: Uint32Array } | undefined => {
  if (node === undefined) {
    return undefined;
  }

  const raw = readNodeNumberArray(node, path);

  if (raw === undefined) {
    return undefined;
  }

  const count = raw.length;
  const f32 = new Float32Array(count);
  const u32 = new Uint32Array(f32.buffer, f32.byteOffset, count);
  const values = new Float64Array(count);

  if (isAscii) {
    for (let i = 0; i < count; i++) {
      const v = raw[i] ?? 0;

      if (Number.isInteger(v) && v >= -2_147_483_648 && v <= 4_294_967_295) {
        u32[i] = v >>> 0;
        const decoded = f32[i] ?? 0;
        values[i] = Number.isFinite(decoded) ? decoded : 0;
      } else {
        f32[i] = v;
        values[i] = Number.isFinite(v) ? v : 0;
      }
    }
  } else {
    for (let i = 0; i < count; i++) {
      const v = raw[i] ?? 0;
      f32[i] = v;
      values[i] = Number.isFinite(v) ? v : 0;
    }
  }

  return { values, bits: u32 };
};

/** Parse an FBX Properties70 block into a keyed map. */
export const readProperties70 = (node: FbxNode): Map<string, FbxProperty70> => {
  const map = new Map<string, FbxProperty70>();
  const container = findChild(node, 'Properties70');

  if (container === undefined) {
    return map;
  }

  for (const child of container.children) {
    if (child.name !== 'P' || child.properties.length < 4) {
      continue;
    }

    const name = propertyAsString(child.properties[0]);

    if (name === undefined || name === '') {
      continue;
    }

    map.set(name, {
      name,
      type: propertyAsString(child.properties[1]) ?? '',
      label: propertyAsString(child.properties[2]) ?? '',
      flags: propertyAsString(child.properties[3]) ?? '',
      values: child.properties.slice(4),
    });
  }

  return map;
};

export const readPropNumber = (props: ReadonlyMap<string, FbxProperty70>, name: string, fallback: number): number => {
  const entry = props.get(name);
  const val = propertyAsNumber(entry?.values[0]);

  return val !== undefined && Number.isFinite(val) ? val : fallback;
};

export const readPropBigInt = (props: ReadonlyMap<string, FbxProperty70>, name: string): bigint | undefined => {
  const entry = props.get(name);

  return propertyAsBigInt(entry?.values[0]);
};

export const propertyAsCharByte = (property: FbxPropertyValue | undefined): number | undefined => {
  if (property === undefined) {
    return undefined;
  }

  if (property.kind === 'bool') {
    return property.rawByte ?? (property.value ? 1 : 0);
  }

  if (property.kind === 'string' && property.value.length > 0) {
    return property.value.charCodeAt(0);
  }

  if (property.kind === 'int8' || property.kind === 'int16' || property.kind === 'int32') {
    return property.value;
  }

  return undefined;
};

/** Read `Definitions -> ObjectType(<objectType>) -> PropertyTemplate -> Properties70` defaults. */
export const readTemplateProperties = (document: FbxDocument, objectType: string): Map<string, FbxProperty70> => {
  const merged = new Map<string, FbxProperty70>();
  const defs = findRootNode(document, 'Definitions');

  if (defs === undefined) {
    return merged;
  }

  for (const child of defs.children) {
    if (child.name !== 'ObjectType' || propertyAsString(child.properties[0]) !== objectType) {
      continue;
    }

    for (const sub of child.children) {
      if (sub.name !== 'PropertyTemplate') {
        continue;
      }

      for (const [k, v] of readProperties70(sub)) {
        merged.set(k, v);
      }
    }
  }

  return merged;
};

/** Merge object-level `Properties70` on top of document `PropertyTemplate` defaults. */
export const readProperties70WithTemplate = (
  node: FbxNode,
  templateProps?: ReadonlyMap<string, FbxProperty70>,
): Map<string, FbxProperty70> => {
  const own = readProperties70(node);

  if (templateProps === undefined || templateProps.size === 0) {
    return own;
  }

  const merged = new Map<string, FbxProperty70>(templateProps);

  for (const [k, v] of own) {
    merged.set(k, v);
  }

  return merged;
};

export const readPropString = (props: ReadonlyMap<string, FbxProperty70>, name: string, fallback = ''): string => {
  const entry = props.get(name);

  return propertyAsString(entry?.values[0]) ?? fallback;
};

export const readPropVec3 = (
  props: ReadonlyMap<string, FbxProperty70>,
  name: string,
  fallback: readonly [number, number, number],
): readonly [number, number, number] => {
  const entry = props.get(name);

  if (entry === undefined || entry.values.length < 3) {
    return fallback;
  }

  const x = propertyAsNumber(entry.values[0]);
  const y = propertyAsNumber(entry.values[1]);
  const z = propertyAsNumber(entry.values[2]);

  if (x === undefined || y === undefined || z === undefined || !Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
    return failFbx(`Properties70.${name}`, 'expected finite 3-component vector.');
  }

  return [x, y, z];
};

/**
 * Normalize FBX object name across binary (`Name\x00\x01Class`) and ASCII (`Class::Name`).
 * Returns `{ name, className }`.
 */
export const splitFbxObjectName = (raw: string, fallbackClass = ''): { readonly name: string; readonly className: string } => {
  const binarySep = raw.indexOf('\u{0}\u{1}');

  if (binarySep !== -1) {
    return {
      name: raw.slice(0, binarySep),
      className: raw.slice(binarySep + 2) || fallbackClass,
    };
  }

  const asciiSep = raw.indexOf('::');

  if (asciiSep !== -1) {
    return {
      name: raw.slice(asciiSep + 2),
      className: raw.slice(0, asciiSep) || fallbackClass,
    };
  }

  // Strip any stray trailing null bytes from malformed strings.
  const nul = raw.indexOf('\u{0}');

  return {
    name: nul === -1 ? raw : raw.slice(0, nul),
    className: fallbackClass,
  };
};
