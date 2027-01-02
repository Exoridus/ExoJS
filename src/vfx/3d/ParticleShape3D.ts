import { Matrix4 } from '#math/Matrix4';
import { Vector3, type Vector3Like } from '#math/Vector3';
import type { Geometry3D } from '#rendering/3d/Geometry3D';
import type { Mesh3D } from '#rendering/3d/Mesh3D';

import {
  readSpatialNumber,
  sampleSpatialPrimitive,
  sampleSpatialSurface,
  type SpatialPrimitiveSamplingOptions,
  type SpatialSampleData,
  type SpatialSurfaceSamplingOptions,
  validateSpatialCoordinates,
  validateSpatialDimension,
  validateSpatialPackedColor,
  validateSpatialSampleCount,
} from './spatialSampling';

/** Fixed-count seeded sampling of a centered primitive. Surface is the default. */
export type ParticlePrimitiveOptions3D = SpatialPrimitiveSamplingOptions;
/** Area-weighted indexed or unindexed triangle sampling in explicit output coordinates. */
export type ParticleSurfaceOptions3D = SpatialSurfaceSamplingOptions;
/** Controls the number and color of samples along a path and whether the last point connects to the first. */
export interface ParticlePathOptions3D {
  readonly count: number;
  readonly closed?: boolean;
  readonly color?: number;
}
/** Controls sampling of particles from geometry. Triangle weights bias which surfaces receive samples. */
export interface ParticleGeometryOptions3D {
  readonly count: number;
  readonly seed?: number;
  /** Applied before measuring triangle area. Defaults to geometry-local coordinates. */
  readonly transform?: Matrix4;
  /** Packed straight-alpha sRGB 0xAABBGGRR override; otherwise native linear vertex colors are sampled. */
  readonly color?: number;
  readonly triangleWeights?: ArrayLike<number>;
}
/** Selects the coordinate space in which a mesh supplies particle positions. */
export interface ParticleMeshOptions3D extends ParticleGeometryOptions3D {
  /** World includes Mesh3D.getRenderMatrix(). Local keeps the mesh's authored geometry coordinates. Default world. */
  readonly space?: 'local' | 'world';
}
/** Serializable immutable point data; it contains no code, native resource handles or render state. */
export interface ParticleShapeData3D {
  readonly version: 1;
  readonly dimension: 3;
  readonly positions: readonly number[];
  readonly colors: readonly number[];
  readonly normals?: readonly number[];
}

const readGeometry = (geometry: Geometry3D, options: ParticleGeometryOptions3D, colorMultiplier?: Float32Array): SpatialSampleData => {
  if (geometry.destroyed) {
    throw new Error('ParticleShape3D requires live geometry.');
  }

  const positions = new Float32Array(geometry.vertexCount * 3);
  const normals = new Float32Array(positions.length);
  const colors = new Float32Array(geometry.vertexCount * 4);
  const vertices = geometry.vertices;
  const stride = geometry.stride / 4;

  for (let index = 0; index < geometry.vertexCount; index++) {
    const vertex = index * stride;

    for (let axis = 0; axis < 3; axis++) {
      positions[index * 3 + axis] = readSpatialNumber(vertices, vertex + axis);
      normals[index * 3 + axis] = readSpatialNumber(vertices, vertex + 3 + axis);
    }

    for (let channel = 0; channel < 4; channel++) {
      colors[index * 4 + channel] = readSpatialNumber(vertices, vertex + 8 + channel) * (colorMultiplier?.[channel] ?? 1);
    }
  }

  return sampleSpatialSurface(positions, {
    ...options,
    indices: geometry.indices,
    vertexColors: colors,
    vertexNormals: normals,
  });
};

/**
 * Owned immutable XYZ samples with optional normals and packed straight-alpha sRGB colors.
 *
 * Shapes are CPU data, have no device resources and can be shared across emitters.
 * Geometry and mesh constructors capture the current CPU geometry snapshot; they do
 * not subscribe to later geometry changes or read back GPU deformation or textures.
 */
export class ParticleShape3D {
  public readonly count: number;
  public readonly minX: number;
  public readonly minY: number;
  public readonly minZ: number;
  public readonly maxX: number;
  public readonly maxY: number;
  public readonly maxZ: number;
  public readonly hasNormals: boolean;
  private readonly _positions: Float32Array;
  private readonly _colors: Uint32Array;
  private readonly _normals: Float32Array | undefined;

  /** Positions and optional normals contain XYZ triples; colors contain one unsigned 0xAABBGGRR value per point. */
  public constructor(positions: ArrayLike<number>, colors?: ArrayLike<number>, normals?: ArrayLike<number>) {
    validateSpatialCoordinates(positions);
    this.count = positions.length / 3;

    if (colors !== undefined) {
      if (colors.length !== this.count) {
        throw new RangeError('ParticleShape3D colors require one packed value per point.');
      }

      for (let index = 0; index < colors.length; index++) {
        validateSpatialPackedColor(readSpatialNumber(colors, index));
      }
    }

    if (normals !== undefined) {
      validateSpatialCoordinates(normals);

      if (normals.length !== positions.length) {
        throw new RangeError('ParticleShape3D normals require one XYZ triple per point.');
      }
    }

    this._positions = Float32Array.from(positions);
    this._colors = colors === undefined ? new Uint32Array(this.count).fill(0xffffffff) : Uint32Array.from(colors);
    this._normals = normals === undefined ? undefined : Float32Array.from(normals);
    this.hasNormals = normals !== undefined;
    let minX = Infinity;
    let minY = Infinity;
    let minZ = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let maxZ = -Infinity;

    for (let offset = 0; offset < this._positions.length; offset += 3) {
      const x = readSpatialNumber(this._positions, offset);
      const y = readSpatialNumber(this._positions, offset + 1);
      const z = readSpatialNumber(this._positions, offset + 2);
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      minZ = Math.min(minZ, z);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, y);
      maxZ = Math.max(maxZ, z);
    }

    this.minX = this.count === 0 ? 0 : minX;
    this.minY = this.count === 0 ? 0 : minY;
    this.minZ = this.count === 0 ? 0 : minZ;
    this.maxX = this.count === 0 ? 0 : maxX;
    this.maxY = this.count === 0 ? 0 : maxY;
    this.maxZ = this.count === 0 ? 0 : maxZ;
  }

  public static fromPoint(point: Vector3Like, count = 1, color = 0xffffffff): ParticleShape3D {
    validateSpatialSampleCount(count);
    validateSpatialPackedColor(color);
    validateSpatialCoordinates([point.x, point.y, point.z]);
    const positions = new Float32Array(count * 3);

    for (let offset = 0; offset < positions.length; offset += 3) {
      positions[offset] = point.x;
      positions[offset + 1] = point.y;
      positions[offset + 2] = point.z;
    }

    return new ParticleShape3D(positions, new Uint32Array(count).fill(color));
  }

  public static fromLine(start: Vector3Like, end: Vector3Like, options: ParticlePathOptions3D): ParticleShape3D {
    return ParticleShape3D.fromPath([start.x, start.y, start.z, end.x, end.y, end.z], options);
  }

  /** Uniform arc-length sampling. An open path includes both endpoints for count > 1. */
  public static fromPath(points: ArrayLike<number>, options: ParticlePathOptions3D): ParticleShape3D {
    validateSpatialCoordinates(points);
    validateSpatialSampleCount(options.count);
    validateSpatialPackedColor(options.color ?? 0xffffffff);
    const vertices = points.length / 3;

    if (vertices === 0 || options.count === 0) {
      return new ParticleShape3D([]);
    }

    const closed = options.closed === true;
    const segments = Math.max(0, vertices - (closed ? 0 : 1));
    const cumulative = new Float64Array(segments + 1);

    for (let segment = 0; segment < segments; segment++) {
      const start = segment * 3;
      const end = ((segment + 1) % vertices) * 3;
      cumulative[segment + 1] =
        readSpatialNumber(cumulative, segment) +
        Math.hypot(
          readSpatialNumber(points, end) - readSpatialNumber(points, start),
          readSpatialNumber(points, end + 1) - readSpatialNumber(points, start + 1),
          readSpatialNumber(points, end + 2) - readSpatialNumber(points, start + 2),
        );
    }

    const length = readSpatialNumber(cumulative, segments);
    const positions = new Float32Array(options.count * 3);
    let segment = 0;

    for (let index = 0; index < options.count; index++) {
      const distance = (length * index) / Math.max(1, options.count - (closed ? 0 : 1));

      while (segment < segments - 1 && readSpatialNumber(cumulative, segment + 1) < distance) {
        segment++;
      }

      const start = segment * 3;
      const end = ((segment + 1) % vertices) * 3;
      const span = (cumulative[segment + 1] ?? 0) - readSpatialNumber(cumulative, segment);
      const fraction = span > 0 ? (distance - readSpatialNumber(cumulative, segment)) / span : 0;

      for (let axis = 0; axis < 3; axis++) {
        positions[index * 3 + axis] =
          readSpatialNumber(points, start + axis) +
          (readSpatialNumber(points, end + axis) - readSpatialNumber(points, start + axis)) * fraction;
      }
    }

    return new ParticleShape3D(positions, new Uint32Array(options.count).fill(options.color ?? 0xffffffff));
  }

  /** Centered axis-aligned box. Surface selection is weighted by face area. */
  public static fromBox(size: Vector3Like, options: ParticlePrimitiveOptions3D): ParticleShape3D {
    validateSpatialDimension(size.x);
    validateSpatialDimension(size.y);
    validateSpatialDimension(size.z);

    return ParticleShape3D._fromData(sampleSpatialPrimitive('box', [size.x, size.y, size.z], options));
  }

  /** Uniform area on the sphere or uniform volume within it; neither clusters at the poles. */
  public static fromSphere(radius: number, options: ParticlePrimitiveOptions3D): ParticleShape3D {
    validateSpatialDimension(radius);

    return ParticleShape3D._fromData(sampleSpatialPrimitive('sphere', [radius, 0, 0], options));
  }

  /** Centered closed cylinder along Y, including both caps in surface mode. */
  public static fromCylinder(radius: number, height: number, options: ParticlePrimitiveOptions3D): ParticleShape3D {
    validateSpatialDimension(radius);
    validateSpatialDimension(height);

    return ParticleShape3D._fromData(sampleSpatialPrimitive('cylinder', [radius, height, 0], options));
  }

  /** Cone along +Y, base at -height/2 and apex at height/2. Surface includes its base disc. */
  public static fromCone(radius: number, height: number, options: ParticlePrimitiveOptions3D): ParticleShape3D {
    validateSpatialDimension(radius);
    validateSpatialDimension(height);

    return ParticleShape3D._fromData(sampleSpatialPrimitive('cone', [radius, height, 0], options));
  }

  /** Y-aligned capsule. Length is the straight segment between cap centers; zero produces a sphere. */
  public static fromCapsule(radius: number, length: number, options: ParticlePrimitiveOptions3D): ParticleShape3D {
    validateSpatialDimension(radius);
    validateSpatialDimension(length, true);

    return ParticleShape3D._fromData(sampleSpatialPrimitive('capsule', [radius, length, 0], options));
  }

  /** Uniform area on the XZ disc with normal +Y. A disc has no volume mode. */
  public static fromDisc(radius: number, options: Omit<ParticlePrimitiveOptions3D, 'mode'>): ParticleShape3D {
    validateSpatialDimension(radius);

    return ParticleShape3D._fromData(sampleSpatialPrimitive('disc', [radius, 0, 0], { ...options, mode: 'surface' }));
  }

  /** Degenerate triangles have zero probability. Area is measured after the optional affine transform. */
  public static fromTriangles(vertices: ArrayLike<number>, options: ParticleSurfaceOptions3D): ParticleShape3D {
    return ParticleShape3D._fromData(sampleSpatialSurface(vertices, options));
  }

  /** Captures the current indexed native geometry, including custom vertex strides. */
  public static fromGeometry(geometry: Geometry3D, options: ParticleGeometryOptions3D): ParticleShape3D {
    return ParticleShape3D._fromData(readGeometry(geometry, options));
  }

  /**
   * Captures current CPU geometry in world space by default, multiplying vertex and
   * material color in linear space. A supplied transform maps that chosen space into
   * the effect's coordinates. Textures, shader displacement and emission are not sampled.
   */
  public static fromMesh(mesh: Mesh3D, options: ParticleMeshOptions3D): ParticleShape3D {
    if (mesh.destroyed || mesh.material.destroyed) {
      throw new Error('ParticleShape3D requires a live mesh and material.');
    }

    if (options.space !== undefined && !['local', 'world'].includes(options.space)) {
      throw new RangeError('ParticleShape3D mesh space must be local or world.');
    }

    const transform = options.space === 'local' ? options.transform : mesh.getRenderMatrix(new Matrix4());

    if (transform !== undefined && options.space !== 'local' && options.transform !== undefined) {
      transform.premultiply(options.transform);
    }

    const multiplier = new Float32Array(4);
    mesh.material.writeColor(multiplier);

    return ParticleShape3D._fromData(
      readGeometry(mesh.geometry, { ...options, ...(transform === undefined ? {} : { transform }) }, multiplier),
    );
  }

  public static fromJSON(data: unknown): ParticleShape3D {
    if (data === null || typeof data !== 'object') {
      throw new TypeError('ParticleShape3D requires a serialized shape object.');
    }

    const value = data as Partial<ParticleShapeData3D>;

    if (
      value.version !== 1 ||
      value.dimension !== 3 ||
      !Array.isArray(value.positions) ||
      !Array.isArray(value.colors) ||
      (value.normals !== undefined && !Array.isArray(value.normals))
    ) {
      throw new TypeError('Unsupported or malformed spatial shape document.');
    }

    return new ParticleShape3D(value.positions, value.colors, value.normals);
  }

  /** Writes into a caller-owned vector; omitting out allocates one vector. */
  public getPosition(index: number, out = new Vector3()): Vector3 {
    this._checkIndex(index);
    const offset = index * 3;

    return out.set(
      readSpatialNumber(this._positions, offset),
      readSpatialNumber(this._positions, offset + 1),
      readSpatialNumber(this._positions, offset + 2),
    );
  }

  /** Samples without normals return a zero vector. */
  public getNormal(index: number, out = new Vector3()): Vector3 {
    this._checkIndex(index);
    const offset = index * 3;

    return out.set(this._normals?.[offset] ?? 0, this._normals?.[offset + 1] ?? 0, this._normals?.[offset + 2] ?? 0);
  }

  public getX(index: number): number {
    this._checkIndex(index);

    return readSpatialNumber(this._positions, index * 3);
  }

  public getY(index: number): number {
    this._checkIndex(index);

    return readSpatialNumber(this._positions, index * 3 + 1);
  }

  public getZ(index: number): number {
    this._checkIndex(index);

    return readSpatialNumber(this._positions, index * 3 + 2);
  }

  public getColor(index: number): number {
    this._checkIndex(index);

    return readSpatialNumber(this._colors, index);
  }

  public copyPositions(): Float32Array {
    return new Float32Array(this._positions);
  }

  public copyColors(): Uint32Array {
    return new Uint32Array(this._colors);
  }

  public copyNormals(): Float32Array | undefined {
    return this._normals === undefined ? undefined : new Float32Array(this._normals);
  }

  public toJSON(): ParticleShapeData3D {
    return {
      version: 1,
      dimension: 3,
      positions: [...this._positions],
      colors: [...this._colors],
      ...(this._normals === undefined ? {} : { normals: [...this._normals] }),
    };
  }

  private static _fromData(data: SpatialSampleData): ParticleShape3D {
    return new ParticleShape3D(data.positions, data.colors, data.normals);
  }

  private _checkIndex(index: number): void {
    if (!Number.isInteger(index) || index < 0 || index >= this.count) {
      throw new RangeError('ParticleShape3D sample index is outside the shape.');
    }
  }
}
