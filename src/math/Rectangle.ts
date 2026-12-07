import type { SceneNode } from '#core/SceneNode';

import type { AbstractVector } from './AbstractVector';
import type { Circle } from './Circle';
import { getCollisionCircleRectangle, getCollisionEllipseRectangle, getCollisionRectangleRectangle, getCollisionSat } from './Collision';
import {
  intersectionLineRect,
  intersectionPointRect,
  intersectionRectCircle,
  intersectionRectEllipse,
  intersectionRectPoly,
  intersectionRectRect,
  intersectionSat,
} from './Collision';
import type { Collidable, CollisionResponse } from './collisionTypes';
import { CollisionType } from './collisionTypes';
import type { Ellipse } from './Ellipse';
import { Interval } from './Interval';
import type { Line } from './Line';
import type { Matrix } from './Matrix';
import { ObservableSize } from './ObservableSize';
import { ObservableVector } from './ObservableVector';
import type { Polygon } from './Polygon';
import type { RectangleLike } from './RectangleLike';
import type { ShapeLike } from './ShapeLike';
import { ShapeRevision } from './ShapeRevision';
import type { Size } from './Size';
import { inRange } from './utils';
import { Vector } from './Vector';

let temp: Rectangle | null = null;
const tempPoint = new ObservableVector(null);

/**
 * Read-only view of a {@link Rectangle}: every accessor and non-mutating query
 * a rectangle offers, with none of its writers.
 *
 * Returned by APIs that hand out a LIVE internal rectangle for zero allocation
 * cost - {@link SceneNode.getLocalBounds} being the canonical one. Those
 * rectangles are read on hot per-frame paths, so cloning them defensively would
 * add a per-frame allocation; the view costs nothing at runtime and removes the
 * write at the type level instead. Owners keep a real {@link Rectangle} and
 * expose a dedicated writer that also runs whatever invalidation the write
 * implies.
 *
 * Same idea as a `readonly T[]`: the object underneath is still the mutable
 * one, the view just does not offer a way to change it.
 */
export interface ReadonlyRectangle extends Omit<Collidable, 'getNormals'> {
  /** Cached edge normals; the array is shared with the rectangle, so the view exposes it read-only. */
  getNormals(): readonly Vector[];
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  equals(rectangle?: Partial<RectangleLike>): boolean;
  clone(): Rectangle;
  getBounds(out?: Rectangle): Rectangle;
  containsRect(rect: Rectangle): boolean;
  /**
   * Unlike {@link Rectangle.transform}, `result` is REQUIRED here: the
   * defaulted overload writes the transformed box back into the receiver, which
   * a read-only view must not offer.
   */
  transform(matrix: Matrix, result: Rectangle): Rectangle;
}

/**
 * Mutable axis-aligned rectangle defined by a top-left origin `(x, y)` and
 * dimensions `(width, height)`. Implements {@link Collidable} with full SAT
 * collision response for rectangles and polygons, and specialised algorithms
 * for circle and ellipse intersections.
 *
 * `Rectangle.temp` is a shared scratch instance. Edge normals are lazily
 * computed and cached; they are invalidated when position or size mutates.
 *
 * Position and size are reactive components, so EVERY mutation - the accessors
 * here, `set`/`copy`, and a write one level down such as `rect.size.width = 5`
 * - funnels through a single internal notification. Pass `onChange` to be told
 * about all of them: an owner that hands out its live rectangle uses it to run
 * whatever invalidation a direct write implies - a camera's viewport rectangle
 * bumps the camera's update counter this way. {@link clone} deliberately does
 * not carry the callback over - a copy is a value, not a second owner.
 *
 * See {@link ReadonlyRectangle} for the read-only view engine APIs hand out
 * when they return a live internal rectangle.
 */
export class Rectangle extends ShapeRevision implements ShapeLike, ReadonlyRectangle {
  public readonly collisionType: CollisionType = CollisionType.Rectangle;

  private readonly _position: ObservableVector;
  private readonly _size: ObservableSize;
  private _normals: Vector[] | null = null;
  private _normalsDirty = false;
  private _onChange: (() => void) | null;

  /**
   * @param x        - Left edge.
   * @param y        - Top edge. Defaults to `x`.
   * @param width    - Horizontal extent.
   * @param height   - Vertical extent. Defaults to `width`.
   * @param onChange - Owner notification invoked after any mutation. Defaults to `null`.
   */
  public constructor(x = 0, y = x, width = 0, height = width, onChange: (() => void) | null = null) {
    super();
    this._position = new ObservableVector(this, 0, x, y);
    this._size = new ObservableSize(this._onObservableChange.bind(this), width, height);
    this._onChange = onChange;
  }

  /**
   * The one point every mutation of this rectangle reaches: `_position` and
   * `_size` both report here. Marks the cached edge normals stale so the next
   * {@link getNormals} recomputes them, then forwards to the owner callback.
   *
   * The reactive components only report on an ACTUAL change, so writing a
   * component its current value notifies nobody. @internal
   */
  public _onObservableChange(): void {
    this._normalsDirty = true;

    try {
      this._onChange?.();
    } finally {
      this._notifyGeometry();
    }
  }

  public get position(): AbstractVector {
    return this._position;
  }

  public set position(position: AbstractVector) {
    this._position.copy(position);
  }

  public get x(): number {
    return this._position.x;
  }

  public set x(x: number) {
    this._position.x = x;
  }

  public get y(): number {
    return this._position.y;
  }

  public set y(y: number) {
    this._position.y = y;
  }

  public get size(): Size {
    return this._size;
  }

  public set size(size: Size) {
    this._size.copy(size);
  }

  public get width(): number {
    return this._size.width;
  }

  public set width(width: number) {
    this._size.width = width;
  }

  public get height(): number {
    return this._size.height;
  }

  public set height(height: number) {
    this._size.height = height;
  }

  public get left(): number {
    return this.x;
  }

  public get top(): number {
    return this.y;
  }

  public get right(): number {
    return this.x + this.width;
  }

  public get bottom(): number {
    return this.y + this.height;
  }

  public setPosition(x: number, y: number): this {
    this._position.set(x, y);

    return this;
  }

  public setSize(width: number, height: number): this {
    this._size.set(width, height);

    return this;
  }

  public set(x: number, y: number, width: number, height: number): this {
    this.setPosition(x, y);
    this.setSize(width, height);

    return this;
  }

  public copy(rectangle: Rectangle): this {
    this.position = rectangle.position;
    this.size = rectangle.size;

    return this;
  }

  public clone(): this {
    return new Rectangle(this.x, this.y, this.width, this.height) as this;
  }

  public equals({ x, y, width, height }: Partial<Rectangle> = {}): boolean {
    return (
      (x === undefined || this.x === x) &&
      (y === undefined || this.y === y) &&
      (width === undefined || this.width === width) &&
      (height === undefined || this.height === height)
    );
  }

  public getBounds(out?: Rectangle): Rectangle {
    return out === undefined ? this.clone() : out.copy(this);
  }

  public getNormals(): Vector[] {
    if (this._normalsDirty || this._normals === null) {
      this._updateNormals((this._normals ||= [new Vector(), new Vector(), new Vector(), new Vector()]));

      this._normalsDirty = false;
    }

    return this._normals;
  }

  public project(axis: Vector, result: Interval = new Interval()): Interval {
    const projection1 = axis.dot(this.left, this.top);
    const projection2 = axis.dot(this.right, this.top);
    const projection3 = axis.dot(this.right, this.bottom);
    const projection4 = axis.dot(this.left, this.bottom);

    return result.set(
      Math.min(projection1, projection2, projection3, projection4),
      Math.max(projection1, projection2, projection3, projection4),
    );
  }

  /**
   * Apply a 3×3 affine `matrix` to all four corners of this rectangle, then
   * return the axis-aligned bounding box of the transformed corners written
   * into `result`. Defaults to mutating `this` in place. Returns `result`.
   */
  public transform(matrix: Matrix, result: Rectangle = this): Rectangle {
    const left = this.left;
    const top = this.top;
    const right = this.right;
    const bottom = this.bottom;
    const x1 = left * matrix.a + top * matrix.b + matrix.x;
    const y1 = left * matrix.c + top * matrix.d + matrix.y;
    const x2 = left * matrix.a + bottom * matrix.b + matrix.x;
    const y2 = left * matrix.c + bottom * matrix.d + matrix.y;
    const x3 = right * matrix.a + top * matrix.b + matrix.x;
    const y3 = right * matrix.c + top * matrix.d + matrix.y;
    const x4 = right * matrix.a + bottom * matrix.b + matrix.x;
    const y4 = right * matrix.c + bottom * matrix.d + matrix.y;
    const minX = Math.min(x1, x2, x3, x4);
    const minY = Math.min(y1, y2, y3, y4);
    const maxX = Math.max(x1, x2, x3, x4);
    const maxY = Math.max(y1, y2, y3, y4);

    return result.set(minX, minY, maxX - minX, maxY - minY);
  }

  public contains(x: number, y: number): boolean {
    return intersectionPointRect(tempPoint.set(x, y), this);
  }

  /** Return `true` when `rect` is entirely within this rectangle (all four edges inside). */
  public containsRect(rect: Rectangle): boolean {
    return (
      inRange(rect.left, this.left, this.right) &&
      inRange(rect.right, this.left, this.right) &&
      inRange(rect.top, this.top, this.bottom) &&
      inRange(rect.bottom, this.top, this.bottom)
    );
  }

  public intersectsWith(target: Collidable): boolean {
    switch (target.collisionType) {
      case CollisionType.SceneNode:
        return (target as SceneNode)._isWorldAligned()
          ? intersectionRectRect(this, (target as SceneNode)._getWorldBounds())
          : intersectionSat(this, target);
      case CollisionType.Rectangle:
        return intersectionRectRect(this, target as Rectangle);
      case CollisionType.Polygon:
        return intersectionRectPoly(this, target as Polygon);
      case CollisionType.Circle:
        return intersectionRectCircle(this, target as Circle);
      case CollisionType.Ellipse:
        return intersectionRectEllipse(this, target as Ellipse);
      case CollisionType.Line:
        return intersectionLineRect(target as Line, this);
      case CollisionType.Point:
        return intersectionPointRect(target as Vector, this);
      default:
        return false;
    }
  }

  public collidesWith(target: Collidable): CollisionResponse | null {
    switch (target.collisionType) {
      case CollisionType.SceneNode:
        return (target as SceneNode)._isWorldAligned()
          ? getCollisionRectangleRectangle(this, (target as SceneNode)._getWorldBounds())
          : getCollisionSat(this, target);
      case CollisionType.Rectangle:
        return getCollisionRectangleRectangle(this, target as Rectangle);
      case CollisionType.Polygon:
        return getCollisionSat(this, target);
      case CollisionType.Circle:
        return getCollisionCircleRectangle(target as Circle, this, true);
      case CollisionType.Ellipse:
        return getCollisionEllipseRectangle(target as Ellipse, this, true);
      default:
        return null;
    }
  }

  /** The rectangle as `"x, y, width, height"`, for example `"10, 20, 200, 100"`, without rounding. */
  public override toString(): string {
    return `${this.x}, ${this.y}, ${this.width}, ${this.height}`;
  }

  public destroy(): void {
    this._position.destroy();
    this._size.destroy();
    // Drop the owner notification along with the reactive components, so a
    // rectangle retained past its owner's teardown cannot invalidate it again.
    this._onChange = null;

    if (this._normals) {
      this._normals = null;
    }

    this._releaseGeometryListeners();
  }

  private _updateNormals(normals: Vector[]): void {
    // Callers always pass the 4-element normal array, so slots 0..3 exist.
    normals[0]!
      .set(this.right - this.left, 0)
      .rperp()
      .normalize();
    normals[1]!
      .set(0, this.bottom - this.top)
      .rperp()
      .normalize();
    normals[2]!
      .set(this.left - this.right, 0)
      .rperp()
      .normalize();
    normals[3]!
      .set(0, this.top - this.bottom)
      .rperp()
      .normalize();
  }

  public static get temp(): Rectangle {
    if (temp === null) {
      temp = new Rectangle();
    }

    return temp;
  }
}
