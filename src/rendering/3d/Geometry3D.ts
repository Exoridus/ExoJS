import { dispatchResourceSignal } from '#core/resourceSignals';
import { Signal } from '#core/Signal';
import { Box3 } from '#math/Box3';

import { geometryAttributes, geometryVertexCount, VERTEX3D_FLOATS, VERTEX3D_STRIDE } from './geometryLayout';

export { VERTEX3D_FLOATS, VERTEX3D_STRIDE };

/** Locates a vertex attribute within the vertex record by offset and specifies its shader location and component count. */
export interface SpatialVertexAttribute {
  readonly location: number;
  readonly components: 1 | 2 | 3 | 4;
  readonly offset: number;
}

/** Defines the byte stride and additional attributes of a vertex. The first 48 bytes hold the standard attributes. */
export interface SpatialGeometryLayout {
  /** Bytes per vertex. The first 48 bytes retain the standard attributes. */
  readonly stride?: number;
  readonly attributes?: readonly SpatialVertexAttribute[];
}

interface ComputedGeometryBounds {
  readonly minX: number;
  readonly minY: number;
  readonly minZ: number;
  readonly maxX: number;
  readonly maxY: number;
  readonly maxZ: number;
  readonly radius: number;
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

    this.attributes = geometryAttributes(this.stride, layout.attributes ?? []);
    const bounds = Geometry3D._validateAndComputeBounds(vertices, indices, this.stride);
    this._vertices = vertices;
    this._indices = indices;
    this.label = label;
    this._applyBounds(bounds);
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

    const bounds = Geometry3D._validateAndComputeBounds(vertices, indices, this.stride);
    this._vertices = vertices;
    this._indices = indices;
    this._applyBounds(bounds);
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

  private _applyBounds(bounds: ComputedGeometryBounds): void {
    this.localBounds.min.set(bounds.minX, bounds.minY, bounds.minZ);
    this.localBounds.max.set(bounds.maxX, bounds.maxY, bounds.maxZ);
    this._boundingRadius = bounds.radius;
  }

  /**
   * Validate all vertex attributes and triangle indices while computing exact local
   * AABB and conservative origin radius in one indexed pass before mutating state.
   */
  private static _validateAndComputeBounds(
    vertices: Float32Array,
    indices: Uint16Array | Uint32Array,
    stride: number,
  ): ComputedGeometryBounds {
    const strideFloats = stride >>> 2;
    const count = geometryVertexCount(stride, vertices, indices, true);
    let minX = Infinity;
    let minY = Infinity;
    let minZ = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let maxZ = -Infinity;
    let radiusSquared = 0;

    for (let base = 0, len = vertices.length; base < len; base += strideFloats) {
      const x = vertices[base]!;
      const y = vertices[base + 1]!;
      const z = vertices[base + 2]!;

      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
        throw new RangeError('Geometry3D attributes must be finite.');
      }

      if (x < minX) {
        minX = x;
      }

      if (x > maxX) {
        maxX = x;
      }

      if (y < minY) {
        minY = y;
      }

      if (y > maxY) {
        maxY = y;
      }

      if (z < minZ) {
        minZ = z;
      }

      if (z > maxZ) {
        maxZ = z;
      }

      const d2 = x * x + y * y + z * z;

      if (d2 > radiusSquared) {
        radiusSquared = d2;
      }

      for (let offset = 3; offset < strideFloats; offset++) {
        if (!Number.isFinite(vertices[base + offset]!)) {
          throw new RangeError('Geometry3D attributes must be finite.');
        }
      }
    }

    for (let index = 0, len = indices.length; index < len; index++) {
      if (indices[index]! >= count) {
        throw new RangeError('Geometry3D index exceeds the vertex count.');
      }
    }

    // Validated Float32 positions have squared lengths within double range.
    // Round the one final norm outward so every vertex remains enclosed.
    return {
      minX,
      minY,
      minZ,
      maxX,
      maxY,
      maxZ,
      radius: Math.sqrt(radiusSquared) * (1 + 4 * Number.EPSILON),
    };
  }
}
