import { Box3 } from '#math/Box3';
import { Matrix4 } from '#math/Matrix4';
import { Ray3 } from '#math/Ray3';
import { Sphere3 } from '#math/Sphere3';
import { Vector3 } from '#math/Vector3';
import { nextRayCandidate } from '#rendering/3d/rendering/populationTransform';

import type { Camera3D } from './Camera3D';
import type { Geometry3D } from './Geometry3D';
import { INSTANCE_FLOATS, InstancedMesh3D } from './InstancedMesh3D';
import { Mesh3D } from './Mesh3D';
import type { Node3D } from './Node3D';
import { InstanceFlag } from './spatialTypes';

/** Restricts a picking query by distance and node filter and selects the camera and intersection mode. */
export interface SpatialPickOptions {
  /** Bounds are conservative; triangles intersect authored positions and do not sample alpha/custom vertex displacement. */
  readonly mode?: 'bounds' | 'triangles';
  readonly camera?: Camera3D;
  readonly maxDistance?: number;
  readonly filter?: (node: Mesh3D | InstancedMesh3D) => boolean;
}

/** Identifies the hit node, point and distance. Triangle and instance details are available for the corresponding hit kinds. */
export interface SpatialPickResult {
  readonly node: Mesh3D | InstancedMesh3D;
  readonly point: Vector3;
  readonly distance: number;
  readonly kind: 'bounds' | 'triangle';
  readonly triangle: number | null;
  readonly instanceSlot: number | null;
  readonly instanceId: number | null;
}

/** Reusable CPU picker. Exact indexed triangle tests are available independently of approximate bounds. */
export class SpatialRaycaster {
  private readonly _box = new Box3();
  private readonly _sphere = new Sphere3();
  private readonly _matrix = new Matrix4();
  private readonly _ray = new Ray3();
  private readonly _point = new Vector3();
  private readonly _nearestPoint = new Vector3();
  private readonly _a = new Vector3();
  private readonly _b = new Vector3();
  private readonly _c = new Vector3();
  private _options: SpatialPickOptions = {};
  private _nearest = Infinity;
  private _node: Mesh3D | InstancedMesh3D | null = null;
  private _slot: number | null = null;
  private _triangle: number | null = null;
  private _casting = false;

  private readonly _visit = (node: Node3D): void => {
    if (!node.worldVisible || node.destroyed || !(node instanceof Mesh3D || node instanceof InstancedMesh3D)) {
      return;
    }

    if (node.geometry.destroyed || node.material.destroyed || this._options.filter?.(node) === false) {
      return;
    }

    if (node instanceof Mesh3D) {
      if (this._ray.distanceToBox(node.getWorldBounds(this._box)) === null) {
        return;
      }

      if (this._options.mode === 'bounds') {
        if (this._ray.intersectBox(this._box, this._point) !== null) {
          this._record(node, null, null);
        }
      } else {
        node.getRenderMatrix(this._matrix);

        const sprite = node._asSprite3D;

        if (sprite !== null && sprite.billboard !== 'fixed') {
          this._billboard(
            sprite.billboard === 'spherical' ? InstanceFlag.BillboardSpherical : InstanceFlag.BillboardCylindrical,
            sprite.billboardRoll,
          );
        }

        this._triangles(node, null, node.geometry);
      }

      return;
    }

    this._instances(node);
  };

  private _instances(node: InstancedMesh3D): void {
    node._syncRecords();
    const world = node._population === null ? null : node.getWorldMatrix().elements;
    const { count } = node;

    for (let slot = -1; (slot = nextRayCandidate(this._ray, node._centers, node.activeData, world, slot + 1, count)) < count;) {
      node.getInstanceWorldSphere(slot, this._sphere);

      if (this._ray.intersectSphere(this._sphere, this._point) === null) {
        continue;
      }

      if (this._options.mode === 'bounds') {
        this._record(node, slot, null);
      } else {
        node.getInstanceWorldMatrix(slot, this._matrix);
        this._billboard(node._records[slot * INSTANCE_FLOATS + 21] ?? 0);
        this._triangles(node, slot, node.geometry);
      }
    }
  }

  public cast(root: Node3D, ray: Ray3, options: SpatialPickOptions = {}): SpatialPickResult | null {
    if (this._casting) {
      throw new Error('SpatialRaycaster.cast is not reentrant.');
    }

    if (root.destroyed) {
      throw new Error('Cannot pick a destroyed spatial root.');
    }

    const maximum = options.maxDistance ?? Infinity;

    if (!(maximum >= 0)) {
      throw new RangeError('Picking distance must be nonnegative.');
    }

    this._casting = true;

    try {
      this._options = options;
      this._ray.copy(ray);
      this._nearest = maximum;
      this._node = null;
      this._slot = this._triangle = null;
      options.camera?.sync();
      root.updateWorldTransforms();
      root.traverse(this._visit);

      return this._result();
    } finally {
      this._casting = false;
      this._options = {};
    }
  }

  private _result(): SpatialPickResult | null {
    const node = this._node;

    if (node === null) {
      return null;
    }

    return {
      node,
      point: this._nearestPoint.clone(),
      distance: this._nearest,
      kind: this._triangle === null ? 'bounds' : 'triangle',
      triangle: this._triangle,
      instanceSlot: this._slot,
      instanceId: node instanceof InstancedMesh3D && this._slot !== null ? node.getUserId(this._slot) : null,
    };
  }

  private _record(node: Mesh3D | InstancedMesh3D, slot: number | null, triangle: number | null): void {
    const distance = this._point.distanceTo(this._ray.origin);

    if (distance > this._nearest || !Number.isFinite(distance)) {
      return;
    }

    this._nearest = distance;
    this._node = node;
    this._slot = slot;
    this._triangle = triangle;
    this._nearestPoint.copy(this._point);
  }

  private _triangles(node: Mesh3D | InstancedMesh3D, slot: number | null, geometry: Geometry3D): void {
    const vertices = geometry._rawVertices;
    const indices = geometry._rawIndices;
    const stride = geometry.stride / 4;

    for (let index = 0; index < indices.length; index += 3) {
      const a = (indices[index] ?? 0) * stride;
      const b = (indices[index + 1] ?? 0) * stride;
      const c = (indices[index + 2] ?? 0) * stride;
      this._a.set(vertices[a] ?? 0, vertices[a + 1] ?? 0, vertices[a + 2] ?? 0);
      this._b.set(vertices[b] ?? 0, vertices[b + 1] ?? 0, vertices[b + 2] ?? 0);
      this._c.set(vertices[c] ?? 0, vertices[c + 1] ?? 0, vertices[c + 2] ?? 0);
      this._matrix.transformPoint(this._a, this._a);
      this._matrix.transformPoint(this._b, this._b);
      this._matrix.transformPoint(this._c, this._c);

      if (this._ray.intersectTriangle(this._a, this._b, this._c, this._point) !== null) {
        this._record(node, slot, index / 3);
      }
    }
  }

  private _billboard(flags: number, authoredRoll?: number): void {
    const mode = flags & (InstanceFlag.BillboardCylindrical | InstanceFlag.BillboardSpherical);

    if (mode === 0) {
      return;
    }

    const camera = this._options.camera;

    if (camera === undefined) {
      throw new Error('Billboard triangle picking requires the rendering camera.');
    }

    const m = this._matrix.elements;
    const sx = Math.hypot(m[0] ?? 0, m[1] ?? 0, m[2] ?? 0) * (this._reflected() ? -1 : 1);
    const sy = Math.hypot(m[4] ?? 0, m[5] ?? 0, m[6] ?? 0);
    let rightX = camera.right.x,
      rightY = camera.right.y,
      rightZ = camera.right.z;
    let upX = camera.up.x,
      upY = camera.up.y,
      upZ = camera.up.z;

    if ((mode & InstanceFlag.BillboardCylindrical) !== 0) {
      const length = Math.hypot(camera.right.x, camera.right.z);
      rightX = length > 1e-4 ? camera.right.x / length : 1;
      rightY = 0;
      rightZ = length > 1e-4 ? camera.right.z / length : 0;
      upX = upZ = 0;
      upY = 1;
    }

    const turn = Math.PI * 2;
    const encodedRoll =
      authoredRoll === undefined ? flags >>> 6 : Math.round((((authoredRoll % turn) + turn) % turn) * (65536 / turn)) & 65535;
    const roll = encodedRoll * (turn / 65536);
    const sine = Math.sin(roll),
      cosine = Math.cos(roll);
    m[0] = (rightX * cosine + upX * sine) * sx;
    m[1] = (rightY * cosine + upY * sine) * sx;
    m[2] = (rightZ * cosine + upZ * sine) * sx;
    m[4] = (-rightX * sine + upX * cosine) * sy;
    m[5] = (-rightY * sine + upY * cosine) * sy;
    m[6] = (-rightZ * sine + upZ * cosine) * sy;
  }

  private _reflected(): boolean {
    const m = this._matrix.elements;
    this._a.set(m[0] ?? 0, m[1] ?? 0, m[2] ?? 0);
    this._b.set(m[4] ?? 0, m[5] ?? 0, m[6] ?? 0);
    this._c.set(m[8] ?? 0, m[9] ?? 0, m[10] ?? 0);

    return this._a.dot(this._b.cross(this._c)) < 0;
  }
}
