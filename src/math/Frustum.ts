import type { Box3 } from './Box3';
import type { ClipDepthMode, Matrix4 } from './Matrix4';
import { Plane3 } from './Plane3';
import type { Sphere3 } from './Sphere3';
import type { Vector3Like } from './Vector3';

/** Six inward-facing world-space planes, extracted from a view-projection matrix. */
export class Frustum {
  public readonly planes: readonly Plane3[] = [new Plane3(), new Plane3(), new Plane3(), new Plane3(), new Plane3(), new Plane3()];

  /** Left, right, bottom, top, near and far, respecting the backend depth convention. */
  public setFromProjectionMatrix(matrix: Matrix4, depth: ClipDepthMode = 'webgl2'): this {
    const m = matrix.elements;

    for (let axis = 0; axis < 2; axis++) {
      this.planes[axis * 2]!.set(m[3]! + m[axis]!, m[7]! + m[axis + 4]!, m[11]! + m[axis + 8]!, m[15]! + m[axis + 12]!).normalize();
      this.planes[axis * 2 + 1]!.set(m[3]! - m[axis]!, m[7]! - m[axis + 4]!, m[11]! - m[axis + 8]!, m[15]! - m[axis + 12]!).normalize();
    }

    if (depth === 'webgpu') {
      this.planes[4]!.set(m[2]!, m[6]!, m[10]!, m[14]!).normalize();
    } else {
      this.planes[4]!.set(m[3]! + m[2]!, m[7]! + m[6]!, m[11]! + m[10]!, m[15]! + m[14]!).normalize();
    }

    const far = this.planes[5]!;
    far.set(m[3]! - m[2]!, m[7]! - m[6]!, m[11]! - m[10]!, m[15]! - m[14]!);

    if (far.normal.x === 0 && far.normal.y === 0 && far.normal.z === 0 && far.constant > 0) {
      // Infinite perspective far plane: every finite point is inside it.
      far.constant = Infinity;
    } else {
      far.normalize();
    }

    return this;
  }

  public containsPoint(point: Vector3Like): boolean {
    for (const plane of this.planes) {
      if (plane.distanceToPoint(point) < 0) {
        return false;
      }
    }

    return true;
  }

  public intersectsSphere(sphere: Sphere3): boolean {
    if (sphere.empty) {
      return false;
    }

    for (const plane of this.planes) {
      if (plane.distanceToPoint(sphere.center) < -sphere.radius) {
        return false;
      }
    }

    return true;
  }

  public intersectsBox(box: Box3): boolean {
    if (box.empty) {
      return false;
    }

    for (const plane of this.planes) {
      const n = plane.normal;
      const distance =
        n.x * (n.x < 0 ? box.min.x : box.max.x) +
        n.y * (n.y < 0 ? box.min.y : box.max.y) +
        n.z * (n.z < 0 ? box.min.z : box.max.z) +
        plane.constant;

      if (distance < 0) {
        return false;
      }
    }

    return true;
  }
}
