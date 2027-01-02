import { type BinNode, type BinProp, buildFbxBinary, connOO, connOP, fbxHeaderNodes, ktime, prop70BigInt } from './fbxTestData';

const s = (value: string): BinProp => ({ kind: 'S', value });
const i = (value: number): BinProp => ({ kind: 'I', value });
const l = (value: bigint): BinProp => ({ kind: 'L', value });
const d = (value: number): BinProp => ({ kind: 'D', value });

const INTEGER_TYPES: ReadonlySet<string> = new Set(['int', 'enum', 'bool']);

/** Properties70 entry; `int`, `enum` and `bool` values are written as int32, other numbers as doubles. */
export const p70 = (name: string, type: string, ...values: ReadonlyArray<number | string>): BinNode => ({
  name: 'P',
  props: [s(name), s(type), s(''), s('A'), ...values.map(v => (typeof v === 'string' ? s(v) : INTEGER_TYPES.has(type) ? i(v) : d(v)))],
});

export const object = (
  kind: string,
  id: number,
  name: string,
  subType: string,
  props: readonly BinNode[] = [],
  children: readonly BinNode[] = [],
): BinNode => ({
  name: kind,
  props: [l(BigInt(id)), s(`${name}\u0000\u0001${kind}`), s(subType)],
  children: [...(props.length === 0 ? [] : [{ name: 'Properties70', children: props }]), ...children],
});

export const geometry = (id: number, vertices: readonly number[], polygon: readonly number[], children: readonly BinNode[] = []): BinNode =>
  object(
    'Geometry',
    id,
    'Geo',
    'Mesh',
    [],
    [
      { name: 'Vertices', props: [{ kind: 'd', value: vertices, compress: true }] },
      { name: 'PolygonVertexIndex', props: [{ kind: 'i', value: polygon, compress: true }] },
      ...children,
    ],
  );

export const layer = (name: string, index: number, arrays: ReadonlyArray<readonly [string, readonly number[]]>): BinNode => ({
  name,
  props: [i(index)],
  children: [
    { name: 'MappingInformationType', props: [s('ByPolygonVertex')] },
    { name: 'ReferenceInformationType', props: [s('Direct')] },
    ...arrays.map(([key, value]): BinNode => ({ name: key, props: [{ kind: 'd', value, compress: true }] })),
  ],
});

export const scene = (objects: readonly BinNode[], connections: readonly BinNode[], version = 7400): Uint8Array =>
  buildFbxBinary(
    [
      ...fbxHeaderNodes({ timeMode: 6, unitScaleFactor: 100 }),
      { name: 'Objects', children: objects },
      { name: 'Connections', children: connections },
    ],
    version,
  );

/** One stack/layer/curve-node driving a single axis of `target.property`. */
export const animation = (
  target: number,
  property: string,
  keys: ReadonlyArray<readonly [seconds: number, value: number]>,
  flags: number,
  attributes: readonly [number, number, number, number],
): { readonly objects: BinNode[]; readonly connections: BinNode[] } => ({
  objects: [
    {
      name: 'AnimationStack',
      props: [l(900n), s('Take\u0000\u0001AnimStack'), s('')],
      children: [
        {
          name: 'Properties70',
          children: [prop70BigInt('LocalStart', 'KTime', ktime(0)), prop70BigInt('LocalStop', 'KTime', ktime(keys.at(-1)![0]))],
        },
      ],
    },
    { name: 'AnimationLayer', props: [l(901n), s('Base\u0000\u0001AnimLayer'), s('')] },
    { name: 'AnimationCurveNode', props: [l(902n), s('N\u0000\u0001AnimCurveNode'), s('')] },
    {
      name: 'AnimationCurve',
      props: [l(903n), s('\u0000\u0001AnimCurve'), s('')],
      children: [
        { name: 'KeyTime', props: [{ kind: 'l', value: keys.map(k => ktime(k[0])) }] },
        { name: 'KeyValueFloat', props: [{ kind: 'f', value: keys.map(k => k[1]) }] },
        { name: 'KeyAttrFlags', props: [{ kind: 'i', value: [flags] }] },
        { name: 'KeyAttrDataFloat', props: [{ kind: 'f', value: attributes }] },
        { name: 'KeyAttrRefCount', props: [{ kind: 'i', value: [keys.length] }] },
      ],
    },
  ],
  connections: [connOO(901n, 900n), connOO(902n, 901n), connOP(902n, BigInt(target), property), connOP(903n, 902n, 'd|X')],
});
