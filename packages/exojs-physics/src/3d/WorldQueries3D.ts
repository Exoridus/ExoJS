import type { Vector3Like } from '@codexo/exojs/spatial';

import type { Body } from './Body';
import { bits, type Collider3D, signedGroup } from './Collider3D';
import { Collision } from './Collision';
import { type Aabb3D, Hull, overlaps } from './geometry';
import { identity, validate, Vec, zero } from './math';
import type { PhysicsBody3D } from './PhysicsBody3D';
import { type RayHit3D, RayQuery } from './RayQuery';
import { ShapeCast, type ShapeHit3D } from './ShapeCast';
import type { Tree } from './Tree';
import type { QueryFilter3D, ShapeQuery3D } from './WorldOptions3D';

const queryMask = (f?: QueryFilter3D): number => {
  if (f?.layer !== undefined) {
    bits(f.layer);
  }

  if (f?.group !== undefined) {
    signedGroup(f.group);
  }

  return bits(f?.mask ?? -1);
};

export class WorldQueries3D {
  private readonly _hits: number[] = [];
  private readonly _probe = new Hull();
  private readonly _ray = new RayQuery();
  private _collision?: Collision;
  private _sweep?: ShapeCast;

  public constructor(
    private readonly _live: Body[],
    private readonly _dynamic: Tree,
    private readonly _fixed: Tree,
  ) {}

  /** Overwrites the caller's array with exact AABB overlaps, in tree traversal order. */
  public overlapAabb(bounds: Aabb3D, filter?: QueryFilter3D, out: PhysicsBody3D[] = []): PhysicsBody3D[] {
    const a = validate(bounds.min),
      b = validate(bounds.max);

    if (a.x > b.x || a.y > b.y || a.z > b.z) {
      throw new RangeError('Inverted bounds.');
    }

    return this._overlap(bounds, filter, out, false);
  }

  public overlapShape(query: ShapeQuery3D, filter?: QueryFilter3D, out: PhysicsBody3D[] = []): PhysicsBody3D[] {
    this._probe.read(query.shape, query.position ?? zero, query.rotation ?? identity);

    return this._overlap(this._probe.bounds, filter, out, true);
  }

  /** Sweep a solid along a displacement at fixed orientation. Pass a previous result to reuse storage. */
  public castShape(query: ShapeQuery3D, translation: Vector3Like, filter?: QueryFilter3D, out?: ShapeHit3D): ShapeHit3D | null {
    this._probe.read(query.shape, query.position ?? zero, query.rotation ?? identity);

    return this._sweepSolid(this._probe, validate(translation), filter, out);
  }

  public castShapeAll(query: ShapeQuery3D, translation: Vector3Like, filter?: QueryFilter3D): ShapeHit3D[] {
    this._probe.read(query.shape, query.position ?? zero, query.rotation ?? identity);
    const hits: ShapeHit3D[] = [];
    this._sweepSolid(this._probe, validate(translation), filter, undefined, hits);

    return hits.sort((a, b) => a.fraction - b.fraction || b.depth - a.depth || a.body.id - b.body.id || a.collider.id - b.collider.id);
  }

  private _sweepSolid(probe: Hull, d: Vector3Like, f?: QueryFilter3D, out?: ShapeHit3D, hits?: ShapeHit3D[]): ShapeHit3D | null {
    const cast = (this._sweep ??= new ShapeCast());
    cast.begin(probe, d, out, false, f?.ignoreDepartingOverlap);
    const size = this._fixed.query(cast.bounds, this._hits, this._dynamic.query(cast.bounds, this._hits));
    const mask = queryMask(f);

    for (let i = 0; i < size; i++) {
      const b = this._live[this._hits[i]!]!;

      if (f?.excludeBody === b) {
        continue;
      }

      const children = b.compound?.children;

      for (let j = -1; j < (children?.length ?? 0); j++) {
        const c = j < 0 ? b : children![j]!;

        if (matchesQuery(c, mask, f)) {
          cast.test(probe, b, c, f?.ignoreSeparating === true);

          if (hits) {
            const hit = cast.take();

            if (hit) {
              hits.push(hit);
            }
          }
        }
      }
    }

    return cast.take();
  }

  /** Caller-owned hit. A solid containing the origin hits at zero with normal opposite the ray. */
  public raycast(origin: Vector3Like, direction: Vector3Like, maxDistance: number, filter?: QueryFilter3D): RayHit3D | null {
    return this._cast(origin, direction, maxDistance, filter, null);
  }

  public raycastAll(origin: Vector3Like, direction: Vector3Like, maxDistance: number, filter?: QueryFilter3D): RayHit3D[] {
    const hits: RayHit3D[] = [];
    this._cast(origin, direction, maxDistance, filter, hits);

    return hits.sort((a, b) => a.distance - b.distance || a.body.id - b.body.id || a.collider.id - b.collider.id);
  }

  private _cast(p: Vector3Like, d: Vector3Like, max: number, f: QueryFilter3D | undefined, out: RayHit3D[] | null): RayHit3D | null {
    const ray = this._ray,
      mask = queryMask(f);
    ray.set(p, d, max);
    const size = this._fixed.query(ray.bounds, this._hits, this._dynamic.query(ray.bounds, this._hits, 0, ray), ray);
    let result: RayHit3D | null = null;

    for (let i = 0; i < size; i++) {
      const b = this._live[this._hits[i]!]!;

      if (f?.excludeBody === b) {
        continue;
      }

      const children = b.compound?.children;

      for (let j = -1; j < (children?.length ?? 0); j++) {
        const c = j < 0 ? b : children![j]!;

        if (!matchesQuery(c, mask, f)) {
          continue;
        }

        const distance = ray.intersect(c);

        if (distance > max) {
          continue;
        }

        if (!out && result && distance === max && (result.body.id < b.id || (result.body === b && result.collider.id <= c.id))) {
          continue;
        }

        result = {
          body: b,
          collider: c.collider,
          distance,
          point: new Vec().copy(p).add(ray.direction, distance),
          normal: new Vec().copy(ray.normal),
        };

        if (out) {
          out.push(result);
        } else {
          max = distance;
        }
      }
    }

    return result;
  }

  private _overlap(bounds: Aabb3D, f: QueryFilter3D | undefined, out: PhysicsBody3D[], exact: boolean): PhysicsBody3D[] {
    const mask = queryMask(f);
    out.length = 0;
    const size = this._fixed.query(bounds, this._hits, this._dynamic.query(bounds, this._hits));

    for (let i = 0; i < size; i++) {
      const b = this._live[this._hits[i]!]!;

      if (f?.excludeBody === b) {
        continue;
      }

      const children = b.compound?.children;

      for (let j = -1; j < (children?.length ?? 0); j++) {
        const c = j < 0 ? b : children![j]!;

        if (
          matchesQuery(c, mask, f) &&
          (exact ? (this._collision ??= new Collision()).test(c, this._probe) : overlaps(bounds, c === b ? b.primaryBounds : c.bounds))
        ) {
          out.push(b);
          break;
        }
      }
    }

    return out;
  }
}

export const matchesQuery = (c: Pick<Collider3D, 'sensor' | 'layer' | 'mask' | 'group'>, mask: number, f?: QueryFilter3D): boolean => {
  if (c.sensor && f?.includeSensors === false) {
    return false;
  }

  if (c.group && c.group === f?.group) {
    return c.group > 0;
  }

  return !!(mask & c.layer) && (f?.layer === undefined || !!(f.layer & c.mask));
};
