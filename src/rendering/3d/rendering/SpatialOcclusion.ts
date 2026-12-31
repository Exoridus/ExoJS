import type { ClipDepthMode } from '#math/Matrix4';
import type { Camera3D } from '#rendering/3d/Camera3D';
import { INSTANCE_FLOATS, type InstancedMesh3D } from '#rendering/3d/InstancedMesh3D';
import { InstanceFlag } from '#rendering/3d/spatialTypes';

import { linearDeterminant } from './populationTransform';

/** A pair of submitted triangles with indices a,b,c,a,c,d. The slot is borrowed, including after reuse. */
export interface SpatialOccluder {
  readonly layer: InstancedMesh3D;
  readonly slot: number;
  /** Offset into the index buffer, in indices. Defaults to zero. */
  readonly firstIndex?: number;
}

const isQuad = (indices: Uint16Array | Uint32Array, start: number): boolean =>
  start >= 0 &&
  start % 3 === 0 &&
  start + 6 <= indices.length &&
  indices[start] === indices[start + 3] &&
  indices[start + 2] === indices[start + 4];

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
  private readonly _world = new Float64Array(3);
  private readonly _clip = new Float64Array(4);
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
    return (
      this._count !== 0 &&
      layer.frustumCulling &&
      layer !== this._faces[0]?.layer &&
      layer !== this._faces[1]?.layer &&
      layer._occlusionRecords !== null
    );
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

  private _project(
    { layer, slot, firstIndex = 0 }: SpatialOccluder,
    depth: ClipDepthMode,
    width: number,
    height: number,
    base: number,
  ): boolean {
    if (!layer.isActive(slot) || !layer.worldVisible || layer.material.opacity !== 1) {
      return false;
    }

    // Use the same synchronized world records for eligibility, winding and projection.
    const data = layer._occlusionRecords;
    const geometry = layer.geometry;
    const indices = geometry._rawIndices;
    const o = slot * INSTANCE_FLOATS;

    if (data === null || !isQuad(indices, firstIndex) || (data[o + 21]! & InstanceFlag.AlphaCutout) !== 0 || data[o + 15] !== 1) {
      return false;
    }

    // A nearly singular transform may round to opposite windings in
    // CPU and GPU selection. Such a face cannot establish coverage.
    const size =
      Math.hypot(data[o]!, data[o + 1]!, data[o + 2]!) *
      Math.hypot(data[o + 4]!, data[o + 5]!, data[o + 6]!) *
      Math.hypot(data[o + 8]!, data[o + 9]!, data[o + 10]!);

    const determinant = linearDeterminant(data, o);

    if (!(Math.abs(determinant) > roundoff * size)) {
      return false;
    }

    const v = geometry._rawVertices;
    const clip = this._clip;
    const xy = this._xy;
    const near = depth === 'webgpu' ? 0 : -1;
    let far = near;
    let margin = 0;

    // Project the exact submitted quad. Clipped depth, poorly conditioned
    // projections and subpixel slivers are unsuitable as evidence of coverage.
    for (let i = 0; i < 4; i++) {
      const k = indices[firstIndex + (i === 3 ? 5 : i)]! * (geometry.stride / 4);
      const uncertainty = this._projectVertex(data, o, v[k]!, v[k + 1]!, v[k + 2]!);
      const w = clip[3]!;
      const u = clip[0]! / w;
      const t = clip[1]! / w;
      const d = clip[2]! / w;
      const magnitude = Math.max(1, Math.abs(u), Math.abs(t));
      const error = uncertainty / w;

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
    this._scratch.fill(0, base + 20, base + panelStride);

    if (far >= 1 || !this._plane(base, base + 20, 0, 0, 1, -far)) {
      return false;
    }

    return this._edges(layer, determinant < 0, base, 2 / Math.min(width, height) + margin);
  }

  private _edges(layer: InstancedMesh3D, reflected: boolean, base: number, inset: number): boolean {
    const xy = this._xy;
    const area = (xy[2]! - xy[0]!) * (xy[5]! - xy[1]!) - (xy[3]! - xy[1]!) * (xy[4]! - xy[0]!);
    const sign = area > 0 ? 1 : -1;
    const front = reflected ? sign < 0 : sign > 0;

    if ((layer.cullMode === 'back' && !front) || (layer.cullMode === 'front' && front)) {
      return false;
    }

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

  // Accumulate the absolute error bound alongside each transform, before cancellation.
  private _projectVertex(data: Float32Array, o: number, x: number, y: number, z: number): number {
    const world = this._world;
    let magnitude = 0;

    for (let i = 0; i < 3; i++) {
      const a = data[o + i]! * x;
      const b = data[o + i + 4]! * y;
      const c = data[o + i + 8]! * z;
      const translation = data[o + 3 + i * 4]!;
      world[i] = a + b + c + translation;
      magnitude = Math.max(magnitude, Math.abs(a) + Math.abs(b) + Math.abs(c) + Math.abs(translation));
    }

    const m = this._matrix;
    let error = 0;

    for (let i = 0; i < 4; i++) {
      const a = m[i]!,
        b = m[i + 4]!,
        c = m[i + 8]!,
        d = m[i + 12]!;
      this._clip[i] = a * world[0]! + b * world[1]! + c * world[2]! + d;
      error = Math.max(error, magnitude * (Math.abs(a) + Math.abs(b) + Math.abs(c)) + Math.abs(d));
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

    p[guard] = Math.max(p[guard]!, (roundoff * scale) / length);
    p[guard + 1] = Math.max(p[guard + 1]!, roundoff * (1 + bias / length));

    return true;
  }
}
