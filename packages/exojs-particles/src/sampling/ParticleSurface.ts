import type { Random } from '@codexo/exojs/math';

/**
 * A 2D triangle surface that particles are emitted from. Core `Mesh` satisfies it structurally, and
 * so does the skinned `Mesh` a skeleton shows for a mesh attachment (`Skeleton.getSlotMesh`).
 * Emitters read the current arrays on every step, so in-place vertex animation is followed. When the
 * source is a scene node, its world transform maps the local vertices into the simulation space.
 */
export interface ParticleSurfaceSource {
  /** Interleaved local x/y pairs of the current geometry. */
  readonly vertices: ArrayLike<number>;
  /** Triangle vertex indices, or `null` for an unindexed triangle list. */
  readonly indices: ArrayLike<number> | null;
}

/** Upper bound of triangles a surface emitter accepts, on the host and on the device. */
export const maxParticleSurfaceTriangles = 65536;

/**
 * Area CDF over the triangles of a borrowed surface, rebuilt only when its vertex or index values
 * change. Detecting a change costs one comparison per array element and step. @internal
 */
export class ParticleSurfaceTriangles {
  /** Triangle corners, six values per triangle, in surface-local units. */
  public corners = new Float32Array(0);
  /** Cumulative absolute area after each triangle. */
  public cumulative = new Float64Array(0);
  public count = 0;
  public area = 0;

  private _vertices = new Float64Array(0);
  private _indices: Float64Array | null = null;

  /** Returns whether the triangles were rebuilt. */
  public update(source: ParticleSurfaceSource): boolean {
    const { vertices, indices } = source;

    if (this._unchanged(vertices, indices)) {
      return false;
    }

    const vertexCount = vertices.length / 2;
    const indexCount = indices?.length ?? vertexCount;

    if (!Number.isInteger(vertexCount) || indexCount % 3 !== 0 || indexCount / 3 > maxParticleSurfaceTriangles) {
      throw new RangeError(`Particle surfaces require x/y pairs and complete triangles, at most ${maxParticleSurfaceTriangles}.`);
    }

    const count = indexCount / 3;
    const corners = count * 6 > this.corners.length ? new Float32Array(count * 6) : this.corners;
    const cumulative = count > this.cumulative.length ? new Float64Array(count) : this.cumulative;
    let area = 0;

    for (let corner = 0; corner < indexCount; corner++) {
      readCorner(vertices, indices === null ? corner : (indices[corner] ?? -1), vertexCount, corners, corner * 2);

      if (corner % 3 === 2) {
        area += triangleArea(corners, corner * 2 - 4);
        cumulative[(corner - 2) / 3] = area;
      }
    }

    this.corners = corners;
    this.cumulative = cumulative;
    this.count = count;
    this.area = area;
    this._vertices = Float64Array.from(vertices);
    this._indices = indices === null ? null : Float64Array.from(indices);

    return true;
  }

  private _unchanged(vertices: ArrayLike<number>, indices: ArrayLike<number> | null): boolean {
    if (!same(this._vertices, vertices)) {
      return false;
    }

    return indices === null ? this._indices === null : this._indices !== null && same(this._indices, indices);
  }

  /**
   * Writes a uniform sample of the surface area into `out`: a triangle chosen with probability
   * proportional to its area, then uniform barycentric coordinates. Returns false for a surface
   * without area.
   */
  public sample(random: Random, out: { x: number; y: number }): boolean {
    if (this.area === 0) {
      return false;
    }

    const target = random.next(0, this.area);
    const cumulative = this.cumulative;
    let low = 0;
    let high = this.count - 1;

    while (low < high) {
      const middle = (low + high) >>> 1;

      if ((cumulative[middle] ?? 0) <= target) {
        low = middle + 1;
      } else {
        high = middle;
      }
    }

    const corners = this.corners;
    const o = low * 6;
    const root = Math.sqrt(random.next());
    const u = 1 - root;
    const v = root * random.next();
    const w = 1 - u - v;

    out.x = u * (corners[o] ?? 0) + v * (corners[o + 2] ?? 0) + w * (corners[o + 4] ?? 0);
    out.y = u * (corners[o + 1] ?? 0) + v * (corners[o + 3] ?? 0) + w * (corners[o + 5] ?? 0);

    return true;
  }
}

const triangleArea = (corners: Float32Array, o: number): number => {
  const [ax = 0, ay = 0, bx = 0, by = 0, cx = 0, cy = 0] = corners.subarray(o, o + 6);

  return Math.abs((bx - ax) * (cy - ay) - (by - ay) * (cx - ax)) / 2;
};

const readCorner = (vertices: ArrayLike<number>, index: number, vertexCount: number, out: Float32Array, offset: number): void => {
  const x = vertices[index * 2] ?? Number.NaN;
  const y = vertices[index * 2 + 1] ?? Number.NaN;

  if (!Number.isInteger(index) || index < 0 || index >= vertexCount || !Number.isFinite(x) || !Number.isFinite(y)) {
    throw new RangeError('Particle surface indices must address finite vertices.');
  }

  out[offset] = x;
  out[offset + 1] = y;
};

const same = (copy: Float64Array, values: ArrayLike<number>): boolean => {
  if (copy.length !== values.length) {
    return false;
  }

  for (let i = 0; i < copy.length; i++) {
    if (copy[i] !== values[i]) {
      return false;
    }
  }

  return true;
};
