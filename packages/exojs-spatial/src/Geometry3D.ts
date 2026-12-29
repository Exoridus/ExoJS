import { Signal } from '@codexo/exojs';
import { Box3 } from '@codexo/exojs/math';

import { dispatchResourceSignal } from './resourceSignals';

/** Native spatial vertex layout: position3, normal3, UV2, linear color4. */
export const VERTEX3D_FLOATS = 12;
export const VERTEX3D_STRIDE = VERTEX3D_FLOATS * 4;

export interface SpatialVertexAttribute {
  readonly location: number;
  readonly components: 1 | 2 | 3 | 4;
  readonly offset: number;
}

export interface SpatialGeometryLayout {
  /** Bytes per vertex. The first 48 bytes retain the standard attributes. */
  readonly stride?: number;
  readonly attributes?: readonly SpatialVertexAttribute[];
}

let nextGeometryId = 1;

/** Indexed triangle geometry, shared by meshes and instance populations. Arrays are borrowed until replacement or destruction. */
export class Geometry3D {
  public readonly id = nextGeometryId++;
  public readonly onChanged = Signal._createIndexed();
  public readonly onDestroy = Signal._createIndexed();
  public readonly localBounds = new Box3();
  public readonly label: string;
  public readonly stride: number;
  public readonly attributes: readonly SpatialVertexAttribute[];

  private _vertices: Float32Array;
  private _indices: Uint16Array | Uint32Array;
  private _version = 1;
  private _destroyed = false;
  private _immutable = false;
  private _boundingRadius = 0;

  public constructor(vertices: Float32Array, indices: Uint16Array | Uint32Array, label = 'geometry3d', layout: SpatialGeometryLayout = {}) {
    this.stride = layout.stride ?? VERTEX3D_STRIDE;

    if (!Number.isInteger(this.stride) || this.stride < VERTEX3D_STRIDE || this.stride > 2048 || this.stride % 4 !== 0) {
      throw new RangeError('Geometry stride must be a multiple of four in [48, 2048].');
    }

    const locations = new Set<number>();
    this.attributes = Object.freeze(
      (layout.attributes ?? []).map(attribute => {
        const { location, components, offset } = attribute;

        if (
          !Number.isInteger(location) ||
          location < 5 ||
          location > 15 ||
          locations.has(location) ||
          ![1, 2, 3, 4].includes(components) ||
          !Number.isInteger(offset) ||
          offset < 48 ||
          offset % 4 !== 0 ||
          offset + components * 4 > this.stride
        ) {
          throw new RangeError('Invalid or overlapping built-in spatial vertex attribute.');
        }

        locations.add(location);

        return Object.freeze({ location, components, offset });
      }),
    );
    Geometry3D._validate(vertices, indices, this.stride);
    this._vertices = vertices;
    this._indices = indices;
    this.label = label;
    this._updateBounds();
  }

  /** @internal Mark a shared built-in primitive immutable and indestructible. */
  public static _markImmutable<T extends Geometry3D>(geometry: T): T {
    geometry._immutable = true;
    Object.freeze(geometry.localBounds.min);
    Object.freeze(geometry.localBounds.max);
    Object.freeze(geometry.localBounds);

    return geometry;
  }

  /** @internal */
  public get _isImmutable(): boolean {
    return this._immutable;
  }

  /** @internal Read-only direct buffer access for internal renderers and raycasters. */
  public get _rawVertices(): Float32Array {
    return this._vertices;
  }

  /** @internal Read-only direct index access for internal renderers and raycasters. */
  public get _rawIndices(): Uint16Array | Uint32Array {
    return this._indices;
  }

  public get vertices(): Float32Array {
    return this._immutable ? new Float32Array(this._vertices) : this._vertices;
  }

  public get indices(): Uint16Array | Uint32Array {
    if (!this._immutable) {
      return this._indices;
    }

    return this._indices instanceof Uint32Array ? new Uint32Array(this._indices) : new Uint16Array(this._indices);
  }

  public get vertexCount(): number {
    return this._vertices.byteLength / this.stride;
  }

  public get indexCount(): number {
    return this._indices.length;
  }

  public get version(): number {
    return this._version;
  }

  public get destroyed(): boolean {
    return this._destroyed;
  }

  /** Radius about the geometry origin, conservative for every vertex, including displaced geometry. */
  public get boundingRadius(): number {
    return this._boundingRadius;
  }

  /** Notify after editing borrowed arrays, or atomically replace them. GPU storage is refreshed on the next draw. */
  public update(vertices = this._vertices, indices = this._indices): this {
    if (this._immutable) {
      throw new Error('Cannot update a shared built-in Geometry3D.');
    }

    if (this._destroyed) {
      throw new Error('Cannot update destroyed Geometry3D.');
    }

    Geometry3D._validate(vertices, indices, this.stride);
    this._vertices = vertices;
    this._indices = indices;
    this._updateBounds();
    this._version++;
    dispatchResourceSignal(this.onChanged);

    return this;
  }

  /** Releases renderer-owned copies. Meshes borrow geometry and do not destroy it. Built-in shared primitives ignore destroy. */
  public destroy(): void {
    if (this._destroyed || this._immutable) {
      return;
    }

    this._destroyed = true;

    try {
      dispatchResourceSignal(this.onDestroy);
    } finally {
      this.onDestroy.destroy();
      this.onChanged.destroy();
    }
  }

  private _updateBounds(): void {
    const min = this.localBounds.min;
    const max = this.localBounds.max;
    let minX = Infinity;
    let minY = Infinity;
    let minZ = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let maxZ = -Infinity;
    let radiusSquared = 0;

    for (let offset = 0; offset < this._vertices.length; offset += this.stride / 4) {
      const x = this._vertices[offset]!;
      const y = this._vertices[offset + 1]!;
      const z = this._vertices[offset + 2]!;

      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      minZ = Math.min(minZ, z);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, y);
      maxZ = Math.max(maxZ, z);
      radiusSquared = Math.max(radiusSquared, x * x + y * y + z * z);
    }

    min.set(minX, minY, minZ);
    max.set(maxX, maxY, maxZ);
    // Validated Float32 positions have squared lengths within double range.
    // Round the one final norm outward so every vertex remains enclosed.
    this._boundingRadius = Math.sqrt(radiusSquared) * (1 + 4 * Number.EPSILON);
  }

  private static _validate(vertices: Float32Array, indices: Uint16Array | Uint32Array, stride: number): void {
    if (!(vertices instanceof Float32Array) || vertices.byteLength % stride !== 0) {
      throw new RangeError('Geometry3D vertices must contain complete vertices for its declared stride.');
    }

    if (!(indices instanceof Uint16Array || indices instanceof Uint32Array) || indices.length % 3 !== 0) {
      throw new RangeError('Geometry3D indices must contain complete indexed triangles.');
    }

    for (const value of vertices) {
      if (!Number.isFinite(value)) {
        throw new RangeError('Geometry3D attributes must be finite.');
      }
    }

    const count = vertices.byteLength / stride;

    for (const index of indices) {
      if (index >= count) {
        throw new RangeError('Geometry3D index exceeds the vertex count.');
      }
    }
  }
}
