import { Matrix4 } from './Matrix4';
import { Quaternion } from './Quaternion';
import { Vector3, type Vector3Like } from './Vector3';

// Spatial nodes implement this contract without pulling the scene or renderer into math.
interface TransformOwner {
  readonly destroyed: boolean;
  getWorldVersion(): number;
  getWorldMatrix(): Matrix4;
  _markTransformChanged(): void;
}

const inverseScratch = new Matrix4();

class TransformVector extends Vector3 {
  private readonly _owner: Transform3D;

  public constructor(owner: Transform3D, value = 0) {
    super(value, value, value);
    this._owner = owner;
  }

  public override set(x: number, y: number, z: number): this {
    this._owner.assertMutable();

    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
      throw new RangeError('Spatial transform components must be finite.');
    }

    return super.set(x, y, z);
  }

  protected override _changed(): void {
    this._owner.invalidate();
  }
}

class TransformRotation extends Quaternion {
  private readonly _owner: Transform3D;

  public constructor(owner: Transform3D) {
    super();
    this._owner = owner;
  }

  public override set(x: number, y: number, z: number, w: number): this {
    this._owner.assertMutable();

    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z) || !Number.isFinite(w)) {
      throw new RangeError('Spatial rotations must be finite.');
    }

    return super.set(x, y, z, w);
  }

  protected override _changed(): void {
    this._owner.invalidate();
  }
}

/** Dedicated spatial TRS transform. Mutating any vector or quaternion component invalidates its cached matrix. */
export class Transform3D {
  public readonly position: Vector3 = new TransformVector(this);
  public readonly rotation: Quaternion = new TransformRotation(this);
  public readonly scale: Vector3 = new TransformVector(this, 1);
  public readonly origin: Vector3 = new TransformVector(this);

  private readonly _localMatrix = new Matrix4();
  private readonly _node: TransformOwner | null;
  private _revision = 1;
  private _matrixRevision = 0;

  /** Standalone transforms are useful for native instancing. Node-owned transforms are created by Node3D. */
  public constructor(node: TransformOwner | null = null) {
    this._node = node;
  }

  public get revision(): number {
    return this._revision;
  }

  public get worldVersion(): number {
    return this._node?.getWorldVersion() ?? this._revision;
  }

  /** Called by owned observable values. @internal */
  public invalidate(): void {
    this.assertMutable();
    this._revision++;
    this._node?._markTransformChanged();
  }

  /** Check before a value mutation, so a failed update is atomic. @internal */
  public assertMutable(): void {
    if (this._node?.destroyed === true) {
      throw new Error('A destroyed spatial node cannot be transformed.');
    }
  }

  public setPosition(x: number, y: number, z: number): this {
    this.position.set(x, y, z);

    return this;
  }

  public setScale(x: number, y = x, z = x): this {
    this.scale.set(x, y, z);

    return this;
  }

  public setRotationQuat(x: number, y: number, z: number, w: number): this {
    this.rotation.set(x, y, z, w);

    return this;
  }

  /** Radians, YXZ order: yaw about Y, pitch about X, roll about Z. */
  public setRotationEuler(yaw: number, pitch = 0, roll = 0): this {
    this.rotation.setFromEuler(yaw, pitch, roll);

    return this;
  }

  /** The returned cache must not be mutated; pass out to obtain a writable copy. */
  public getLocalMatrix(out?: Matrix4): Matrix4 {
    if (this._matrixRevision !== this._revision) {
      this._localMatrix.compose(this.position, this.rotation, this.scale, this.origin);
      this._matrixRevision = this._revision;
    }

    return out === undefined ? this._localMatrix : out.copy(this._localMatrix);
  }

  /** The returned cache must not be mutated; pass out to obtain a writable copy. */
  public getWorldMatrix(out?: Matrix4): Matrix4 {
    const matrix = this._node?.getWorldMatrix() ?? this.getLocalMatrix();

    return out === undefined ? matrix : out.copy(matrix);
  }

  /** On singular or numerically unrepresentable inverses, out is unchanged. */
  public getInverseWorldMatrix(out: Matrix4): Matrix4 {
    inverseScratch.copy(this.getWorldMatrix()).invert();

    return out.copy(inverseScratch);
  }

  public toWorld(point: Vector3Like, out: Vector3): Vector3 {
    return this.getWorldMatrix().transformPoint(point, out);
  }

  public toLocal(point: Vector3Like, out: Vector3): Vector3 {
    inverseScratch.copy(this.getWorldMatrix()).invert();

    return inverseScratch.transformPoint(point, out);
  }
}
