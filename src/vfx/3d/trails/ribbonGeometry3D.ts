/* eslint-disable @typescript-eslint/no-non-null-assertion -- Fixed-capacity typed-array indices and copied path indices are bounded by validated counts. */
import { Geometry3D, VERTEX3D_FLOATS } from '#rendering/3d/Geometry3D';
import type { Material3D } from '#rendering/3d/Material3D';

/** Internal bounded CPU staging for native indexed spatial ribbons. */
export interface RibbonGeometry3D {
  readonly geometry: Geometry3D;
  readonly vertices: Float32Array;
  readonly indices: Uint32Array;
  readonly vertexViews: Map<number, Float32Array>;
  readonly indexViews: Map<number, Uint32Array>;
}

export const createRibbonGeometry3D = (maxVertices: number, maxTriangles: number, label: string): RibbonGeometry3D => {
  const vertices = new Float32Array(maxVertices * VERTEX3D_FLOATS);
  const indices = new Uint32Array(maxTriangles * 3);
  const emptyVertices = vertices.subarray(0, 0);
  const emptyIndices = indices.subarray(0, 0);

  return {
    geometry: new Geometry3D(emptyVertices, emptyIndices, label),
    vertices,
    indices,
    vertexViews: new Map([[0, emptyVertices]]),
    indexViews: new Map([[0, emptyIndices]]),
  };
};

/** Views are cached per active length; stable populations never allocate on an update. */
export const publishRibbonGeometry3D = (storage: RibbonGeometry3D, vertexCount: number, indexCount: number): void => {
  let vertices = storage.vertexViews.get(vertexCount);
  let indices = storage.indexViews.get(indexCount);

  if (vertices === undefined) {
    vertices = storage.vertices.subarray(0, vertexCount * VERTEX3D_FLOATS);
    storage.vertexViews.set(vertexCount, vertices);
  }

  if (indices === undefined) {
    indices = storage.indices.subarray(0, indexCount);
    storage.indexViews.set(indexCount, indices);
  }

  storage.geometry.update(vertices, indices);
};

/** Reject zero-area triangles after float32 conversion, before the native renderer sees them. */
export const appendRibbonTriangle3D = (storage: RibbonGeometry3D, indexCount: number, a: number, b: number, c: number): number => {
  const data = storage.vertices;
  const first = a * VERTEX3D_FLOATS;
  const second = b * VERTEX3D_FLOATS;
  const third = c * VERTEX3D_FLOATS;
  const ax = data[second]! - data[first]!;
  const ay = data[second + 1]! - data[first + 1]!;
  const az = data[second + 2]! - data[first + 2]!;
  const bx = data[third]! - data[first]!;
  const by = data[third + 1]! - data[first + 1]!;
  const bz = data[third + 2]! - data[first + 2]!;
  const nx = ay * bz - az * by;
  const ny = az * bx - ax * bz;
  const nz = ax * by - ay * bx;

  if (nx * nx + ny * ny + nz * nz <= 1e-24) {
    return indexCount;
  }

  storage.indices[indexCount] = a;
  storage.indices[indexCount + 1] = b;
  storage.indices[indexCount + 2] = c;

  return indexCount + 3;
};

export const validateRibbonAppearance3D = (textureLength: number | undefined, uvOffset: number, material: Material3D | undefined): void => {
  if (textureLength !== undefined && (!(textureLength > 0) || !Number.isFinite(textureLength))) {
    throw new RangeError('Spatial ribbon textureLength must be finite and positive.');
  }

  if (!Number.isFinite(uvOffset) || material?.destroyed === true) {
    throw new RangeError('Spatial ribbon requires a finite UV offset and live material.');
  }
};
