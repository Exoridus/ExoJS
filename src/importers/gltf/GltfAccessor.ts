import {
  DecodeBudget,
  fail,
  GLTF_LIMITS,
  type GltfRecord,
  integer,
  number,
  optionalIndex,
  record,
  reference,
  requireGltfValue,
  tuple,
} from './gltfData';

/** Holds decoded accessor components in a typed array whose element type matches the component representation. */
export type GltfComponentArray = Int8Array | Uint8Array | Int16Array | Uint16Array | Uint32Array | Float32Array;
/** Numeric glTF component code for an accessor. For example, 5126 denotes floating-point components. */
export type GltfComponentType = 5120 | 5121 | 5122 | 5123 | 5125 | 5126;
/** Describes how components form a scalar, vector or matrix in a glTF accessor. */
export type GltfAccessorType = 'SCALAR' | 'VEC2' | 'VEC3' | 'VEC4' | 'MAT2' | 'MAT3' | 'MAT4';

/** Source layout is retained even when the native vertex format requires repacking. */
export interface GltfAccessorLayout {
  readonly bufferView: number | undefined;
  readonly byteOffset: number;
  readonly byteStride: number;
  readonly elementBytes: number;
  readonly componentType: GltfComponentType;
  readonly normalized: boolean;
  readonly sparse: boolean;
}

/** Validated source buffer view used during decoding; it is not retained by GltfModel. */
export interface GltfBufferView {
  readonly index: number;
  readonly bytes: DataView;
  readonly byteOffset: number;
  readonly byteLength: number;
  readonly byteStride: number | undefined;
  readonly target: number | undefined;
  /** @internal */
  readonly approximateBounds?: true;
  usage: 'attribute' | 'indices' | 'animation' | 'skin' | 'image' | 'sparse' | undefined;
}

const sizes = new Map<GltfComponentType, number>([
  [5120, 1],
  [5121, 1],
  [5122, 2],
  [5123, 2],
  [5125, 4],
  [5126, 4],
]);
const dimensions = new Map<GltfAccessorType, readonly [number, number]>([
  ['SCALAR', [1, 1]],
  ['VEC2', [2, 1]],
  ['VEC3', [3, 1]],
  ['VEC4', [4, 1]],
  ['MAT2', [2, 2]],
  ['MAT3', [3, 3]],
  ['MAT4', [4, 4]],
]);

interface SparseAccessor {
  readonly indices: Uint32Array | undefined;
  readonly values: GltfBufferView | undefined;
  readonly valueOffset: number;
}

const componentArray = (type: GltfComponentType, count: number): GltfComponentArray => {
  switch (type) {
    case 5120:
      return new Int8Array(count);
    case 5121:
      return new Uint8Array(count);
    case 5122:
      return new Int16Array(count);
    case 5123:
      return new Uint16Array(count);
    case 5125:
      return new Uint32Array(count);
    case 5126:
      return new Float32Array(count);
  }
};

const rawComponent = (view: DataView, offset: number, type: GltfComponentType): number => {
  switch (type) {
    case 5120:
      return view.getInt8(offset);
    case 5121:
      return view.getUint8(offset);
    case 5122:
      return view.getInt16(offset, true);
    case 5123:
      return view.getUint16(offset, true);
    case 5125:
      return view.getUint32(offset, true);
    case 5126:
      return view.getFloat32(offset, true);
  }
};

const normalize = (value: number, type: GltfComponentType): number => {
  switch (type) {
    case 5120:
      return Math.max(value / 127, -1);
    case 5121:
      return value / 255;
    case 5122:
      return Math.max(value / 32767, -1);
    case 5123:
      return value / 65535;
    default:
      return value;
  }
};

/** Decoder accessors retain compact component data; GltfModel keeps only metadata after native construction. */
export class GltfAccessor {
  public readonly count: number;
  public readonly components: number;
  public readonly type: GltfAccessorType;
  public readonly layout: GltfAccessorLayout;
  public readonly min: readonly number[] | undefined;
  public readonly max: readonly number[] | undefined;

  private readonly _view: GltfBufferView | undefined;
  private readonly _componentBytes: number;
  private readonly _columnStride: number;
  private readonly _rows: number;
  private readonly _span: number;
  private readonly _sparseIndices: Uint32Array | undefined;
  private readonly _sparseValues: GltfBufferView | undefined;
  private readonly _sparseValueOffset: number;

  /** Standalone validated accessor over supplied views. Model decoding supplies one aggregate budget for all accessors. */
  public constructor(
    source: GltfRecord,
    views: readonly GltfBufferView[],
    private readonly _path = 'accessor',
    private readonly _budget = new DecodeBudget(),
  ) {
    const componentType = integer(source.componentType, `${_path}.componentType`) as GltfComponentType;
    const type = source.type as GltfAccessorType;

    if (!sizes.has(componentType) || typeof type !== 'string' || !dimensions.has(type)) {
      fail(_path, 'unsupported accessor component or shape.');
    }

    this.type = type;
    this.count = integer(source.count, `${_path}.count`, 1, GLTF_LIMITS.accessorElements);
    const [rows, columns] = requireGltfValue(dimensions.get(type));
    this._rows = rows;
    this.components = rows * columns;
    this._componentBytes = requireGltfValue(sizes.get(componentType));
    this._columnStride = columns === 1 ? rows * this._componentBytes : Math.ceil((rows * this._componentBytes) / 4) * 4;
    const elementBytes = this._columnStride * columns;
    this._span = this._columnStride * (columns - 1) + rows * this._componentBytes;
    const viewIndex = optionalIndex(source.bufferView, views.length, `${_path}.bufferView`);
    this._view = viewIndex === undefined ? undefined : views[viewIndex];
    const byteOffset = source.byteOffset === undefined ? 0 : integer(source.byteOffset, `${_path}.byteOffset`);
    const byteStride = this._view?.byteStride ?? elementBytes;
    const normalized = source.normalized === true;

    this._validateLayout(source, componentType, columns, byteOffset, byteStride, elementBytes, normalized);

    // Charge logical source components as well as materialized copies: an all-zero
    // accessor is still bounded work even though it has no backing buffer.
    _budget.add(this.count * this.components * this._componentBytes, _path);
    this.layout = Object.freeze({
      bufferView: viewIndex,
      byteOffset,
      byteStride,
      elementBytes,
      componentType,
      normalized,
      sparse: source.sparse !== undefined,
    });
    this.min = source.min === undefined ? undefined : tuple(source.min, `${_path}.min`, this.components);
    this.max = source.max === undefined ? undefined : tuple(source.max, `${_path}.max`, this.components);

    const sparse = this._readSparse(source.sparse, views, columns, elementBytes);
    this._sparseIndices = sparse.indices;
    this._sparseValues = sparse.values;
    this._sparseValueOffset = sparse.valueOffset;

    this._validateValues();
  }

  private _validateLayout(
    source: GltfRecord,
    componentType: GltfComponentType,
    columns: number,
    byteOffset: number,
    byteStride: number,
    elementBytes: number,
    normalized: boolean,
  ): void {
    if (
      (source.normalized !== undefined && typeof source.normalized !== 'boolean') ||
      (normalized && (componentType === 5125 || componentType === 5126))
    ) {
      fail(`${this._path}.normalized`, 'normalization requires signed or unsigned 8-bit/16-bit components.');
    }

    const view = this._view;

    if (view === undefined && source.byteOffset !== undefined) {
      fail(`${this._path}.byteOffset`, 'an accessor without a buffer view cannot have a byte offset.');
    }

    const offset = (view === undefined ? 0 : view.byteOffset) + byteOffset;

    if (
      byteOffset % this._componentBytes !== 0 ||
      offset % this._componentBytes !== 0 ||
      byteStride % this._componentBytes !== 0 ||
      byteStride < elementBytes ||
      (columns > 1 && offset % 4 !== 0)
    ) {
      fail(this._path, 'accessor offset, column alignment or stride is invalid.');
    }

    if (view !== undefined && this._span + byteStride * (this.count - 1) > view.byteLength - byteOffset) {
      fail(this._path, 'accessor range exceeds its buffer view.');
    }
  }

  private _validateSparseRanges(
    indexView: GltfBufferView,
    valueView: GltfBufferView,
    indexOffset: number,
    valueOffset: number,
    indexBytes: number,
    count: number,
    columns: number,
    elementBytes: number,
  ): void {
    if (
      indexOffset % indexBytes !== 0 ||
      (indexView.byteOffset + indexOffset) % indexBytes !== 0 ||
      valueOffset % this._componentBytes !== 0 ||
      (valueView.byteOffset + valueOffset) % this._componentBytes !== 0 ||
      (columns > 1 && (valueView.byteOffset + valueOffset) % 4 !== 0) ||
      count * indexBytes > indexView.byteLength - indexOffset ||
      elementBytes * (count - 1) + this._span > valueView.byteLength - valueOffset
    ) {
      fail(`${this._path}.sparse`, 'sparse range or alignment is invalid.');
    }
  }

  private _readSparse(source: unknown, views: readonly GltfBufferView[], columns: number, elementBytes: number): SparseAccessor {
    if (source === undefined) {
      return { indices: undefined, values: undefined, valueOffset: 0 };
    }

    const sparse = record(source, `${this._path}.sparse`);
    const count = integer(sparse.count, `${this._path}.sparse.count`, 1, this.count);
    const indices = record(sparse.indices, `${this._path}.sparse.indices`);
    const values = record(sparse.values, `${this._path}.sparse.values`);
    const indexView = reference(indices.bufferView, views, `${this._path}.sparse.indices.bufferView`);
    const valueView = reference(values.bufferView, views, `${this._path}.sparse.values.bufferView`);
    const indexType = integer(indices.componentType, `${this._path}.sparse.indices.componentType`) as GltfComponentType;

    if (indexType !== 5121 && indexType !== 5123 && indexType !== 5125) {
      fail(`${this._path}.sparse.indices.componentType`, 'sparse indices must be unsigned integers.');
    }

    const indexBytes = requireGltfValue(sizes.get(indexType));
    const indexOffset = indices.byteOffset === undefined ? 0 : integer(indices.byteOffset, `${this._path}.sparse.indices.byteOffset`);
    const valueOffset = values.byteOffset === undefined ? 0 : integer(values.byteOffset, `${this._path}.sparse.values.byteOffset`);

    for (const view of [indexView, valueView]) {
      if (view.byteStride !== undefined || view.target !== undefined || (view.usage !== undefined && view.usage !== 'sparse')) {
        fail(`${this._path}.sparse`, 'sparse buffer views cannot have target, stride or another data usage.');
      }

      view.usage = 'sparse';
    }

    this._validateSparseRanges(indexView, valueView, indexOffset, valueOffset, indexBytes, count, columns, elementBytes);

    this._budget.add(count * 4, `${this._path}.sparse.indices`);
    const decodedIndices = new Uint32Array(count);

    for (let index = 0; index < count; index++) {
      const value = rawComponent(indexView.bytes, indexOffset + index * indexBytes, indexType);

      if (value >= this.count || (index > 0 && value <= requireGltfValue(decodedIndices[index - 1]))) {
        fail(`${this._path}.sparse.indices`, 'indices must be strictly increasing and within the accessor count.');
      }

      decodedIndices[index] = value;
    }

    return { indices: decodedIndices, values: valueView, valueOffset };
  }

  /** Read one normalized component without expanding an interleaved or sparse accessor. */
  public get(element: number, component = 0): number {
    const value = this.getRaw(element, component);

    return this.layout.normalized ? normalize(value, this.layout.componentType) : value;
  }

  /** Read one source component before normalized integer conversion. */
  public getRaw(element: number, component = 0): number {
    if (
      !Number.isInteger(element) ||
      element < 0 ||
      element >= this.count ||
      !Number.isInteger(component) ||
      component < 0 ||
      component >= this.components
    ) {
      return fail(this._path, 'component read exceeds the accessor.');
    }

    const componentOffset =
      component < this._rows
        ? component * this._componentBytes
        : Math.floor(component / this._rows) * this._columnStride + (component % this._rows) * this._componentBytes;
    const sparse = this._sparseIndices;

    if (sparse !== undefined) {
      let low = 0;
      let high = sparse.length - 1;

      while (low <= high) {
        const middle = (low + high) >>> 1;
        const index = requireGltfValue(sparse[middle]);

        if (index === element) {
          return rawComponent(
            requireGltfValue(this._sparseValues).bytes,
            this._sparseValueOffset + middle * this.layout.elementBytes + componentOffset,
            this.layout.componentType,
          );
        }

        if (index < element) {
          low = middle + 1;
        } else {
          high = middle - 1;
        }
      }
    }

    return this._view === undefined
      ? 0
      : rawComponent(
          this._view.bytes,
          this.layout.byteOffset + element * this.layout.byteStride + componentOffset,
          this.layout.componentType,
        );
  }

  /** A detached compact copy with the source integer/float component type. */
  public copyArray(): GltfComponentArray {
    const out = componentArray(this.layout.componentType, this.count * this.components);
    this._copy(out, false);

    return out;
  }

  /** A detached contiguous copy, with normalized components converted to floats. */
  public copyFloat32(): Float32Array {
    const out = new Float32Array(this.count * this.components);
    this._copy(out, true);

    return out;
  }

  /** Factory-owned copies participate in the aggregate decoded memory budget. @internal */
  public allocateFloat32(): Float32Array {
    this._budget.add(this.count * this.components * 4, this._path);

    return this.copyFloat32();
  }

  /** Enforce glTF buffer-view usage and alignment after its semantic is known. @internal */
  public use(kind: NonNullable<GltfBufferView['usage']>): void {
    const view = this._view;

    if (view === undefined) {
      return;
    }

    if (view.usage !== undefined && view.usage !== kind) {
      fail(`${this._path}.bufferView`, `one buffer view cannot mix ${view.usage} and ${kind} data.`);
    }

    if (kind === 'attribute') {
      if (this.layout.byteOffset % 4 !== 0 || this.layout.byteStride % 4 !== 0 || (view.target !== undefined && view.target !== 34962)) {
        fail(this._path, 'vertex attributes require four-byte alignment and ARRAY_BUFFER target.');
      }
    } else if (view.byteStride !== undefined || (view.target !== undefined && (kind !== 'indices' || view.target !== 34963))) {
      fail(`${this._path}.bufferView`, 'only vertex attributes may be strided; buffer target must match its usage.');
    }

    view.usage = kind;
  }

  private _copy(out: GltfComponentArray, normalized: boolean): void {
    let offset = 0;

    for (let element = 0; element < this.count; element++) {
      for (let component = 0; component < this.components; component++) {
        out[offset++] = normalized ? this.get(element, component) : this.getRaw(element, component);
      }
    }
  }

  private _validateValues(): void {
    // Integer components are finite by construction. Layout and sparse ranges are already checked.
    if (this.min === undefined && this.max === undefined && this.layout.componentType !== 5126) {
      return;
    }

    const actualMin = Array<number>(this.components).fill(Infinity);
    const actualMax = Array<number>(this.components).fill(-Infinity);

    for (let element = 0; element < this.count; element++) {
      for (let component = 0; component < this.components; component++) {
        const value = this.getRaw(element, component);

        if (!Number.isFinite(value)) {
          fail(this._path, 'accessor contains a non-finite value.');
        }

        actualMin[component] = Math.min(requireGltfValue(actualMin[component]), value);
        actualMax[component] = Math.max(requireGltfValue(actualMax[component]), value);
      }
    }

    for (let component = 0; component < this.components; component++) {
      for (const [declared, actual, label] of [
        [this.min, actualMin, 'min'],
        [this.max, actualMax, 'max'],
      ] as const) {
        if (declared !== undefined) {
          const value = number(declared[component], `${this._path}.${label}`);
          const rounded = this.layout.componentType === 5126 ? Math.fround(value) : value;

          if (rounded !== actual[component] && this._view?.approximateBounds !== true && this._sparseValues?.approximateBounds !== true) {
            fail(`${this._path}.${label}`, 'declared bounds do not match accessor values.');
          }
        }
      }
    }
  }
}

/** Validate supplied buffer view ranges for standalone accessor inspection or model decoding. */
export const readGltfBufferViews = (sources: readonly GltfRecord[], buffers: readonly ArrayBuffer[]): readonly GltfBufferView[] =>
  sources.map((source, index) => readGltfBufferView(source, index, buffers));

/** @internal */
export const readGltfBufferView = (
  source: GltfRecord,
  index: number,
  buffers: readonly ArrayBuffer[],
  decoded?: Uint8Array,
  approximateBounds = false,
): GltfBufferView => {
  const path = `bufferViews[${index}]`;
  const buffer = reference(source.buffer, buffers, `${path}.buffer`);
  const byteOffset = source.byteOffset === undefined ? 0 : integer(source.byteOffset, `${path}.byteOffset`);
  const byteLength = integer(source.byteLength, `${path}.byteLength`, 1, GLTF_LIMITS.bufferBytes);
  const byteStride = source.byteStride === undefined ? undefined : integer(source.byteStride, `${path}.byteStride`, 4, 252);
  const target = source.target === undefined ? undefined : integer(source.target, `${path}.target`);

  if (
    (decoded === undefined ? byteLength > buffer.byteLength - byteOffset : byteLength !== decoded.byteLength) ||
    (byteStride !== undefined && byteStride % 4 !== 0)
  ) {
    fail(path, 'buffer view range or stride is invalid.');
  }

  if (target !== undefined && target !== 34962 && target !== 34963) {
    fail(`${path}.target`, 'expected ARRAY_BUFFER or ELEMENT_ARRAY_BUFFER.');
  }

  const bytes =
    decoded === undefined ? new DataView(buffer, byteOffset, byteLength) : new DataView(decoded.buffer, decoded.byteOffset, byteLength);

  return {
    index,
    bytes,
    byteOffset,
    byteLength,
    byteStride,
    target,
    usage: undefined,
    ...(approximateBounds && { approximateBounds: true }),
  };
};
