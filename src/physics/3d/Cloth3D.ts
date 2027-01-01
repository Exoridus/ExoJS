import type { Seconds } from '#core/units';
import type { Vector3Like } from '#math/Vector3';
import { ClothContact, type ClothObstacle } from '#physics/cloth/ClothContact';
import { ClothGrid, type ClothOptions, range } from '#physics/cloth/ClothGrid';
import { stepCloth } from '#physics/cloth/stepCloth';
import type { Geometry3D } from '#rendering/3d/Geometry3D';

import { syncSheet } from './syncSheet';

/** Positions a cloth simulation in space and sets the acceleration and obstacles that affect its particles. */
export interface ClothOptions3D extends ClothOptions {
  origin?: Readonly<Vector3Like>;
  acceleration?: Readonly<Vector3Like>;
  /** Up to 32 moving sphere proxies. Borrowed centers may be live collider positions. */
  obstacles?: ReadonlyArray<ClothObstacle<Vector3Like>>;
}

/** XY cloth in right-handed world space, rows descending along -Y. Register after the rigid world or call step manually. */
export class Cloth3D {
  private readonly _grid;
  private readonly _contacts;

  private _destroyed = false;

  public constructor(options: ClothOptions3D) {
    const g = (this._grid = new ClothGrid(options, true));
    g.initialize(g.x, options.origin?.x ?? 0);
    g.initialize(g.y, options.origin?.y ?? 0);
    g.initialize(g.z!, options.origin?.z ?? 0);
    this.setAcceleration(options.acceleration ?? { x: 0, y: -9.81, z: 0 });

    if ((options.obstacles?.length ?? 0) > 32) {
      throw new RangeError('At most 32 cloth obstacles are supported.');
    }

    this._contacts = (options.obstacles ?? []).map(o => new ClothContact(o, true, g.weights.length));
  }

  /** Row-major triangle topology. Treat the returned array as read-only. */
  public get indices(): Uint16Array {
    return this._grid.indices;
  }

  /** Current coordinates. Borrowed until the next step. */
  public get x(): Readonly<Float64Array> {
    return this._grid.x.p;
  }

  public get y(): Readonly<Float64Array> {
    return this._grid.y.p;
  }

  public get z(): Readonly<Float64Array> {
    return this._grid.z!.p;
  }

  public setAcceleration(value: Vector3Like): void {
    const x = range(value.x),
      y = range(value.y);
    this._grid.z!.acceleration = range(value.z);
    this._grid.x.acceleration = x;
    this._grid.y.acceleration = y;
  }

  /** Attach to a copied world target. Call again to interpolate toward a new pose over the next tick. */
  public pin(index: number, target: Vector3Like): void {
    const g = this._grid,
      i = g.index(index);
    const x = range(target.x),
      y = range(target.y);
    g.z!.target[i] = range(target.z);
    g.x.target[i] = x;
    g.y.target[i] = y;
    g.weights[i] = 0;
  }

  /** Release with the last reconstructed velocity. */
  public release(index: number): void {
    this._grid.release(index);
  }

  /** Apply a world impulse to a free particle. */
  public applyImpulse(index: number, impulse: Vector3Like): void {
    const g = this._grid,
      i = g.index(index),
      w = g.weights[i]!;
    const x = range(impulse.x),
      y = range(impulse.y);
    g.z!.v[i]! += w * range(impulse.z);
    g.x.v[i]! += w * x;
    g.y.v[i]! += w * y;
  }

  public fixedUpdate(dt: Seconds): void {
    this.step(dt);
  }

  /** Advance one interval in seconds, between 1 microsecond and 250 ms. */
  public step(seconds: number): void {
    if (this._destroyed) {
      throw new Error('Destroyed cloth.');
    }

    stepCloth(this._grid, this._contacts, seconds, null);
  }

  /** Update positions and area-weighted normals using the triangles of the caller-owned geometry. */
  public sync(geometry: Geometry3D, alpha = 1): void {
    syncSheet(this._grid, geometry, alpha);
  }

  public destroy(): void {
    this._destroyed = true;
    this._contacts.length = 0;
  }
}
