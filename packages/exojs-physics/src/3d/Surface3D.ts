import type { Geometry3D, Vector3Like as V } from '@codexo/exojs/spatial';

import type { Aabb3D, Hull } from './geometry';
import { dot, Rot, scalar, Vec } from './math';

/** Cooked, two-sided, static collision surface. The geometry owns its buffers and is reusable across worlds. */
export interface SurfaceShape3D {
  readonly type: 'mesh' | 'heightfield';
  readonly triangleCount: number;
}

/** Indexed triangles. The first three numbers at each stride are XYZ in meters. */
export interface TriangleMeshOptions3D {
  vertices: ArrayLike<number>;
  indices: ArrayLike<number>;
  /** Vertex stride in numbers, default 3. */
  stride?: number;
}

/** Vertex grid, row-major from local (0,0) in positive X and Z. Y is up. */
export interface HeightfieldOptions3D {
  columns: number;
  rows: number;
  heights: ArrayLike<number>;
  spacingX?: number;
  spacingZ?: number;
}

const integer = (value: number, min: number, max = 0xffffff): number => {
  if (!Number.isInteger(value)) {
    throw new RangeError('Expected a surface index or dimension.');
  }

  return scalar(value, min, max);
};

const expand = (p: V, l: Vec, h: Vec): void => {
  l.set(Math.min(l.x, p.x), Math.min(l.y, p.y), Math.min(l.z, p.z));
  h.set(Math.max(h.x, p.x), Math.max(h.y, p.y), Math.max(h.z, p.z));
};

class Node {
  public readonly min = new Vec(Infinity, Infinity, Infinity);
  public readonly max = new Vec(-Infinity, -Infinity, -Infinity);
  public left?: Node;
  public right?: Node;

  public constructor(
    public readonly start: number,
    public readonly end: number,
  ) {}
}

export class Surface {
  public readonly inactive: Uint8Array;
  public readonly count;
  private readonly _order: Uint32Array;
  private readonly _root?: Node;

  public constructor(
    private readonly _data: Float64Array,
    private readonly _indices: Uint32Array,
    private readonly _cols = 0,
    private readonly _dx = 1,
    private readonly _dz = 1,
  ) {
    this.count = _cols ? 2 * (_cols - 1) * (_data.length / _cols - 1) : _indices.length / 3;
    this.inactive = new Uint8Array(this.count);

    if (!_cols) {
      this._validateEdges();
    }

    this._order = new Uint32Array(_cols ? 0 : this.count);

    if (!_cols) {
      for (let i = 0; i < this.count; i++) {
        this._order[i] = i;
      }

      this._root = this._tree(0, this.count);
    } else {
      this._gridEdges();
    }
  }

  public read(i: number, k: number, out: Vec): Vec {
    const cols = this._cols;

    if (!cols) {
      const offset = 3 * this._indices[3 * i + k]!;

      return out.set(this._data[offset]!, this._data[offset + 1]!, this._data[offset + 2]!);
    }

    const row = Math.floor((i >> 1) / (cols - 1));
    let j = (i >> 1) + row;

    if (i & 1) {
      j += k === 0 ? 1 : cols + k - 1;
    } else if (k !== 0) {
      j += k === 1 ? cols : 1;
    }

    return out.set((j % cols) * this._dx, this._data[j]!, Math.floor(j / cols) * this._dz);
  }

  public bounds(h: Hull): void {
    const p = new Vec(),
      { min, max } = h.bounds;
    min.set(Infinity, Infinity, Infinity);
    max.set(-Infinity, -Infinity, -Infinity);

    for (let i = 0; i < this.count; i++) {
      for (let j = 0; j < 3; j++) {
        this.read(i, j, p);
        expand(p.rotate(p, h.colliderRotation).add(h.colliderPosition), min, max);
      }
    }
  }

  private _gridEdges(): void {
    // Opposite samples have equal sums exactly when the shared edge is planar.
    const cols = this._cols,
      y = this._data;

    for (let i = 0; i < this.count; i += 2) {
      const j = (i >> 1) + Math.floor((i >> 1) / (cols - 1));

      if (Math.abs(y[j]! + y[j + cols + 1]! - y[j + 1]! - y[j + cols]!) <= 1e-10) {
        this._flat(i, 1, i + 1, 0);
      }

      if (j >= cols && Math.abs(y[j - cols + 1]! + y[j + cols]! - y[j]! - y[j + 1]!) <= 1e-10) {
        this._flat(i, 2, i - 2 * (cols - 1) + 1, 1);
      }

      if (j % cols && Math.abs(y[j + cols - 1]! + y[j + 1]! - y[j]! - y[j + cols]!) <= 1e-10) {
        this._flat(i, 0, i - 1, 2);
      }
    }
  }

  private _flat(i: number, k: number, j: number, l: number): void {
    this.inactive[i]! |= 1 << k;
    this.inactive[j]! |= 1 << l;
  }

  private _validateEdges(): void {
    const edges = new Map<number, number>(),
      n = this._data.length / 3;
    const normals = new Float64Array(this.count * 3);
    const a = new Vec(),
      b = new Vec(),
      c = new Vec();

    for (let t = 0; t < this.count; t++) {
      this.read(t, 0, a);
      this.read(t, 1, b).add(a, -1);
      this.read(t, 2, c).add(a, -1);
      const normal = a.cross(b, c);

      if (dot(normal, normal) <= 1e-24 * dot(b, b) * dot(c, c)) {
        throw new RangeError('Degenerate triangle.');
      }

      normal.normalize();
      normals[3 * t] = normal.x;
      normals[3 * t + 1] = normal.y;
      normals[3 * t + 2] = normal.z;

      for (let k = 0; k < 3; k++) {
        const i = this._indices[3 * t + k]!,
          j = this._indices[3 * t + ((k + 1) % 3)]!;

        if (edges.has(i * n + j)) {
          throw new RangeError('Inconsistent or non-manifold mesh winding.');
        }

        edges.set(i * n + j, 3 * t + k);
        const other = edges.get(j * n + i);

        if (other !== undefined) {
          const tri = Math.floor(other / 3);
          const alignment = dot(normal, b.set(normals[3 * tri]!, normals[3 * tri + 1]!, normals[3 * tri + 2]!));

          if (alignment < -1 + 1e-12) {
            throw new RangeError('Overlapping adjacent triangles.');
          }

          if (alignment > 1 - 1e-12) {
            this._flat(t, k, tri, other % 3);
          }
        }
      }
    }
  }

  private _tree(start: number, end: number): Node {
    const node = new Node(start, end),
      p = new Vec();

    for (let i = start; i < end; i++) {
      for (let k = 0; k < 3; k++) {
        expand(this.read(this._order[i]!, k, p), node.min, node.max);
      }
    }

    if (end - start > 6) {
      const e = p.sub(node.max, node.min);
      let axis = 0;

      if (e.y > e.x) {
        axis = 1;
      }

      if (e.z > Math.max(e.x, e.y)) {
        axis = 2;
      }

      const key = (i: number): number =>
        this._data[this._indices[i * 3]! * 3 + axis]! +
        this._data[this._indices[i * 3 + 1]! * 3 + axis]! +
        this._data[this._indices[i * 3 + 2]! * 3 + axis]!;
      this._order.subarray(start, end).sort((a, b) => key(a) - key(b));
      const mid = (start + end) >> 1;
      node.left = this._tree(start, mid);
      node.right = this._tree(mid, end);
    }

    return node;
  }

  public query(l: V, h: V, result: number[]): void {
    result.length = 0;

    if (this._root) {
      this._visit(this._root, l, h, result);

      return;
    }

    const width = this._cols - 1;
    const x0 = Math.max(0, Math.ceil(l.x / this._dx) - 1),
      x1 = Math.min(width - 1, Math.floor(h.x / this._dx));
    const z0 = Math.max(0, Math.ceil(l.z / this._dz) - 1),
      z1 = Math.min(this._data.length / this._cols - 2, Math.floor(h.z / this._dz));

    for (let z = z0; z <= z1; z++) {
      for (let x = x0; x <= x1; x++) {
        const i = (z * width + x) * 2;
        result.push(i, i + 1);
      }
    }
  }

  private _visit(node: Node, l: V, h: V, out: number[]): void {
    const a = node.min,
      b = node.max;

    if (l.x > b.x || l.y > b.y || l.z > b.z || h.x < a.x || h.y < a.y || h.z < a.z) {
      return;
    }

    if (node.left) {
      this._visit(node.left, l, h, out);
      this._visit(node.right!, l, h, out);
    } else {
      for (let i = node.start; i < node.end; i++) {
        out.push(this._order[i]!);
      }
    }
  }
}

const cooked = new WeakMap<SurfaceShape3D, Surface>();

const finish = (type: SurfaceShape3D['type'], s: Surface): SurfaceShape3D => {
  const key = Object.freeze({ type, triangleCount: s.count });
  cooked.set(key, s);

  return key;
};

export const surfaceData = (shape: SurfaceShape3D): Surface => {
  const value = cooked.get(shape);

  if (!value) {
    throw new TypeError('Expected a cooked surface.');
  }

  return value;
};

/** Snapshot an indexed, consistently wound triangle mesh. Open boundaries are allowed. */
export const createTriangleMesh3D = (options: TriangleMeshOptions3D): SurfaceShape3D => {
  const { vertices, indices } = options,
    stride = integer(options.stride ?? 3, 3);
  const count = integer(vertices.length / stride, 3);
  integer(indices.length / 3, 1);
  const data = new Float64Array(count * 3);

  for (let i = 0; i < count; i++) {
    for (let k = 0; k < 3; k++) {
      data[3 * i + k] = scalar(vertices[i * stride + k]!, -1e9, 1e9);
    }
  }

  const ix = new Uint32Array(indices.length);

  for (let i = 0; i < indices.length; i++) {
    ix[i] = integer(indices[i]!, 0, count - 1);
  }

  return finish('mesh', new Surface(data, ix));
};

/** Copy the local rest geometry of a spatial mesh, including ordinary glTF primitives. */
export const cookGeometry3D = (geometry: Geometry3D): SurfaceShape3D => {
  if (geometry.destroyed) {
    throw new Error('Geometry was destroyed.');
  }

  return createTriangleMesh3D({ vertices: geometry.vertices, indices: geometry.indices, stride: geometry.stride / 4 });
};

/** Build a compact static grid. Each cell splits between its +X and +Z corners. */
export const createHeightfield3D = (options: HeightfieldOptions3D): SurfaceShape3D => {
  const { columns, rows, heights } = options;
  const count = integer(integer(columns, 2) * integer(rows, 2), 4);

  if (heights.length !== count) {
    throw new RangeError('Invalid height sample count.');
  }

  const data = new Float64Array(count);

  for (let i = 0; i < count; i++) {
    data[i] = scalar(heights[i]!, -1e9, 1e9);
  }

  return finish(
    'heightfield',
    new Surface(data, new Uint32Array(0), columns, scalar(options.spacingX ?? 1, 1e-6, 1e9), scalar(options.spacingZ ?? 1, 1e-6, 1e9)),
  );
};

/** Localize a world AABB once. Candidate triangles are transformed relative to the moving shape. */
export class SurfaceScan {
  private readonly _rotation = new Rot();
  private readonly _p = new Vec();
  private readonly _min = new Vec();
  private readonly _max = new Vec();
  public readonly hits: number[] = [];
  public readonly a = new Vec();
  public readonly b = new Vec();
  public readonly c = new Vec();

  public candidates(h: Hull, bounds: Aabb3D): number[] {
    const q = this._rotation.inverse(h.colliderRotation),
      lo = this._min,
      hi = this._max;
    lo.set(Infinity, Infinity, Infinity);
    hi.set(-Infinity, -Infinity, -Infinity);
    const { min, max } = bounds;

    for (let i = 0; i < 8; i++) {
      const p = this._p.set(i & 1 ? min.x : max.x, i & 2 ? min.y : max.y, i & 4 ? min.z : max.z).add(h.colliderPosition, -1);
      expand(p.rotate(p, q), lo, hi);
    }

    const pad =
      1e-10 + 4 * Number.EPSILON * (Math.abs(h.colliderPosition.x) + Math.abs(h.colliderPosition.y) + Math.abs(h.colliderPosition.z));
    lo.set(lo.x - pad, lo.y - pad, lo.z - pad);
    hi.set(hi.x + pad, hi.y + pad, hi.z + pad);
    h.surface!.query(lo, hi, this.hits);

    return this.hits;
  }

  public triangle(h: Hull, index: number, origin: V): void {
    const p = this._p.sub(h.colliderPosition, origin),
      q = h.colliderRotation,
      s = h.surface!;
    this.a.rotate(s.read(index, 0, this.a), q).add(p);
    this.b.rotate(s.read(index, 1, this.b), q).add(p);
    this.c.rotate(s.read(index, 2, this.c), q).add(p);
  }
}
