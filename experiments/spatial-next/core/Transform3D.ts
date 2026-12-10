/**
 * Dedicated 3D hierarchy (`Node3D` + `Transform3D`) keeping 2D `SceneNode` untouched.
 *
 * Mirrors ExoJS's `SceneNode` lazy world-matrix version-stamping invariant:
 * - Local TRS mutations mark `_localDirty = true` without walking descendants.
 * - `getWorldMatrix()` lazily recomposes only when local is dirty or parent version advanced.
 * - Declares `transformDimension = '3d'` matching ExoJS's dimensional boundary guard.
 */

import { type Quat, type Vec3, mat4ComposeTRS, mat4Copy, mat4Create, mat4Multiply, quatFromEulerYXZ, quatIdentity, vec3 } from './math3d';

let nextWorldVersion = 1;

export class Transform3D {
  private readonly _position: Vec3 = vec3(0, 0, 0);
  private readonly _rotation: Quat = quatIdentity();
  private readonly _scale: Vec3 = vec3(1, 1, 1);
  private readonly _localMatrix: Float32Array = mat4Create();
  private readonly _worldMatrix: Float32Array = mat4Create();

  private _localDirty = true;
  private _worldVersion = 1;
  private _parentVersion = 0;

  public get position(): Readonly<Vec3> {
    return this._position;
  }

  public get rotation(): Readonly<Quat> {
    return this._rotation;
  }

  public get scale(): Readonly<Vec3> {
    return this._scale;
  }

  public get worldVersion(): number {
    return this._worldVersion;
  }

  public setPosition(x: number, y: number, z: number): this {
    if (this._position.x !== x || this._position.y !== y || this._position.z !== z) {
      this._position.x = x;
      this._position.y = y;
      this._position.z = z;
      this._localDirty = true;
    }

    return this;
  }

  public setRotationQuat(x: number, y: number, z: number, w: number): this {
    if (this._rotation.x !== x || this._rotation.y !== y || this._rotation.z !== z || this._rotation.w !== w) {
      this._rotation.x = x;
      this._rotation.y = y;
      this._rotation.z = z;
      this._rotation.w = w;
      this._localDirty = true;
    }

    return this;
  }

  public setRotationEuler(yaw: number, pitch = 0, roll = 0): this {
    quatFromEulerYXZ(this._rotation, yaw, pitch, roll);
    this._localDirty = true;

    return this;
  }

  public setScale(x: number, y = x, z = x): this {
    if (this._scale.x !== x || this._scale.y !== y || this._scale.z !== z) {
      this._scale.x = x;
      this._scale.y = y;
      this._scale.z = z;
      this._localDirty = true;
    }

    return this;
  }

  public getLocalMatrix(): Float32Array {
    if (this._localDirty) {
      mat4ComposeTRS(this._localMatrix, this._position, this._rotation, this._scale);
      this._localDirty = false;
      this._worldVersion = ++nextWorldVersion;
    }

    return this._localMatrix;
  }

  public syncWorld(parent: Transform3D | null): Float32Array {
    const localChanged = this._localDirty;
    const local = this.getLocalMatrix();

    if (parent === null) {
      if (localChanged || this._parentVersion !== 0) {
        mat4Copy(this._worldMatrix, local);
        this._parentVersion = 0;
        this._worldVersion = ++nextWorldVersion;
      }

      return this._worldMatrix;
    }

    const parentWorld = parent.syncWorld(null);
    const parentVer = parent._worldVersion;

    if (localChanged || this._parentVersion !== parentVer) {
      mat4Multiply(this._worldMatrix, parentWorld, local);
      this._parentVersion = parentVer;
      this._worldVersion = ++nextWorldVersion;
    }

    return this._worldMatrix;
  }

  /** Compose against an already-synced parent world matrix. */
  public syncWithParentMatrix(parentWorld: Float32Array | null, parentVersion: number): Float32Array {
    const localChanged = this._localDirty;
    const local = this.getLocalMatrix();

    if (parentWorld === null) {
      if (localChanged || this._parentVersion !== 0) {
        mat4Copy(this._worldMatrix, local);
        this._parentVersion = 0;
        this._worldVersion = ++nextWorldVersion;
      }

      return this._worldMatrix;
    }

    if (localChanged || this._parentVersion !== parentVersion) {
      mat4Multiply(this._worldMatrix, parentWorld, local);
      this._parentVersion = parentVersion;
      this._worldVersion = ++nextWorldVersion;
    }

    return this._worldMatrix;
  }
}

export class Node3D {
  public readonly transformDimension = '3d' as const;
  public readonly transform = new Transform3D();
  public name: string;
  public visible = true;

  private _parent: Node3D | null = null;
  private _children: Node3D[] | null = null;

  public constructor(name = '') {
    this.name = name;
  }

  public get parent(): Node3D | null {
    return this._parent;
  }

  public get children(): readonly Node3D[] {
    return this._children ?? emptyChildren;
  }

  public addChild(child: Node3D): this {
    if (child._parent === this) {
      return this;
    }

    if (child._parent !== null) {
      child._parent.removeChild(child);
    }

    if (this._children === null) {
      this._children = [];
    }

    child._parent = this;
    this._children.push(child);

    return this;
  }

  public removeChild(child: Node3D): this {
    if (child._parent !== this || this._children === null) {
      return this;
    }

    const idx = this._children.indexOf(child);

    if (idx >= 0) {
      this._children.splice(idx, 1);
      child._parent = null;
    }

    return this;
  }

  public getWorldMatrix(): Float32Array {
    if (this._parent === null) {
      return this.transform.syncWithParentMatrix(null, 0);
    }

    const parentWorld = this._parent.getWorldMatrix();

    return this.transform.syncWithParentMatrix(parentWorld, this._parent.transform.worldVersion);
  }
}

const emptyChildren: readonly Node3D[] = Object.freeze([]);
