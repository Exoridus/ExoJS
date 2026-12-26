import type { Camera3D } from '#Camera3D';
import { INSTANCE_FLOATS, type InstancedMesh3D } from '#InstancedMesh3D';
import type { ClipDepthMode } from '#math/Matrix4';
import { InstanceFlag } from '#spatialTypes';

/** A pair of submitted triangles with indices a,b,c,a,c,d. The slot is borrowed, including after reuse. */
export interface SpatialOccluder {
  readonly layer: InstancedMesh3D;
  readonly slot: number;
  /** Offset into the index buffer, in indices. Defaults to zero. */
  readonly firstIndex?: number;
}

let nextVersion = 0;
const panelStride = 24;
const roundoff = 1e-5;

/**
 * Opt-in main-view occlusion behind up to two opaque faces. The scene owns the
 * referenced populations. Use a separate layer for the objects to be culled.
 * Assign null to the view's occlusion property to disable the tests.
 */
export class SpatialOcclusion {
  /** @internal Five normalized world planes and one vector of error bounds per face. */
  public readonly _planes = new Float32Array(2 * panelStride);
  /** @internal */
  public _version = 0;
  /** @internal */
  public _count = 0;
  private readonly _scratch = new Float32Array(2 * panelStride);
  private readonly _xy = new Float64Array(8);
  private readonly _matrix = new Float32Array(16);
  private readonly _faces: readonly SpatialOccluder[];

  public constructor(faces: readonly SpatialOccluder[]) {
    if (faces.length > 2) {
      throw new RangeError('Spatial occlusion supports at most two faces per view.');
    }

    this._faces = faces.map(face => ({ ...face }));
  }

  /** @internal Recompute from the current draw records, even for an unchanged camera. */
  public _prepare(
    camera: Camera3D,
    depth: ClipDepthMode,
    width: number,
    height: number,
    layers: readonly InstancedMesh3D[],
  ): SpatialOcclusion | null {
    this._matrix.set(camera.viewProjectionMatrix.elements);
    let count = 0;

    for (const face of this._faces) {
      if (layers.includes(face.layer) && this._project(face, depth, width, height, count * panelStride)) {
        count++;
      }
    }

    this._scratch.fill(0, count * panelStride);

    for (let i = 0; i < this._planes.length; i++) {
      if (this._planes[i] !== this._scratch[i]) {
        this._planes.set(this._scratch);
        this._version = ++nextVersion;
        break;
      }
    }

    this._count = count;

    return count === 0 ? null : this;
  }

  /** @internal Never remove the layers providing coverage. */
  public _applies(layer: InstancedMesh3D): boolean {
    return this._count !== 0 && layer !== this._faces[0]?.layer && layer !== this._faces[1]?.layer && layer._supportsOcclusion;
  }

  /** @internal Strict containment in one volume. Partial coverage never combines across faces. */
  public _hidden(spheres: Float64Array, offset: number): boolean {
    const x = spheres[offset]!;
    const y = spheres[offset + 1]!;
    const z = spheres[offset + 2]!;
    const r = spheres[offset + 3]!;
    const scale = Math.max(Math.abs(x), Math.abs(y), Math.abs(z)) + r;
    const p = this._planes;

    for (let base = 0; base < this._count * panelStride; base += panelStride) {
      const depth = r + scale * p[base + 20]! + p[base + 21]!;

      if (!(x * p[base]! + y * p[base + 1]! + z * p[base + 2]! + p[base + 3]! > depth)) {
        continue;
      }

      const edge = r + scale * p[base + 22]! + p[base + 23]!;
      let i = base + 4;

      for (; i < base + 20; i += 4) {
        if (!(x * p[i]! + y * p[i + 1]! + z * p[i + 2]! + p[i + 3]! > edge)) {
          break;
        }
      }

      if (i === base + 20) {
        return true;
      }
    }

    return false;
  }

  /** @internal 1 if hidden, -1 if disjoint, 0 to descend. */
  public _classify(bounds: Float64Array, offset: number): number {
    const p = this._planes;
    let scale = 0;

    for (let i = offset; i < offset + 6; i++) {
      scale = Math.max(scale, Math.abs(bounds[i]!));
    }

    if (!Number.isFinite(scale)) {
      return 0;
    }

    let partial = false;

    for (let base = 0; base < this._count * panelStride; base += panelStride) {
      let full = true;
      let i = base;

      for (; i < base + 20; i += 4) {
        let near = p[i + 3]!;
        let far = near;

        for (let axis = 0; axis < 3; axis++) {
          const a = p[i + axis]! * bounds[offset + axis]!;
          const b = p[i + axis]! * bounds[offset + axis + 3]!;
          near += Math.min(a, b);
          far += Math.max(a, b);
        }

        if (far <= 0) {
          break;
        }

        const guard = i === base ? base + 20 : base + 22;
        full &&= near > scale * p[guard]! + p[guard + 1]!;
      }

      if (i === base + 20) {
        if (full) {
          return 1;
        }

        partial = true;
      }
    }

    return partial ? 0 : -1;
  }

  private _validFace(layer: InstancedMesh3D, slot: number, firstIndex: number): boolean {
    if (!layer.isActive(slot) || !layer.worldVisible || !layer._supportsOcclusion || layer.material.opacity !== 1) {
      return false;
    }

    const geometry = layer.geometry;
    const indices = geometry._rawIndices;
    const data = layer._records;
    const o = slot * INSTANCE_FLOATS;

    if (
      firstIndex < 0 ||
      firstIndex % 3 !== 0 ||
      firstIndex + 6 > indices.length ||
      indices[firstIndex] !== indices[firstIndex + 3] ||
      indices[firstIndex + 2] !== indices[firstIndex + 4] ||
      (data[o + 21]! & InstanceFlag.AlphaCutout) !== 0 ||
      data[o + 15] !== 1
    ) {
      return false;
    }

    // A nearly singular transform may round to opposite windings in
    // CPU and GPU selection. Such a face cannot establish coverage.
    const size =
      Math.hypot(data[o]!, data[o + 1]!, data[o + 2]!) *
      Math.hypot(data[o + 4]!, data[o + 5]!, data[o + 6]!) *
      Math.hypot(data[o + 8]!, data[o + 9]!, data[o + 10]!);

    return Math.abs(layer.getDeterminant(slot)) > roundoff * size;
  }

  private _project(
    { layer, slot, firstIndex = 0 }: SpatialOccluder,
    depth: ClipDepthMode,
    width: number,
    height: number,
    base: number,
  ): boolean {
    if (!this._validFace(layer, slot, firstIndex)) {
      return false;
    }

    const geometry = layer.geometry;
    const indices = geometry._rawIndices;
    const data = layer._records;
    const o = slot * INSTANCE_FLOATS;
    const v = geometry._rawVertices;
    const m = this._matrix;
    const xy = this._xy;
    const near = depth === 'webgpu' ? 0 : -1;
    let far = near;
    let margin = 0;

    // Project the exact submitted quad. Clipped depth, poorly conditioned
    // projections and subpixel slivers are unsuitable as evidence of coverage.
    for (let i = 0; i < 4; i++) {
      const k = indices[firstIndex + (i === 3 ? 5 : i)]! * (geometry.stride / 4);
      const x = v[k]!,
        y = v[k + 1]!,
        z = v[k + 2]!;
      const wx = data[o]! * x + data[o + 4]! * y + data[o + 8]! * z + data[o + 3]!;
      const wy = data[o + 1]! * x + data[o + 5]! * y + data[o + 9]! * z + data[o + 7]!;
      const wz = data[o + 2]! * x + data[o + 6]! * y + data[o + 10]! * z + data[o + 11]!;
      const w = m[3]! * wx + m[7]! * wy + m[11]! * wz + m[15]!;
      const u = (m[0]! * wx + m[4]! * wy + m[8]! * wz + m[12]!) / w;
      const t = (m[1]! * wx + m[5]! * wy + m[9]! * wz + m[13]!) / w;
      const d = (m[2]! * wx + m[6]! * wy + m[10]! * wz + m[14]!) / w;
      const magnitude = Math.max(1, Math.abs(u), Math.abs(t));
      const error = this._projectionError(data, o, x, y, z) / w;

      if (!(w > 1e-12 && w < 1e30 && magnitude < 8 && d > near + error && d < 1 - error)) {
        return false;
      }

      xy[i * 2] = u;
      xy[i * 2 + 1] = t;
      margin = Math.max(margin, error * magnitude * 2);
      far = Math.max(far, d + error);
    }

    // Depth is affine in screen space on each triangle. Use the farthest
    // vertex of either triangle and leave room even for a 16-bit depth buffer.
    far += 4 / 65535;

    if (far >= 1 || !this._plane(base, base + 20, 0, 0, 1, -far)) {
      return false;
    }

    return this._edges(layer, slot, base, 2 / Math.min(width, height) + margin);
  }

  private _edges(layer: InstancedMesh3D, slot: number, base: number, inset: number): boolean {
    const xy = this._xy;
    const area = (xy[2]! - xy[0]!) * (xy[5]! - xy[1]!) - (xy[3]! - xy[1]!) * (xy[4]! - xy[0]!);
    const sign = area > 0 ? 1 : -1;
    const reflected = layer.getDeterminant(slot) < 0;
    const front = reflected ? sign < 0 : sign > 0;

    if ((layer.cullMode === 'back' && !front) || (layer.cullMode === 'front' && front)) {
      return false;
    }

    this._scratch[base + 22] = this._scratch[base + 23] = 0;

    for (let i = 0; i < 8; i += 2) {
      const dx = xy[(i + 2) % 8]! - xy[i]!;
      const dy = xy[(i + 3) % 8]! - xy[i + 1]!;
      const length = Math.hypot(dx, dy);
      const a = (-sign * dy) / length;
      const b = (sign * dx) / length;
      const c = -a * xy[i]! - b * xy[i + 1]! - inset;

      // Both other vertices must be strictly inside every edge. This rules
      // out crossed, concave, reversed, grazing and degenerate triangle pairs.
      if (
        !(length > inset && a * xy[(i + 4) % 8]! + b * xy[(i + 5) % 8]! + c > 0 && a * xy[(i + 6) % 8]! + b * xy[(i + 7) % 8]! + c > 0) ||
        !this._plane(base + 4 + i * 2, base + 22, a, b, 0, c)
      ) {
        return false;
      }
    }

    return true;
  }

  private _projectionError(data: Float32Array, o: number, x: number, y: number, z: number): number {
    let magnitude = 0;

    for (let i = o; i < o + 3; i++) {
      magnitude = Math.max(
        magnitude,
        Math.abs(data[i]! * x) + Math.abs(data[i + 4]! * y) + Math.abs(data[i + 8]! * z) + Math.abs(data[o + 3 + (i - o) * 4]!),
      );
    }

    const m = this._matrix;
    let error = 0;

    for (let i = 0; i < 4; i++) {
      error = Math.max(error, magnitude * (Math.abs(m[i]!) + Math.abs(m[i + 4]!) + Math.abs(m[i + 8]!)) + Math.abs(m[i + 12]!));
    }

    return error * roundoff;
  }

  // Pull the clip-space inequality back through the same f32 matrix as the
  // vertex shader. Bound cancellation before normalizing the resulting plane.
  private _plane(offset: number, guard: number, a: number, b: number, c: number, d: number): boolean {
    const m = this._matrix;
    const p = this._scratch;
    let scale = 0;
    let bias = 0;

    for (let i = 0; i < 4; i++) {
      const j = i * 4;
      const x = a * m[j]!,
        y = b * m[j + 1]!,
        z = c * m[j + 2]!,
        w = d * m[j + 3]!;
      p[offset + i] = x + y + z + w;
      const magnitude = Math.abs(x) + Math.abs(y) + Math.abs(z) + Math.abs(w);

      if (i === 3) {
        bias = magnitude;
      } else {
        scale += magnitude;
      }
    }

    const length = Math.hypot(p[offset]!, p[offset + 1]!, p[offset + 2]!);

    if (!(length > 1e-20 && length < 1e20 && bias / length < 1e20 && scale / length < 1e6)) {
      return false;
    }

    for (let i = offset; i < offset + 4; i++) {
      p[i] = p[i]! / length;
    }

    if (c === 1) {
      p[guard] = p[guard + 1] = 0;
    }

    p[guard] = Math.max(p[guard]!, (roundoff * scale) / length);
    p[guard + 1] = Math.max(p[guard + 1]!, roundoff * (1 + bias / length));

    return true;
  }
}
