import type { Seconds } from '#core/units';
import type { PointLike } from '#math/PointLike';
import { ClothContact, type ClothObstacle } from '#physics/cloth/ClothContact';
import { ClothGrid, type ClothOptions, range } from '#physics/cloth/ClothGrid';
import { SheetArea } from '#physics/cloth/SheetArea';
import { stepCloth } from '#physics/cloth/stepCloth';
import type { Mesh } from '#rendering/mesh/Mesh';

/** Places a cloth simulation in the plane and supplies its acceleration and collision obstacles. */
export interface ClothOptions2D extends ClothOptions {
  origin?: Readonly<PointLike>;
  acceleration?: Readonly<PointLike>;
  /** Up to 32 moving circle proxies. Borrowed centers may be live collider positions. */
  obstacles?: ReadonlyArray<ClothObstacle<PointLike>>;
  /** Signed double-area compliance. Set null to disable orientation recovery. */ area?: number | null;
}

/** Planar soft sheet in screen space, rows descending along +Y. Register after the rigid world or call step manually. */
export class Cloth2D {
  private readonly _grid;
  private readonly _contacts;
  private readonly _area;
  private _destroyed = false;

  public constructor(options: ClothOptions2D) {
    const g = (this._grid = new ClothGrid(options, false));
    g.initialize(g.x, options.origin?.x ?? 0);
    g.initialize(g.y, options.origin?.y ?? 0);
    this._area = options.area === null ? null : new SheetArea(g, options.area ?? 0.00001);
    this.setAcceleration(options.acceleration ?? { x: 0, y: 980 });

    if ((options.obstacles?.length ?? 0) > 32) {
      throw new RangeError('At most 32 cloth obstacles are supported.');
    }

    this._contacts = (options.obstacles ?? []).map(o => new ClothContact(o, false, g.weights.length));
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

  public setAcceleration(value: PointLike): void {
    const x = range(value.x),
      y = range(value.y);

    this._grid.x.acceleration = x;
    this._grid.y.acceleration = y;
  }

  /** Attach to a copied world target. Call again to interpolate toward a new pose over the next tick. */
  public pin(index: number, target: PointLike): void {
    const g = this._grid,
      i = g.index(index);
    const x = range(target.x),
      y = range(target.y);

    g.x.target[i] = x;
    g.y.target[i] = y;
    g.weights[i] = 0;
  }

  /** Release with the last reconstructed velocity. */
  public release(index: number): void {
    this._grid.release(index);
  }

  /** Apply a world impulse to a free particle. */
  public applyImpulse(index: number, impulse: PointLike): void {
    const g = this._grid,
      i = g.index(index),
      w = g.weights[i]!;
    const x = range(impulse.x),
      y = range(impulse.y);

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

    stepCloth(this._grid, this._contacts, seconds, this._area);
  }

  /** Update a caller-owned XY mesh with the sheet indices and refresh culling bounds. */
  public sync(mesh: Mesh, alpha = 1): void {
    range(alpha, 0, 1);
    const { x, y } = this._grid;
    const vertices = mesh.vertices;

    if (vertices.length !== x.p.length * 2) {
      throw new RangeError('Expected a matching cloth mesh.');
    }

    for (let i = 0; i < x.p.length; i++) {
      vertices[2 * i] = x.sample(i, alpha);
      vertices[2 * i + 1] = y.sample(i, alpha);
    }

    mesh.recomputeLocalBounds();
  }

  public destroy(): void {
    this._destroyed = true;
    this._contacts.length = 0;
  }
}
