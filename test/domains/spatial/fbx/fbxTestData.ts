import { deflateSync } from 'node:zlib';

import { FBX_BINARY_MAGIC } from '#importers/fbx/fbxBinary';
import { FBX_KTIME_PER_SECOND } from '#importers/fbx/fbxMath';

export interface BinProp {
  readonly kind: 'Y' | 'C' | 'I' | 'F' | 'D' | 'L' | 'S' | 'R' | 'i' | 'f' | 'd' | 'l' | 'b';
  readonly value: unknown;
  readonly compress?: boolean;
}

export interface BinNode {
  readonly name: string;
  readonly props?: readonly BinProp[];
  readonly children?: readonly BinNode[];
}

const enc = new TextEncoder();

const encodeProp = (prop: BinProp): Uint8Array => {
  const tag = prop.kind.charCodeAt(0);

  switch (prop.kind) {
    case 'Y': {
      const b = new Uint8Array(3);
      b[0] = tag;
      new DataView(b.buffer).setInt16(1, prop.value as number, true);

      return b;
    }

    case 'C': {
      return new Uint8Array([tag, prop.value ? 1 : 0]);
    }

    case 'I': {
      const b = new Uint8Array(5);
      b[0] = tag;
      new DataView(b.buffer).setInt32(1, prop.value as number, true);

      return b;
    }

    case 'F': {
      const b = new Uint8Array(5);
      b[0] = tag;
      new DataView(b.buffer).setFloat32(1, prop.value as number, true);

      return b;
    }

    case 'D': {
      const b = new Uint8Array(9);
      b[0] = tag;
      new DataView(b.buffer).setFloat64(1, prop.value as number, true);

      return b;
    }

    case 'L': {
      const b = new Uint8Array(9);
      b[0] = tag;
      new DataView(b.buffer).setBigInt64(1, prop.value as bigint, true);

      return b;
    }

    case 'S':
    case 'R': {
      const payload = prop.kind === 'S' ? enc.encode(prop.value as string) : (prop.value as Uint8Array);
      const b = new Uint8Array(5 + payload.byteLength);
      b[0] = tag;
      new DataView(b.buffer).setUint32(1, payload.byteLength, true);
      b.set(payload, 5);

      return b;
    }

    case 'i':
    case 'f':
    case 'd':
    case 'l':
    case 'b': {
      const arr = prop.value as readonly number[] | readonly bigint[];
      const elemSize = prop.kind === 'b' ? 1 : prop.kind === 'i' || prop.kind === 'f' ? 4 : 8;
      const raw = new Uint8Array(arr.length * elemSize);
      const dv = new DataView(raw.buffer);

      for (let i = 0; i < arr.length; i++) {
        if (prop.kind === 'b') {
          dv.setUint8(i, Number(arr[i]));
        } else if (prop.kind === 'i') {
          dv.setInt32(i * 4, Number(arr[i]), true);
        } else if (prop.kind === 'f') {
          dv.setFloat32(i * 4, Number(arr[i]), true);
        } else if (prop.kind === 'd') {
          dv.setFloat64(i * 8, Number(arr[i]), true);
        } else {
          dv.setBigInt64(i * 8, BigInt(arr[i]!), true);
        }
      }

      const encoding = prop.compress === true ? 1 : 0;
      const payload = encoding === 1 ? Uint8Array.from(deflateSync(raw)) : raw;
      const b = new Uint8Array(13 + payload.byteLength);
      b[0] = tag;
      const header = new DataView(b.buffer);
      header.setUint32(1, arr.length, true);
      header.setUint32(5, encoding, true);
      header.setUint32(9, payload.byteLength, true);
      b.set(payload, 13);

      return b;
    }
  }
};

const concat = (parts: readonly Uint8Array[]): Uint8Array => {
  const total = parts.reduce((sum, p) => sum + p.byteLength, 0);
  const out = new Uint8Array(total);
  let offset = 0;

  for (const part of parts) {
    out.set(part, offset);
    offset += part.byteLength;
  }

  return out;
};

const encodeNode = (node: BinNode, startOffset: number): Uint8Array => {
  const nameBytes = enc.encode(node.name);
  const propParts = (node.props ?? []).map(encodeProp);
  const propPayload = concat(propParts);
  const headerAndProps = 13 + nameBytes.byteLength + propPayload.byteLength;
  const childParts: Uint8Array[] = [];
  let cursor = startOffset + headerAndProps;

  if (node.children !== undefined && node.children.length > 0) {
    for (const child of node.children) {
      const encoded = encodeNode(child, cursor);
      childParts.push(encoded);
      cursor += encoded.byteLength;
    }

    // 13-byte null sentinel terminating nested children
    childParts.push(new Uint8Array(13));
    cursor += 13;
  }

  const endOffset = cursor;
  const header = new Uint8Array(13);
  const dv = new DataView(header.buffer);
  dv.setUint32(0, endOffset, true);
  dv.setUint32(4, propParts.length, true);
  dv.setUint32(8, propPayload.byteLength, true);
  dv.setUint8(12, nameBytes.byteLength);

  return concat([header, nameBytes, propPayload, ...childParts]);
};

/** Build a valid deterministic FBX 7.4 binary file from node descriptors. */
export const buildFbxBinary = (nodes: readonly BinNode[], version = 7400): Uint8Array => {
  const header = new Uint8Array(27);
  header.set(FBX_BINARY_MAGIC, 0);
  new DataView(header.buffer).setUint32(23, version, true);
  const parts: Uint8Array[] = [header];
  let cursor = 27;

  for (const node of nodes) {
    const encoded = encodeNode(node, cursor);
    parts.push(encoded);
    cursor += encoded.byteLength;
  }

  // Top-level null sentinel
  parts.push(new Uint8Array(13));

  return concat(parts);
};

export const prop70Vec3 = (name: string, type: string, x: number, y: number, z: number): BinNode => ({
  name: 'P',
  props: [
    { kind: 'S', value: name },
    { kind: 'S', value: type },
    { kind: 'S', value: '' },
    { kind: 'S', value: 'A' },
    { kind: 'D', value: x },
    { kind: 'D', value: y },
    { kind: 'D', value: z },
  ],
});

export const prop70Num = (name: string, type: string, value: number): BinNode => ({
  name: 'P',
  props: [
    { kind: 'S', value: name },
    { kind: 'S', value: type },
    { kind: 'S', value: '' },
    { kind: 'S', value: '' },
    { kind: type === 'int' || type === 'enum' ? 'I' : 'D', value },
  ],
});

export const prop70BigInt = (name: string, type: string, value: bigint): BinNode => ({
  name: 'P',
  props: [
    { kind: 'S', value: name },
    { kind: 'S', value: type },
    { kind: 'S', value: '' },
    { kind: 'S', value: '' },
    { kind: 'L', value },
  ],
});

export const connOO = (childId: bigint, parentId: bigint): BinNode => ({
  name: 'C',
  props: [
    { kind: 'S', value: 'OO' },
    { kind: 'L', value: childId },
    { kind: 'L', value: parentId },
  ],
});

export const connOP = (childId: bigint, parentId: bigint, property: string): BinNode => ({
  name: 'C',
  props: [
    { kind: 'S', value: 'OP' },
    { kind: 'L', value: childId },
    { kind: 'L', value: parentId },
    { kind: 'S', value: property },
  ],
});

export const fbxHeaderNodes = (
  options: {
    readonly upAxis?: number;
    readonly upAxisSign?: number;
    readonly frontAxis?: number;
    readonly frontAxisSign?: number;
    readonly coordAxis?: number;
    readonly coordAxisSign?: number;
    readonly unitScaleFactor?: number;
    readonly timeMode?: number;
  } = {},
): BinNode[] => [
  {
    name: 'FBXHeaderExtension',
    children: [
      { name: 'FBXVersion', props: [{ kind: 'I', value: 7400 }] },
      { name: 'Creator', props: [{ kind: 'S', value: 'ExoJS Synthetic FBX 7.4 Test Builder' }] },
    ],
  },
  {
    name: 'GlobalSettings',
    children: [
      {
        name: 'Properties70',
        children: [
          prop70Num('UpAxis', 'int', options.upAxis ?? 1),
          prop70Num('UpAxisSign', 'int', options.upAxisSign ?? 1),
          prop70Num('FrontAxis', 'int', options.frontAxis ?? 2),
          prop70Num('FrontAxisSign', 'int', options.frontAxisSign ?? 1),
          prop70Num('CoordAxis', 'int', options.coordAxis ?? 0),
          prop70Num('CoordAxisSign', 'int', options.coordAxisSign ?? 1),
          prop70Num('UnitScaleFactor', 'double', options.unitScaleFactor ?? 100),
          prop70Num('TimeMode', 'enum', options.timeMode ?? 6), // 30 fps
        ],
      },
    ],
  },
];

export const ktime = (seconds: number): bigint => BigInt(Math.round(seconds * Number(FBX_KTIME_PER_SECOND)));

/** Minimal 1x1 valid RGBA PNG for embedded/external texture tests. */
export const TINY_PNG_BYTES = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00,
  0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0xf8, 0xcf,
  0xc0, 0xf0, 0x1f, 0x00, 0x05, 0x00, 0x01, 0xff, 0x89, 0x99, 0x3d, 0x1d, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60,
  0x82,
]);
