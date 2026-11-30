import { apply, applyInverse, rotationOf } from './math';
import type { Skeleton } from './Skeleton';
import type { BoneData } from './SkeletonData';

const scratch = new Float64Array(2);

/**
 * One bone of a {@link Skeleton} instance: its local pose (relative to its
 * parent, the values animations and procedural code write) and its
 * skeleton-space result after the last pose update. Outside pose evaluation,
 * local setters author persistent values; inside `Skeleton.onPose`, they
 * adjust only the current evaluation. Local getters report the evaluated
 * values (the base values at the start of an `onPose` handler).
 *
 * "Skeleton space" is the coordinate system of the {@link Skeleton} node
 * itself; {@link toGlobal} and {@link setGlobalPosition} convert from and to
 * scene coordinates.
 */
export class Bone {
  /** @internal */
  public constructor(
    private readonly _skeleton: Skeleton,
    public readonly data: BoneData,
    public readonly parent: Bone | null,
  ) {}

  public get name(): string {
    return this.data.name;
  }

  public get index(): number {
    return this.data.index;
  }

  public get x(): number {
    return this._skeleton._local[this.data.index * 5]!;
  }

  public set x(value: number) {
    this._skeleton._writeBoneLocal(this.data.index * 5, value);
  }

  public get y(): number {
    return this._skeleton._local[this.data.index * 5 + 1]!;
  }

  public set y(value: number) {
    this._skeleton._writeBoneLocal(this.data.index * 5 + 1, value);
  }

  /** Degrees, counter-clockwise on screen like {@link SceneNode.rotation}. */
  public get rotation(): number {
    return this._skeleton._local[this.data.index * 5 + 2]!;
  }

  public set rotation(value: number) {
    this._skeleton._writeBoneLocal(this.data.index * 5 + 2, value);
  }

  public get scaleX(): number {
    return this._skeleton._local[this.data.index * 5 + 3]!;
  }

  public set scaleX(value: number) {
    this._skeleton._writeBoneLocal(this.data.index * 5 + 3, value);
  }

  public get scaleY(): number {
    return this._skeleton._local[this.data.index * 5 + 4]!;
  }

  public set scaleY(value: number) {
    this._skeleton._writeBoneLocal(this.data.index * 5 + 4, value);
  }

  public get skeletonX(): number {
    return this._skeleton._world[this.data.index * 6 + 4]!;
  }

  public get skeletonY(): number {
    return this._skeleton._world[this.data.index * 6 + 5]!;
  }

  /** Skeleton-space direction of the bone's +x axis, in degrees. */
  public get skeletonRotation(): number {
    return rotationOf(this._skeleton._world, this.data.index * 6);
  }

  public get skeletonScaleX(): number {
    const o = this.data.index * 6;

    return Math.hypot(this._skeleton._world[o]!, this._skeleton._world[o + 2]!);
  }

  public get skeletonScaleY(): number {
    const o = this.data.index * 6;

    return Math.hypot(this._skeleton._world[o + 1]!, this._skeleton._world[o + 3]!);
  }

  /** Restore the local pose to the rig's setup values. */
  public setToSetupPose(): this {
    const { x, y, rotation, scaleX, scaleY } = this.data;
    this.x = x;
    this.y = y;
    this.rotation = rotation;
    this.scaleX = scaleX;
    this.scaleY = scaleY;

    return this;
  }

  /** Move the bone so its origin lands on a skeleton-space point, keeping rotation and scale. */
  public setSkeletonPosition(x: number, y: number): this {
    const parent = this.data.parent;

    if (parent < 0) {
      scratch[0] = x;
      scratch[1] = y;
    } else {
      applyInverse(this._skeleton._world, parent * 6, x, y, scratch);
    }

    this.x = scratch[0]!;
    this.y = scratch[1]!;

    return this;
  }

  /** {@link setSkeletonPosition} for a point in scene coordinates. */
  public setGlobalPosition(x: number, y: number): this {
    const point = this._skeleton.globalToSkeleton(x, y, { x: 0, y: 0 });

    return this.setSkeletonPosition(point.x, point.y);
  }

  /** Map a point in this bone's space to scene coordinates. */
  public toGlobal<T extends { x: number; y: number }>(x: number, y: number, out: T): T {
    apply(this._skeleton._world, this.data.index * 6, x, y, scratch);

    return this._skeleton.skeletonToGlobal(scratch[0]!, scratch[1]!, out);
  }

  /** Map a point in this bone's space to skeleton space, written to `out`. */
  public toSkeleton<T extends { x: number; y: number }>(x: number, y: number, out: T): T {
    apply(this._skeleton._world, this.data.index * 6, x, y, scratch);
    out.x = scratch[0]!;
    out.y = scratch[1]!;

    return out;
  }
}
