import { dataArray, dataRecord } from '#rendering/3d/assets/spatialAssetData';

import { fail, GLTF_LIMITS, integer, requireGltfValue } from './gltfChecks';

export { checkAbort, fail, GLTF_LIMITS, integer, requireGltfValue } from './gltfChecks';
export type GltfRecord = Readonly<Record<string, unknown>>;

/** Direct Loader input. External URI dependencies still use that Loader's ordinary scope. */
export interface GltfDocumentSource {
  readonly json: unknown;
  /** Buffers supplied by index. A missing entry is acquired from its declared URI. */
  readonly buffers?: ReadonlyArray<ArrayBuffer | undefined>;
}

/** Network and container sources are UTF-8 glTF JSON or GLB bytes. */
export type GltfSource = ArrayBuffer | GltfDocumentSource;

const arrayBufferDescriptor = Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, 'byteLength');

/** Intrinsic brand check accepts another realm's ArrayBuffer without invoking source properties. */
export const isGltfArrayBuffer = (value: unknown): value is ArrayBuffer => {
  try {
    if (arrayBufferDescriptor?.get === undefined) {
      return false;
    }

    arrayBufferDescriptor.get.call(value);

    return true;
  } catch {
    return false;
  }
};

/** Identifies a glTF issue by code and document path so an author can locate the offending field. */
export interface GltfDiagnostic {
  readonly code:
    | 'optional-extension'
    | 'decoder-fallback'
    | 'instance-fallback'
    | 'ignored-channel'
    | 'unused-attribute'
    | 'camera-metadata';
  readonly path: string;
  readonly message: string;
}

export const record = (value: unknown, path: string): GltfRecord => {
  try {
    return dataRecord(value, path);
  } catch {
    return fail(path, 'expected a plain data object without executable properties.');
  }
};

/** Check only extension slots on glTF objects, never keys inside opaque payloads or extras. */
export const declaredExtensions = (value: unknown, path: string, used: ReadonlySet<string>): string[] => {
  const keys = Object.keys(record(value, path));

  for (const key of keys) {
    if (!used.has(key)) {
      fail(`${path}.${key}`, `${key} must be listed in extensionsUsed.`);
    }
  }

  return keys;
};

export const array = (value: unknown, path: string, maximum: number, optional = false): readonly unknown[] => {
  if (optional && value === undefined) {
    return [];
  }

  try {
    return dataArray(value, path, maximum);
  } catch {
    return fail(path, `expected a dense data array with at most ${maximum} entries.`);
  }
};

export const records = (value: unknown, path: string, maximum: number, optional = true): readonly GltfRecord[] =>
  array(value, path, maximum, optional).map((entry, index) => record(entry, `${path}[${index}]`));

export const number = (value: unknown, path: string, minimum = -Infinity, maximum = Infinity): number => {
  if (typeof value !== 'number' || !Number.isFinite(Math.fround(value)) || value < minimum || value > maximum) {
    return fail(path, 'expected a finite number in the supported range.');
  }

  return value;
};

export const tuple = (value: unknown, path: string, length: number, fallback?: readonly number[]): readonly number[] => {
  if (value === undefined && fallback !== undefined) {
    return Object.freeze([...fallback]);
  }

  const entries = array(value, path, length);

  if (entries.length !== length) {
    return fail(path, `expected ${length} components.`);
  }

  return Object.freeze(entries.map((entry, index) => number(entry, `${path}[${index}]`)));
};

export const boolean = (value: unknown, path: string, fallback: boolean): boolean => {
  if (value === undefined) {
    return fallback;
  }

  if (typeof value !== 'boolean') {
    return fail(path, 'expected a boolean.');
  }

  return value;
};

export const string = (value: unknown, path: string, maximum = 4096): string => {
  if (typeof value !== 'string' || value.length > maximum) {
    return fail(path, 'expected a bounded string without control characters.');
  }

  for (let index = 0; index < value.length; index++) {
    if (value.charCodeAt(index) < 32) {
      return fail(path, 'expected a bounded string without control characters.');
    }
  }

  return value;
};

export const name = (value: unknown, path: string): string => (value === undefined ? '' : string(value, path));

export const reference = <T>(value: unknown, collection: readonly T[], path: string): T => {
  const index = integer(value, path, 0, collection.length - 1);

  return requireGltfValue(collection[index]);
};

export const optionalIndex = (value: unknown, count: number, path: string): number | undefined =>
  value === undefined ? undefined : integer(value, path, 0, count - 1);

/** Checked aggregate allocations; prevents sparse accessors and conversion from amplifying a small input without bounds. */
export class DecodeBudget {
  private _bytes = 0;

  public add(bytes: number, path: string): void {
    if (!Number.isSafeInteger(bytes) || bytes < 0 || bytes > GLTF_LIMITS.decodedBytes - this._bytes) {
      fail(path, `decoded resource budget exceeds ${GLTF_LIMITS.decodedBytes} bytes.`, 'limit');
    }

    this._bytes += bytes;
  }

  public get bytes(): number {
    return this._bytes;
  }

  public get remaining(): number {
    return GLTF_LIMITS.decodedBytes - this._bytes;
  }
}
