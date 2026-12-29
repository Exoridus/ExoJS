import type { SpatialVertexAttribute } from '#Geometry3D';
import { geometryAttributes, geometryVertexCount, VERTEX3D_STRIDE } from '#geometryLayout';
import type { SpatialMaterialOptions } from '#Material3D';
import type { BillboardMode } from '#spatialTypes';

export interface SpatialGeometryData {
  readonly format: 'exojs-geometry3d';
  readonly version: 1;
  readonly vertices: readonly number[];
  readonly indices: readonly number[];
  readonly label?: string;
  readonly stride?: number;
  readonly attributes?: readonly SpatialVertexAttribute[];
}

export interface SpatialMaterialData extends Omit<SpatialMaterialOptions, 'texture' | 'shader'> {
  readonly format: 'exojs-material3d';
  readonly version: 1;
  /** Native Loader texture source, relative to this asset file. */
  readonly texture?: string;
  readonly uvTransform?: readonly [number, number, number, number];
}

export interface SpatialPrefabNodeData {
  readonly id: string;
  readonly kind: 'node' | 'mesh' | 'sprite';
  readonly parent?: string;
  readonly name?: string;
  readonly geometry?: string;
  readonly material?: string;
  readonly position?: readonly [number, number, number];
  readonly rotation?: readonly [number, number, number, number];
  readonly scale?: readonly [number, number, number];
  readonly visible?: boolean;
  readonly width?: number;
  readonly height?: number;
  readonly billboard?: BillboardMode;
}

export interface SpatialPrefabData {
  readonly format: 'exojs-spatial-prefab';
  readonly version: 1;
  readonly geometries: Readonly<Record<string, SpatialGeometryData>>;
  readonly materials: Readonly<Record<string, SpatialMaterialData>>;
  readonly nodes: readonly SpatialPrefabNodeData[];
}

const reserved = new Set(['__proto__', 'prototype', 'constructor']);

/** @internal */
export const dataRecord = (value: unknown, path: string, allowed?: readonly string[]): Record<string, unknown> => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new TypeError(`${path} must be a plain data object.`);
  }

  const prototype: unknown = Object.getPrototypeOf(value);

  if (prototype !== Object.prototype && prototype !== null) {
    throw new TypeError(`${path} must be a plain data object.`);
  }

  if (Object.getOwnPropertySymbols(value).length > 0) {
    throw new TypeError(`${path} cannot contain symbolic fields.`);
  }

  for (const [key, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(value))) {
    if (reserved.has(key) || !('value' in descriptor) || (allowed !== undefined && !allowed.includes(key))) {
      throw new TypeError(`${path}.${key} is not a supported declarative field.`);
    }
  }

  return value as Record<string, unknown>;
};

/** @internal */
export const dataName = (value: unknown, path: string): string => {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > 128 ||
    !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(value) ||
    reserved.has(value)
  ) {
    throw new TypeError(`${path} must be a bounded resource identifier.`);
  }

  return value;
};

/** @internal */
export const dataString = (value: unknown, path: string, maximum = 2048): string => {
  if (typeof value !== 'string' || value.length === 0 || value.length > maximum) {
    throw new TypeError(`${path} must be a nonempty bounded string.`);
  }

  for (let index = 0; index < value.length; index++) {
    if (value.charCodeAt(index) < 32) {
      throw new TypeError(`${path} cannot contain control characters.`);
    }
  }

  return value;
};

/** @internal */
export const dataNumber = (value: unknown, path: string): number => {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new TypeError(`${path} must be a finite number.`);
  }

  return value;
};

/** @internal */
export const dataArray = (value: unknown, path: string, maximum: number): readonly unknown[] => {
  if (
    !Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Array.prototype ||
    value.length > maximum ||
    Object.getOwnPropertySymbols(value).length > 0
  ) {
    throw new TypeError(`${path} must be a bounded data array.`);
  }

  for (const key of Object.getOwnPropertyNames(value)) {
    if (key !== 'length' && (!/^(?:0|[1-9][0-9]*)$/.test(key) || Number(key) >= value.length)) {
      throw new TypeError(`${path} cannot contain named fields.`);
    }
  }

  for (let index = 0; index < value.length; index++) {
    const descriptor = Object.getOwnPropertyDescriptor(value, index);

    if (descriptor === undefined || !('value' in descriptor)) {
      throw new TypeError(`${path} must contain dense data values.`);
    }
  }

  return value;
};

/** @internal */
export function dataTuple(value: unknown, path: string, length: 3): readonly [number, number, number];
export function dataTuple(value: unknown, path: string, length: 4): readonly [number, number, number, number];

export function dataTuple(value: unknown, path: string, length: number): readonly number[] {
  const array = dataArray(value, path, length);

  if (array.length !== length) {
    throw new TypeError(`${path} must have ${length} components.`);
  }

  return Object.freeze(array.map((entry, index) => dataNumber(entry, `${path}[${index}]`)));
}

/** @internal */
export const dataHeader = (record: Record<string, unknown>, format: string): void => {
  if (record.format !== format || record.version !== 1) {
    throw new TypeError(`Expected ${format} format version 1.`);
  }
};

// Prefab loading visits geometry during dependency discovery, construction and
// materialization. Only our own deeply frozen snapshots can skip another copy.
const geometrySnapshots = new WeakSet<object>();

/** @internal */
export const readGeometryData = (input: unknown): SpatialGeometryData => {
  if (typeof input === 'object' && input !== null && geometrySnapshots.has(input)) {
    return input as SpatialGeometryData;
  }

  const data = dataRecord(input, 'geometry', ['format', 'version', 'vertices', 'indices', 'label', 'stride', 'attributes']);
  dataHeader(data, 'exojs-geometry3d');
  const stride = data.stride === undefined ? VERTEX3D_STRIDE : dataNumber(data.stride, 'geometry.stride');
  const attributes: SpatialVertexAttribute[] | undefined =
    data.attributes === undefined
      ? undefined
      : dataArray(data.attributes, 'geometry.attributes', 11).map(value => {
          const attribute = dataRecord(value, 'attribute', ['location', 'components', 'offset']);
          const components = dataNumber(attribute.components, 'attribute.components');

          if (components !== 1 && components !== 2 && components !== 3 && components !== 4) {
            throw new RangeError('Attribute components must be in [1,4].');
          }

          return {
            location: dataNumber(attribute.location, 'attribute.location'),
            components,
            offset: dataNumber(attribute.offset, 'attribute.offset'),
          };
        });

  const layout = geometryAttributes(stride, attributes);
  const vertexData = dataArray(data.vertices, 'geometry.vertices', 12_582_912);
  const indexData = dataArray(data.indices, 'geometry.indices', 3_145_728);
  const count = geometryVertexCount(stride, vertexData.length, indexData.length);
  const vertices = vertexData.map((value, index) => {
    if (typeof value !== 'number' || !Number.isFinite(Math.fround(value))) {
      throw new RangeError(`geometry.vertices[${index}] must be finite in Float32.`);
    }

    return value;
  });

  const indices = indexData.map((value, index) => {
    const number = dataNumber(value, `indices[${index}]`);

    if (!Number.isSafeInteger(number) || number < 0 || number > 0xffff_ffff) {
      throw new RangeError('Geometry indices must be unsigned integers.');
    }

    // Check before requesting prefab textures or narrowing the indices to Uint16.
    if (number >= count) {
      throw new RangeError('Geometry index is outside the vertex array.');
    }

    return number;
  });
  const snapshot: SpatialGeometryData = Object.freeze({
    format: 'exojs-geometry3d',
    version: 1,
    vertices: Object.freeze(vertices),
    indices: Object.freeze(indices),
    ...(data.label === undefined ? {} : { label: dataString(data.label, 'geometry.label', 256) }),
    ...(data.stride === undefined ? {} : { stride }),
    ...(attributes === undefined ? {} : { attributes: layout }),
  });
  geometrySnapshots.add(snapshot);

  return snapshot;
};

const materialKeys = [
  'format',
  'version',
  'texture',
  'uvTransform',
  'color',
  'opacity',
  'transparency',
  'cullMode',
  'emissive',
  'specular',
  'receiveShadow',
  'castShadow',
  'unlit',
] as const;

/** @internal */
export const readMaterialData = (input: unknown): SpatialMaterialData => {
  const data = dataRecord(input, 'material', materialKeys);
  dataHeader(data, 'exojs-material3d');
  const copy: Record<string, unknown> = { format: 'exojs-material3d', version: 1 };

  for (const key of ['color', 'opacity', 'emissive', 'specular'] as const) {
    if (data[key] !== undefined) {
      copy[key] = dataNumber(data[key], `material.${key}`);
    }
  }

  for (const key of ['receiveShadow', 'castShadow', 'unlit'] as const) {
    if (data[key] !== undefined) {
      if (typeof data[key] !== 'boolean') {
        throw new TypeError(`material.${key} must be boolean.`);
      }

      copy[key] = data[key];
    }
  }

  if (data.texture !== undefined) {
    copy.texture = dataString(data.texture, 'material.texture');
  }

  if (data.transparency !== undefined) {
    if (!['opaque', 'cutout', 'sorted', 'wboit'].includes(data.transparency as string)) {
      throw new TypeError('Invalid material transparency.');
    }

    copy.transparency = data.transparency;
  }

  if (data.cullMode !== undefined) {
    if (!['none', 'front', 'back'].includes(data.cullMode as string)) {
      throw new TypeError('Invalid material cull mode.');
    }

    copy.cullMode = data.cullMode;
  }

  if (data.uvTransform !== undefined) {
    copy.uvTransform = dataTuple(data.uvTransform, 'material.uvTransform', 4);
  }

  return Object.freeze(copy) as unknown as SpatialMaterialData;
};

/** Resolve dependency locations through the Loader, preserving its base-path ownership. @internal */
export const resolveSpatialAssetSource = (reference: string, base: string): string => {
  if (/^(?:[a-z][a-z\d+.-]*:|\/\/|\/)/i.test(reference)) {
    return reference;
  }

  if (/^[a-z][a-z\d+.-]*:/i.test(base)) {
    return new URL(reference, base).href;
  }

  if (base.startsWith('//')) {
    return new URL(reference, `https:${base}`).href.slice('https:'.length);
  }

  const origin = 'https://exojs.invalid/';
  const path = new URL(reference, origin + base.replace(/^\/+/, '')).href.slice(origin.length);

  return base.startsWith('/') ? `/${path}` : path;
};
