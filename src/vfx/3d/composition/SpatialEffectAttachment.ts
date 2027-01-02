import { Matrix4 } from '#math/Matrix4';
import { Quaternion } from '#math/Quaternion';
import { Vector3 } from '#math/Vector3';
import { Node3D } from '#rendering/3d/Node3D';
import { readSpatialNumber } from '#vfx/3d/spatialSampling';

/** A live socket provider may replace its node without transferring node ownership. */
export interface EffectAttachmentSource3D {
  getNode(): Node3D | null;
}

/** Supplies the transform for an attached effect from a spatial node or a custom attachment source. */
export type EffectAttachmentTarget3D = Node3D | EffectAttachmentSource3D;

/** Controls whether an attached effect follows rotation and scale, and what happens when its target is destroyed. */
export interface EffectAttachmentOptions3D {
  readonly inheritRotation?: boolean;
  readonly inheritScale?: boolean;
  readonly onDestroyed?: 'drain' | 'cancel';
}

/** Rejects an affine shear instead of silently turning it into a different spatial transform. */
const decompose = (matrix: Matrix4, position: Vector3, rotation: Quaternion, scale: Vector3): void => {
  const elements = matrix.elements;
  const ax = readSpatialNumber(elements, 0);
  const ay = readSpatialNumber(elements, 1);
  const az = readSpatialNumber(elements, 2);
  const bx = readSpatialNumber(elements, 4);
  const by = readSpatialNumber(elements, 5);
  const bz = readSpatialNumber(elements, 6);
  const cx = readSpatialNumber(elements, 8);
  const cy = readSpatialNumber(elements, 9);
  const cz = readSpatialNumber(elements, 10);
  let sx = Math.hypot(ax, ay, az);
  const sy = Math.hypot(bx, by, bz);
  const sz = Math.hypot(cx, cy, cz);

  if (sx === 0 || sy === 0 || sz === 0) {
    throw new RangeError('A following spatial effect requires a nonsingular attachment transform.');
  }

  const shear = Math.max(
    Math.abs((ax * bx + ay * by + az * bz) / (sx * sy)),
    Math.abs((ax * cx + ay * cy + az * cz) / (sx * sz)),
    Math.abs((bx * cx + by * cy + bz * cz) / (sy * sz)),
  );

  if (shear > 1e-8) {
    throw new RangeError('The spatial attachment would require shear. Parent the effect in the native hierarchy, or follow position only.');
  }

  if (ax * (by * cz - bz * cy) - bx * (ay * cz - az * cy) + cx * (ay * bz - az * by) < 0) {
    sx = -sx;
  }

  rotation.setFromBasis(
    { x: ax / sx, y: ay / sx, z: az / sx },
    { x: bx / sy, y: by / sy, z: bz / sy },
    { x: cx / sz, y: cy / sz, z: cz / sz },
  );
  position.set(readSpatialNumber(elements, 12), readSpatialNumber(elements, 13), readSpatialNumber(elements, 14));
  scale.set(sx, sy, sz);
};

/** Per-instance attachment scratch; never allocated per frame and never owns the target. */
export class SpatialEffectAttachment {
  private readonly _world = new Matrix4();
  private readonly _inverse = new Matrix4();
  private readonly _offset = new Matrix4();
  private readonly _position = new Vector3();
  private readonly _rotation = new Quaternion();
  private readonly _scale = new Vector3();
  private readonly _offsetPosition = new Vector3();
  private _target: EffectAttachmentTarget3D | null = null;
  private _options: EffectAttachmentOptions3D = {};

  public constructor(private readonly _owner: Node3D) {
    this._offset.copy(_owner.transform.getLocalMatrix());
    this._offsetPosition.copy(_owner.position);
  }

  public attach(target: EffectAttachmentTarget3D, options: EffectAttachmentOptions3D): void {
    this._validate(this._resolve(target));
    this._target = target;
    this._options = { ...options };
  }

  public detach(): void {
    this._target = null;
  }

  /** Returns a terminal attachment policy; undefined means the effect may keep playing. */
  public sync(): 'drain' | 'cancel' | undefined {
    if (this._target === null) {
      return undefined;
    }

    const target = this._resolve(this._target);

    if (target === null || target.destroyed) {
      this._target = null;

      return this._options.onDestroyed ?? 'drain';
    }

    this._validate(target);
    const source = target.getWorldMatrix();
    this._world.copy(source);

    if (this._options.inheritRotation === false || this._options.inheritScale === false) {
      source.transformPoint(this._offsetPosition, this._position);
      const x = this._position.x;
      const y = this._position.y;
      const z = this._position.z;

      if (this._options.inheritRotation === false && this._options.inheritScale === false) {
        this._rotation.identity();
        this._scale.set(1, 1, 1);
      } else {
        decompose(source, this._position, this._rotation, this._scale);

        if (this._options.inheritRotation === false) {
          this._rotation.identity();
        }

        if (this._options.inheritScale === false) {
          this._scale.set(1, 1, 1);
        }
      }

      this._world.compose(this._position.set(0, 0, 0), this._rotation, this._scale).multiply(this._offset);
      this._world.elements[12] = x;
      this._world.elements[13] = y;
      this._world.elements[14] = z;
    } else {
      this._world.multiply(this._offset);
    }

    if (this._owner.parent !== null) {
      this._inverse.copy(this._owner.parent.getWorldMatrix()).invert();
      this._world.premultiply(this._inverse);
    }

    decompose(this._world, this._position, this._rotation, this._scale);
    this._owner.position.copy(this._position);
    this._owner.rotation.copy(this._rotation);
    this._owner.scale.copy(this._scale);

    return undefined;
  }

  private _resolve(target: EffectAttachmentTarget3D): Node3D | null {
    if (target instanceof Node3D) {
      return target;
    }

    if (typeof target.getNode !== 'function') {
      throw new TypeError('A spatial attachment must be a Node3D or a live getNode() provider.');
    }

    const node = target.getNode();

    if (node !== null && !(node instanceof Node3D)) {
      throw new TypeError('A spatial attachment provider must return Node3D or null.');
    }

    return node;
  }

  private _validate(target: Node3D | null): void {
    if (target === null || target.destroyed || target === this._owner) {
      throw new Error('An effect attachment must be a live independent spatial node.');
    }

    for (let parent = target.parent; parent !== null; parent = parent.parent) {
      if (parent === this._owner) {
        throw new Error('A spatial effect cannot follow its own descendant.');
      }
    }
  }
}
