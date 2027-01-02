import type { Vector3Like } from '#math/Vector3';

import { type NavigationData3D, type NavigationLink3D, type NavigationProfile3D, validateProfile } from './bake';
import {
  bounds,
  BoundsIndex,
  closest,
  distance,
  epsilon,
  expand,
  face,
  lift,
  type NavigationBounds3D,
  type NavigationPolygon3D,
  point,
  portal,
} from './geometry';

/** Associates a position with a polygon and the navigation revision that resolved it. */
export interface NavigationLocation3D {
  readonly polygon: number;
  readonly position: Vector3Like;
  readonly revision: number;
}

/** Connects a polygon to its neighbor through a left and right edge, with a crossing cost and optional traversal link. */
export interface NavigationPortal3D {
  readonly to: number;
  readonly left: Vector3Like;
  readonly right: Vector3Like;
  readonly cost: number;
  readonly link: NavigationLink3D | null;
}

/** Immutable walking topology plus an independently owned blocker overlay. */
export class NavigationMesh3D {
  public readonly profile: NavigationProfile3D;
  public readonly polygons: readonly NavigationPolygon3D[];
  public readonly portals: ReadonlyArray<readonly NavigationPortal3D[]>;
  public readonly maxDegree: number;
  /** Custom costs can be cheaper than Euclidean distance. */
  public readonly hasCustomCosts: boolean;
  private readonly index: BoundsIndex;
  private readonly blockers = new Map<string, Set<number>>();
  private readonly blocked: Uint32Array;
  private version = 0;

  public constructor(data: NavigationData3D) {
    if (data.version !== 1) {
      throw new RangeError('Unsupported navigation asset version');
    }

    validateProfile(data.profile);
    this.profile = { ...data.profile };
    const faces = data.polygons.map(v => face(v));
    this.polygons = faces;
    this.index = new BoundsIndex(faces.map(f => bounds(f.vertices)));
    this.blocked = new Uint32Array(faces.length);
    const arcs = faces.map((): NavigationPortal3D[] => []);

    for (const [i, j] of data.connections) {
      const a = faces[i],
        b = faces[j];

      if (!a || !b || i === j) {
        throw new RangeError('Invalid polygon connection');
      }

      const pair = portal(a, b, this.profile.stepHeight);

      if (!pair) {
        throw new RangeError('Missing shared navigation edge');
      }

      const [left, right] = pair;
      const cost = distance(a.center, b.center);
      arcs[i]!.push({ to: j, left, right, cost, link: null });
      arcs[j]!.push({ to: i, left: lift(b, right), right: lift(b, left), cost, link: null });
    }

    this.hasCustomCosts = data.links.some(link => link.cost !== undefined);
    const ids = new Set<string>();

    for (const source of data.links) {
      const start = this.project(source.from, epsilon),
        end = this.project(source.to, epsilon);

      if (!start || !end || !source.id || !source.kind || ids.has(source.id) || start.polygon === end.polygon) {
        throw new RangeError('Invalid or duplicate off-mesh link');
      }

      ids.add(source.id);
      const link = {
        ...source,
        ...(source.requires && { requires: [...source.requires] }),
        from: start.position,
        to: end.position,
        data: { ...source.data },
      };
      const to = end.polygon;
      const cost =
        link.cost ??
        distance(faces[start.polygon]!.center, link.from) + distance(link.from, link.to) + distance(link.to, faces[to]!.center);

      if (!Number.isFinite(cost) || cost <= 0) {
        throw new RangeError('Invalid link cost');
      }

      arcs[start.polygon]!.push({ to, left: link.from, right: link.from, cost, link });
    }

    // Resolve equal effective costs deterministically by base cost, then author order.
    let degree = 0;

    for (const row of arcs) {
      row.sort((a, b) => a.cost - b.cost);
      degree = Math.max(degree, row.length);
    }

    this.portals = arcs;
    this.maxDegree = degree;
  }

  public get revision(): number {
    return this.version;
  }

  public isBlocked(id: number): boolean {
    return this.blocked[id] !== 0;
  }

  /** Nearest point in Euclidean 3D within the given radius. */
  public project(position: Vector3Like, maxDistance = Infinity): NavigationLocation3D | null {
    const p = point(position);

    if (!(maxDistance >= 0)) {
      throw new RangeError('Invalid projection distance');
    }

    let best: NavigationLocation3D | null = null;
    let limit = maxDistance;
    this.index.visit(expand({ min: p, max: p }, limit, limit), id => {
      if (this.isBlocked(id)) {
        return;
      }

      const candidate = closest(this.polygons[id]!, p);
      const d = distance(candidate, p);

      if (d < limit || (d === limit && (!best || id < best.polygon))) {
        best = { polygon: id, position: candidate, revision: this.version };
        limit = d;
      }
    });

    return best;
  }

  /** Replace one conservative world AABB, or remove it with null. */
  public setBlocker(key: string, box: NavigationBounds3D | null): void {
    const previous = this.blockers.get(key);
    const next = new Set<number>();

    if (box) {
      const min = point(box.min),
        max = point(box.max);

      if (min.x > max.x || min.y > max.y || min.z > max.z) {
        throw new RangeError('Inverted blocker bounds');
      }

      this.index.visit(expand({ min, max }, this.profile.radius, this.profile.height, 0), id => next.add(id));
    }

    let changed = false;

    for (const id of previous ?? []) {
      if (!next.has(id)) {
        const remaining = this.blocked[id]! - 1;
        this.blocked[id] = remaining;

        if (remaining === 0) {
          changed = true;
        }
      }
    }

    for (const id of next) {
      if (previous?.has(id) !== true) {
        const count = this.blocked[id]!;
        this.blocked[id] = count + 1;

        if (count === 0) {
          changed = true;
        }
      }
    }

    if (next.size > 0) {
      this.blockers.set(key, next);
    } else {
      this.blockers.delete(key);
    }

    if (changed) {
      this.version++;
    }
  }
}
