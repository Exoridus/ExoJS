/**
 * Standalone `Camera3D` + `SpatialView` mirroring ExoJS v0.22's `Camera2D` + `View` separation.
 *
 * - `Camera3D` owns pose, projection (perspective or orthographic), frustum planes,
 *   camera basis vectors (for GPU billboards), and world<->screen/ray mapping.
 * - `SpatialView` binds a `Camera3D` to a normalized viewport rectangle, optional
 *   offscreen `RenderTexture`, and clear color, allowing multi-view rendering (e.g.
 *   main viewport + minimap/inspector PiP) with zero duplicated camera state.
 */

import type { Color, RenderTexture } from '@codexo/exojs';

export interface ViewportRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

import {
  type ClipDepthMode,
  type Frustum3,
  type Ray3,
  type Vec3,
  frustumCreate,
  frustumFromViewProjection,
  mat4Create,
  mat4Invert,
  mat4LookAt,
  mat4Multiply,
  mat4Ortho,
  mat4Perspective,
  vec3,
  vec3Normalize,
  vec3Sub,
} from './math3d';

export type ProjectionMode = 'perspective' | 'orthographic';

export interface Camera3DOptions {
  readonly projection?: ProjectionMode;
  readonly fovY?: number;
  readonly orthoHeight?: number;
  readonly near?: number;
  readonly far?: number;
  readonly aspect?: number;
  readonly position?: Readonly<Vec3>;
  readonly target?: Readonly<Vec3>;
  readonly up?: Readonly<Vec3>;
}

export class Camera3D {
  public projection: ProjectionMode;
  public fovY: number;
  public orthoHeight: number;
  public near: number;
  public far: number;
  public aspect: number;

  public readonly position: Vec3;
  public readonly target: Vec3;
  public readonly up: Vec3;

  /** Extracted world-space camera basis (updated on `sync`). */
  public readonly right: Vec3 = vec3(1, 0, 0);
  public readonly camUp: Vec3 = vec3(0, 1, 0);
  public readonly forward: Vec3 = vec3(0, 0, -1);

  private readonly _viewMatrix = mat4Create();
  private readonly _projMatrix = mat4Create();
  private readonly _viewProjMatrix = mat4Create();
  private readonly _invViewProjMatrix = mat4Create();
  private readonly _frustum: Frustum3 = frustumCreate();
  private _lastDepthMode: ClipDepthMode = 'webgl2';
  private _version = 0;

  public constructor(options: Camera3DOptions = {}) {
    this.projection = options.projection ?? 'perspective';
    this.fovY = options.fovY ?? (48 * Math.PI) / 180;
    this.orthoHeight = options.orthoHeight ?? 14;
    this.near = options.near ?? 0.2;
    this.far = options.far ?? 180;
    this.aspect = options.aspect ?? 16 / 9;
    this.position = vec3(options.position?.x ?? 0, options.position?.y ?? 8, options.position?.z ?? 14);
    this.target = vec3(options.target?.x ?? 0, options.target?.y ?? 0, options.target?.z ?? 0);
    this.up = vec3(options.up?.x ?? 0, options.up?.y ?? 1, options.up?.z ?? 0);
  }

  public get version(): number {
    return this._version;
  }

  public setPosition(x: number, y: number, z: number): this {
    this.position.x = x;
    this.position.y = y;
    this.position.z = z;

    return this;
  }

  public setTarget(x: number, y: number, z: number): this {
    this.target.x = x;
    this.target.y = y;
    this.target.z = z;

    return this;
  }

  public setOrbit(yaw: number, pitch: number, distance: number, targetX = 0, targetY = 0, targetZ = 0): this {
    const clampedPitch = Math.max(-Math.PI * 0.48, Math.min(Math.PI * 0.48, pitch));
    const cp = Math.cos(clampedPitch);

    this.target.x = targetX;
    this.target.y = targetY;
    this.target.z = targetZ;
    this.position.x = targetX + Math.sin(yaw) * cp * distance;
    this.position.y = targetY + Math.sin(clampedPitch) * distance;
    this.position.z = targetZ + Math.cos(yaw) * cp * distance;

    return this;
  }

  public sync(depthMode: ClipDepthMode, aspect = this.aspect): this {
    this.aspect = Math.max(aspect, 1e-4);
    this._lastDepthMode = depthMode;
    mat4LookAt(this._viewMatrix, this.position, this.target, this.up);

    // Extract orthonormal camera basis from view matrix rows (column-major).
    this.right.x = this._viewMatrix[0]!;
    this.right.y = this._viewMatrix[4]!;
    this.right.z = this._viewMatrix[8]!;

    this.camUp.x = this._viewMatrix[1]!;
    this.camUp.y = this._viewMatrix[5]!;
    this.camUp.z = this._viewMatrix[9]!;

    this.forward.x = -this._viewMatrix[2]!;
    this.forward.y = -this._viewMatrix[6]!;
    this.forward.z = -this._viewMatrix[10]!;

    if (this.projection === 'orthographic') {
      const halfH = this.orthoHeight * 0.5;
      const halfW = halfH * this.aspect;
      mat4Ortho(this._projMatrix, -halfW, halfW, -halfH, halfH, this.near, this.far, depthMode);
    } else {
      mat4Perspective(this._projMatrix, this.fovY, this.aspect, this.near, this.far, depthMode);
    }

    mat4Multiply(this._viewProjMatrix, this._projMatrix, this._viewMatrix);
    mat4Invert(this._invViewProjMatrix, this._viewProjMatrix);
    frustumFromViewProjection(this._frustum, this._viewProjMatrix, depthMode);
    this._version++;

    return this;
  }

  public get viewMatrix(): Float32Array {
    return this._viewMatrix;
  }

  public get projectionMatrix(): Float32Array {
    return this._projMatrix;
  }

  public get viewProjectionMatrix(): Float32Array {
    return this._viewProjMatrix;
  }

  public get frustum(): Readonly<Frustum3> {
    return this._frustum;
  }

  /**
   * Unproject logical screen coordinates `(screenX, screenY)` within a surface
   * `(surfaceWidth, surfaceHeight)` (and optional normalized viewport) into a world-space ray.
   */
  public screenToRay(
    screenX: number,
    screenY: number,
    surfaceWidth: number,
    surfaceHeight: number,
    outRay: Ray3,
    viewport?: Readonly<ViewportRect>,
  ): Ray3 {
    const vx = viewport ? viewport.x * surfaceWidth : 0;
    const vy = viewport ? viewport.y * surfaceHeight : 0;
    const vw = viewport ? viewport.width * surfaceWidth : surfaceWidth;
    const vh = viewport ? viewport.height * surfaceHeight : surfaceHeight;

    const ndcX = ((screenX - vx) / Math.max(vw, 1)) * 2 - 1;
    const ndcY = 1 - ((screenY - vy) / Math.max(vh, 1)) * 2;
    const nearZ = this._lastDepthMode === 'webgpu' ? 0 : -1;
    const farZ = 1;

    const m = this._invViewProjMatrix;

    const nw = m[3]! * ndcX + m[7]! * ndcY + m[11]! * nearZ + m[15]!;
    const invNw = Math.abs(nw) > 1e-8 ? 1 / nw : 1;
    const nx = (m[0]! * ndcX + m[4]! * ndcY + m[8]! * nearZ + m[12]!) * invNw;
    const ny = (m[1]! * ndcX + m[5]! * ndcY + m[9]! * nearZ + m[13]!) * invNw;
    const nz = (m[2]! * ndcX + m[6]! * ndcY + m[10]! * nearZ + m[14]!) * invNw;

    const fw = m[3]! * ndcX + m[7]! * ndcY + m[11]! * farZ + m[15]!;
    const invFw = Math.abs(fw) > 1e-8 ? 1 / fw : 1;
    const fx = (m[0]! * ndcX + m[4]! * ndcY + m[8]! * farZ + m[12]!) * invFw;
    const fy = (m[1]! * ndcX + m[5]! * ndcY + m[9]! * farZ + m[13]!) * invFw;
    const fz = (m[2]! * ndcX + m[6]! * ndcY + m[10]! * farZ + m[14]!) * invFw;

    outRay.origin.x = nx;
    outRay.origin.y = ny;
    outRay.origin.z = nz;

    const dir = vec3(fx, fy, fz);
    vec3Sub(dir, dir, outRay.origin);
    vec3Normalize(outRay.direction, dir);

    return outRay;
  }

  /** Project a 3D world point into logical screen coordinates `(x, y, ndcZ)` + `visible`. */
  public worldToScreen(
    world: Readonly<Vec3>,
    surfaceWidth: number,
    surfaceHeight: number,
    out: Vec3,
    viewport?: Readonly<ViewportRect>,
  ): boolean {
    const m = this._viewProjMatrix;
    const x = world.x;
    const y = world.y;
    const z = world.z;
    const clipW = m[3]! * x + m[7]! * y + m[11]! * z + m[15]!;

    if (clipW <= 1e-6) {
      out.x = -1e6;
      out.y = -1e6;
      out.z = -1;

      return false;
    }

    const invW = 1 / clipW;
    const ndcX = (m[0]! * x + m[4]! * y + m[8]! * z + m[12]!) * invW;
    const ndcY = (m[1]! * x + m[5]! * y + m[9]! * z + m[13]!) * invW;
    const ndcZ = (m[2]! * x + m[6]! * y + m[10]! * z + m[14]!) * invW;

    const vx = viewport ? viewport.x * surfaceWidth : 0;
    const vy = viewport ? viewport.y * surfaceHeight : 0;
    const vw = viewport ? viewport.width * surfaceWidth : surfaceWidth;
    const vh = viewport ? viewport.height * surfaceHeight : surfaceHeight;

    out.x = vx + (ndcX * 0.5 + 0.5) * vw;
    out.y = vy + (0.5 - ndcY * 0.5) * vh;
    out.z = ndcZ;

    const minZ = this._lastDepthMode === 'webgpu' ? 0 : -1;

    return ndcX >= -1 && ndcX <= 1 && ndcY >= -1 && ndcY <= 1 && ndcZ >= minZ && ndcZ <= 1;
  }
}

export interface SpatialViewOptions {
  readonly camera: Camera3D;
  readonly viewport?: Readonly<ViewportRect>;
  readonly target?: RenderTexture | null;
  readonly clear?: Color | null;
}

export class SpatialView {
  public readonly camera: Camera3D;
  public readonly viewport: ViewportRect;
  public target: RenderTexture | null;
  public clear: Color | null;

  public constructor(options: SpatialViewOptions) {
    this.camera = options.camera;
    this.viewport = options.viewport
      ? { x: options.viewport.x, y: options.viewport.y, width: options.viewport.width, height: options.viewport.height }
      : { x: 0, y: 0, width: 1, height: 1 };
    this.target = options.target ?? null;
    this.clear = options.clear ?? null;
  }
}
