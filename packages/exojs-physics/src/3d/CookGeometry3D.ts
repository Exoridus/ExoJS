import type { Matrix4 } from '@codexo/exojs/math';
import type { Geometry3D } from '@codexo/exojs/spatial';

import { type ConvexHull3D, createConvexHull3D } from './ConvexHull3D';
import { Vec } from './math';
import { createTriangleMesh3D, type SurfaceShape3D } from './Surface3D';

/** Options for snapshotting rest geometry from the spatial renderer, including glTF primitives. */
export interface GeometryCookOptions3D {
  /** An affine transform to bake into positions, for example a mesh's world matrix. */
  transform?: Matrix4;
  /** Merge identical XYZ triples at rendering seams. Only use for a single consistently wound surface. */
  weld?: boolean;
}

const snapshot = (geometry: Geometry3D, options: GeometryCookOptions3D): { vertices: number[]; indices: Uint32Array } => {
  if (geometry.destroyed) {
    throw new Error('Geometry was destroyed.');
  }

  const m = options.transform?.elements;

  if (m && (m[3] !== 0 || m[7] !== 0 || m[11] !== 0 || m[15] !== 1)) {
    throw new RangeError('Expected an affine geometry transform.');
  }

  const input = geometry.vertices,
    stride = geometry.stride / 4;
  const source = geometry.indices;
  const vertices: number[] = [],
    indices = new Uint32Array(source.length);
  const remap = new Uint32Array(geometry.vertexCount);
  const weld = options.weld === true ? new Map<string, number>() : null;

  for (let i = 0; i < source.length; i++) {
    const j = source[i]!;

    if (j >= remap.length) {
      throw new RangeError('Geometry index exceeds the snapshot vertex count.');
    }

    let index = remap[j]!;

    if (!index) {
      const offset = j * stride,
        a = input[offset]!,
        b = input[offset + 1]!,
        c = input[offset + 2]!;
      const x = m ? m[0]! * a + m[4]! * b + m[8]! * c + m[12]! : a;
      const y = m ? m[1]! * a + m[5]! * b + m[9]! * c + m[13]! : b;
      const z = m ? m[2]! * a + m[6]! * b + m[10]! * c + m[14]! : c;

      if (weld) {
        const key = `${x},${y},${z}`;
        index = weld.get(key) ?? 0;

        if (!index) {
          weld.set(key, vertices.length / 3 + 1);
        }
      }

      if (!index) {
        index = vertices.length / 3 + 1;
        vertices.push(x, y, z);
      }

      remap[j] = index;
    }

    indices[i] = index - 1;
  }

  return { vertices, indices };
};

/** Copy one indexed spatial primitive into a reusable, static two-sided surface. */
export const cookGeometry3D = (geometry: Geometry3D, options: GeometryCookOptions3D = {}): SurfaceShape3D => {
  if (!options.transform && options.weld !== true) {
    if (geometry.destroyed) {
      throw new Error('Geometry was destroyed.');
    }

    return createTriangleMesh3D({ vertices: geometry.vertices, indices: geometry.indices, stride: geometry.stride / 4 });
  }

  return createTriangleMesh3D(snapshot(geometry, options));
};

/** Build a solid proxy from referenced rest vertices. Set the collider offset to the returned center. */
export const cookConvexGeometry3D = (geometry: Geometry3D, transform?: Matrix4): ConvexHull3D => {
  const { vertices } = snapshot(geometry, transform ? { weld: true, transform } : { weld: true });
  const points: Vec[] = [];

  for (let i = 0; i < vertices.length; i += 3) {
    points.push(new Vec(vertices[i], vertices[i + 1], vertices[i + 2]));
  }

  return createConvexHull3D(points);
};
