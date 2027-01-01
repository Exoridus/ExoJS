import type { Vector3Like } from '#math/Vector3';

import type { NavigationLink3D } from './bake';
import { cross, distance, epsilon, lift, mix } from './geometry';
import type { NavigationMesh3D, NavigationPortal3D } from './NavigationMesh3D';

/** Pairs a route position with the optional link used to reach it from the previous waypoint. */
export interface NavigationWaypoint3D {
  readonly position: Vector3Like;
  /** When set, the application owns motion from the previous point to this one. */
  readonly link: NavigationLink3D | null;
}

const equal = (a: Vector3Like, b: Vector3Like): boolean => Math.hypot(a.x - b.x, a.z - b.z) <= epsilon;
interface Corner {
  p: Vector3Like;
  index: number;
}

// String pulling in XZ. Remember which gate produced each corner so stacked
// spans and repeated crossings of the same projected location stay ordered.
const funnel = (start: Vector3Like, end: Vector3Like, gates: NavigationPortal3D[]): Corner[] => {
  const corners: Corner[] = [];
  let apex = start,
    left = start,
    right = start,
    li = -1,
    ri = -1;

  for (let i = 0; i <= gates.length; i++) {
    const l = gates[i]?.left ?? end,
      r = gates[i]?.right ?? end;

    if (cross(apex, right, r) >= -epsilon) {
      if (equal(apex, right) || cross(apex, left, r) < -epsilon) {
        right = r;
        ri = i;
      } else {
        corners.push({ p: left, index: li });
        apex = right = left;
        i = ri = li;
        continue;
      }
    }

    if (cross(apex, left, l) <= epsilon) {
      if (equal(apex, left) || cross(apex, right, l) > epsilon) {
        left = l;
        li = i;
      } else {
        corners.push({ p: right, index: ri });
        apex = left = right;
        i = li = ri;
      }
    }
  }

  corners.push({ p: end, index: gates.length });

  return corners;
};

const crossing = (a: Vector3Like, b: Vector3Like, { left, right }: NavigationPortal3D): Vector3Like => {
  const u = cross(a, b, left),
    v = cross(a, b, right);

  if (Math.abs(u - v) > epsilon) {
    return mix(left, right, Math.max(0, Math.min(1, u / (u - v))));
  }

  const x = right.x - left.x,
    z = right.z - left.z;

  return mix(left, right, Math.max(0, Math.min(1, ((a.x - left.x) * x + (a.z - left.z) * z) / (x * x + z * z))));
};

export const smooth = (
  mesh: NavigationMesh3D,
  ids: number[],
  selected: Int32Array,
  start: Vector3Like,
  end: Vector3Like,
): NavigationWaypoint3D[] => {
  const result: NavigationWaypoint3D[] = [{ position: start, link: null }];
  const gates: NavigationPortal3D[] = [];

  const append = (position: Vector3Like): void => {
    if (distance(result[result.length - 1]!.position, position) > epsilon) {
      result.push({ position, link: null });
    }
  };

  const walk = (target: Vector3Like, first: number): void => {
    let a = result[result.length - 1]!.position,
      index = 0;

    for (const { p, index: last } of funnel(a, target, gates)) {
      // Preserve the actual height profile across ramps and stair nosings.
      for (; index <= last && index < gates.length; index++) {
        const gate = gates[index]!,
          before = mesh.polygons[ids[first + index]!]!,
          after = mesh.polygons[gate.to]!;
        const hit = crossing(a, p, gate);
        const exit = lift(after, hit);

        if (Math.abs(before.dx - after.dx) > epsilon || Math.abs(before.dz - after.dz) > epsilon || distance(hit, exit) > epsilon) {
          append(hit);
          append(exit);
        }
      }

      append(lift(mesh.polygons[ids[first + index]!]!, p));
      a = p;
    }

    gates.length = 0;
  };

  for (let i = 0; i + 1 < ids.length; i++) {
    const arc = mesh.portals[ids[i]!]![selected[ids[i + 1]!]!]!;

    if (arc.link) {
      walk(arc.link.from, i - gates.length);
      result.push({ position: arc.link.to, link: arc.link });
    } else {
      gates.push(arc);
    }
  }

  walk(end, ids.length - 1 - gates.length);

  return result;
};
