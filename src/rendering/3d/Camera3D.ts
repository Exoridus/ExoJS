import { Frustum } from '#math/Frustum';
import { type ClipDepthMode, Matrix4 } from '#math/Matrix4';
import type { Ray3 } from '#math/Ray3';
import { Vector3, type Vector3Like } from '#math/Vector3';

import { Node3D } from './Node3D';

/** Set the initial position and projection. Perspective uses a vertical field of view in radians (default Math.PI / 3). Orthographic mode uses orthoHeight instead. */
export interface CameraOptions3D {
  readonly projection?: 'perspective' | 'orthographic';
  /** Vertical field of view, in radians. */
  readonly fovY?: number;
  readonly orthoHeight?: number;
  readonly near?: number;
  readonly far?: number;
  readonly aspect?: number;
  readonly position?: Vector3Like;
  readonly target?: Vector3Like;
}

/** Pixel viewport in the same logical coordinates used for input and surface dimensions. */
export interface SpatialViewport {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

const upAxis = new Vector3(0, 1, 0);
const targetScratch = new Vector3();
const eyeScratch = new Vector3();
const upScratch = new Vector3();
const rightScratch = new Vector3();
const backScratch = new Vector3();
const farScratch = new Vector3();
const lookScratch = new Matrix4();
const parentInverse = new Matrix4();

const validateSurface = (width: number, height: number, viewport?: SpatialViewport): void => {
  if (
    !(width > 0) ||
    !(height > 0) ||
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    (viewport !== undefined &&
      (!(viewport.width > 0) ||
        !(viewport.height > 0) ||
        !Number.isFinite(viewport.x) ||
        !Number.isFinite(viewport.y) ||
        !Number.isFinite(viewport.width) ||
        !Number.isFinite(viewport.height)))
  ) {
    throw new RangeError('Camera coordinate conversion requires a finite surface and positive viewport dimensions.');
  }
};

/** Spatial camera pose and projection. Views own viewport and render-target composition. */
export class Camera3D extends Node3D {
  public projection: 'perspective' | 'orthographic';
  public fovY: number;
  public orthoHeight: number;
  public near: number;
  public far: number;
  public aspect: number;

  public readonly right = new Vector3(1, 0, 0);
  public readonly up = new Vector3(0, 1, 0);
  public readonly forward = new Vector3(0, 0, -1);

  private readonly _viewMatrix = new Matrix4();
  private readonly _projectionMatrix = new Matrix4();
  private readonly _viewProjectionMatrix = new Matrix4();
  private readonly _inverseViewProjectionMatrix = new Matrix4();
  private readonly _frustum = new Frustum();
  private _depthMode: ClipDepthMode = 'webgl2';
  private _syncedWorldVersion = -1;
  private _projectionMode: 'perspective' | 'orthographic' | null = null;
  private _fovY = NaN;
  private _orthoHeight = NaN;
  private _near = NaN;
  private _far = NaN;
  private _aspect = NaN;
  private _version = 0;

  public constructor(options: CameraOptions3D = {}) {
    super();
    this.projection = options.projection ?? 'perspective';
    this.fovY = options.fovY ?? Math.PI / 3;
    this.orthoHeight = options.orthoHeight ?? 10;
    this.near = options.near ?? 0.1;
    this.far = options.far ?? 1000;
    this.aspect = options.aspect ?? 1;

    if (options.position !== undefined) {
      this.position.copy(options.position);
    }

    if (options.target !== undefined) {
      this.lookAt(options.target);
    }
  }

  public get version(): number {
    return this._version;
  }

  /** Cached matrices are read-only to callers. Call sync after changing the camera. */
  public get viewMatrix(): Matrix4 {
    return this._viewMatrix;
  }

  public get projectionMatrix(): Matrix4 {
    return this._projectionMatrix;
  }

  public get viewProjectionMatrix(): Matrix4 {
    return this._viewProjectionMatrix;
  }

  public get frustum(): Frustum {
    return this._frustum;
  }

  /**
   * Aim the optical forward axis at a world-space target, preserving the current
   * optical eye. With a nonzero transform origin, position compensates the pivot
   * as rotation changes. The up vector is also expressed in world space.
   */
  public lookAt(target: Vector3Like, up: Vector3Like = upAxis): this {
    targetScratch.copy(target);
    upScratch.copy(up);

    if (this.parent !== null) {
      parentInverse.copy(this.parent.getWorldMatrix()).invert();
      parentInverse.transformPoint(targetScratch, targetScratch);
      parentInverse.transformDirection(upScratch, upScratch);
    }

    const local = this.transform.getLocalMatrix().elements;

    return this._aimFromLocalEye(local[12]!, local[13]!, local[14]!);
  }

  public setTarget(x: number, y: number, z: number): this {
    return this.lookAt(targetScratch.set(x, y, z));
  }

  /** Place the optical eye on a world-space orbit, independent of the transform origin. Angles are radians. */
  public setOrbit(yaw: number, pitch: number, distance: number, targetX = 0, targetY = 0, targetZ = 0): this {
    if (!Number.isFinite(yaw) || !Number.isFinite(pitch) || !(distance > 0) || !Number.isFinite(distance)) {
      throw new RangeError('Orbit requires finite angles and a positive finite distance.');
    }

    const cosine = Math.cos(pitch);
    eyeScratch.set(
      targetX + Math.sin(yaw) * cosine * distance,
      targetY + Math.sin(pitch) * distance,
      targetZ + Math.cos(yaw) * cosine * distance,
    );
    targetScratch.set(targetX, targetY, targetZ);
    upScratch.copy(upAxis);

    if (this.parent !== null) {
      parentInverse.copy(this.parent.getWorldMatrix()).invert();
      parentInverse.transformPoint(eyeScratch, eyeScratch);
      parentInverse.transformPoint(targetScratch, targetScratch);
      parentInverse.transformDirection(upScratch, upScratch);
    }

    return this._aimFromLocalEye(eyeScratch.x, eyeScratch.y, eyeScratch.z);
  }

  private _aimFromLocalEye(x: number, y: number, z: number): this {
    const scale = this.scale;

    if (scale.x === 0 || scale.y === 0 || scale.z === 0) {
      throw new RangeError('A camera pose must be invertible.');
    }

    eyeScratch.set(x, y, z);

    if (scale.y < 0) {
      upScratch.multiplyScalar(-1);
    }

    if (scale.z < 0) {
      lookScratch.makeLookAt(targetScratch, eyeScratch, upScratch);
    } else {
      lookScratch.makeLookAt(eyeScratch, targetScratch, upScratch);
    }

    const m = lookScratch.elements;
    rightScratch.set(m[0]!, m[4]!, m[8]!);
    upScratch.set(m[1]!, m[5]!, m[9]!);
    backScratch.set(m[2]!, m[6]!, m[10]!);
    const origin = this.transform.pivot;
    const px = x + rightScratch.x * scale.x * origin.x + upScratch.x * scale.y * origin.y + backScratch.x * scale.z * origin.z;
    const py = y + rightScratch.y * scale.x * origin.x + upScratch.y * scale.y * origin.y + backScratch.y * scale.z * origin.z;
    const pz = z + rightScratch.z * scale.x * origin.x + upScratch.z * scale.y * origin.y + backScratch.z * scale.z * origin.z;

    if (!Number.isFinite(px) || !Number.isFinite(py) || !Number.isFinite(pz)) {
      throw new RangeError('Camera targeting exceeds the finite numerical range.');
    }

    this.rotation.setFromBasis(rightScratch, upScratch, backScratch);
    this.position.set(px, py, pz);

    return this;
  }

  /** Rebuild only when pose, projection parameters or backend depth convention changed. */
  public sync(depth: ClipDepthMode = this._depthMode, aspect = this.aspect): this {
    const world = this.getWorldMatrix();
    const worldVersion = this.getWorldVersion();

    if (
      this._syncedWorldVersion === worldVersion &&
      this._projectionMode === this.projection &&
      this._fovY === this.fovY &&
      this._orthoHeight === this.orthoHeight &&
      this._near === this.near &&
      this._far === this.far &&
      this._aspect === aspect &&
      this._depthMode === depth
    ) {
      return this;
    }

    this._viewMatrix.copy(world).invert();

    if (this.projection === 'perspective') {
      this._projectionMatrix.makePerspective(this.fovY, aspect, this.near, this.far, depth);
    } else {
      const halfHeight = this.orthoHeight * 0.5;
      const halfWidth = halfHeight * aspect;
      this._projectionMatrix.makeOrthographic(-halfWidth, halfWidth, -halfHeight, halfHeight, this.near, this.far, depth);
    }

    this._viewProjectionMatrix.multiplyMatrices(this._projectionMatrix, this._viewMatrix);
    this._inverseViewProjectionMatrix.copy(this._viewProjectionMatrix).invert();
    this._frustum.setFromProjectionMatrix(this._viewProjectionMatrix, depth);
    const m = world.elements;
    this.right.set(m[0]!, m[1]!, m[2]!).normalize();
    this.up.set(m[4]!, m[5]!, m[6]!).normalize();
    this.forward.set(-m[8]!, -m[9]!, -m[10]!).normalize();
    this.aspect = aspect;
    this._syncedWorldVersion = worldVersion;
    this._projectionMode = this.projection;
    this._fovY = this.fovY;
    this._orthoHeight = this.orthoHeight;
    this._near = this.near;
    this._far = this.far;
    this._aspect = aspect;
    this._depthMode = depth;
    this._version++;

    return this;
  }

  /** Project into logical surface pixels and native NDC depth. Returns whether the point is inside the clip volume. */
  public worldToScreen(world: Vector3Like, surfaceWidth: number, surfaceHeight: number, out: Vector3, viewport?: SpatialViewport): boolean {
    validateSurface(surfaceWidth, surfaceHeight, viewport);
    this.sync();
    const m = this._viewProjectionMatrix.elements;
    const w = m[3]! * world.x + m[7]! * world.y + m[11]! * world.z + m[15]!;

    if (!(w > 0) || !Number.isFinite(w)) {
      return false;
    }

    const x = (m[0]! * world.x + m[4]! * world.y + m[8]! * world.z + m[12]!) / w;
    const y = (m[1]! * world.x + m[5]! * world.y + m[9]! * world.z + m[13]!) / w;
    const z = (m[2]! * world.x + m[6]! * world.y + m[10]! * world.z + m[14]!) / w;
    const left = viewport?.x ?? 0;
    const top = viewport?.y ?? 0;
    const width = viewport?.width ?? surfaceWidth;
    const height = viewport?.height ?? surfaceHeight;
    out.set(left + (x * 0.5 + 0.5) * width, top + (0.5 - y * 0.5) * height, z);

    return x >= -1 && x <= 1 && y >= -1 && y <= 1 && z >= (this._depthMode === 'webgpu' ? 0 : -1) && z <= 1;
  }

  /** Ray starts on the near plane, including for orthographic projection. Out is caller-owned. */
  public screenToRay(
    screenX: number,
    screenY: number,
    surfaceWidth: number,
    surfaceHeight: number,
    out: Ray3,
    viewport?: SpatialViewport,
  ): Ray3 {
    validateSurface(surfaceWidth, surfaceHeight, viewport);
    this.sync();
    const x = ((screenX - (viewport?.x ?? 0)) / (viewport?.width ?? surfaceWidth)) * 2 - 1;
    const y = 1 - ((screenY - (viewport?.y ?? 0)) / (viewport?.height ?? surfaceHeight)) * 2;
    const near = this._depthMode === 'webgpu' ? 0 : -1;
    eyeScratch.set(x, y, near);
    this._inverseViewProjectionMatrix.transformPoint(eyeScratch, eyeScratch);
    // A finite interior depth also works for an infinite far plane.
    farScratch.set(x, y, 0.5);
    this._inverseViewProjectionMatrix.transformPoint(farScratch, farScratch).subtract(eyeScratch).normalize();

    return out.set(eyeScratch, farScratch);
  }
}
