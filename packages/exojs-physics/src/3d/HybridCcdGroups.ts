import type { Body } from './Body';
import type { Child } from './Collider3D';
import type { Joint } from './Joint3D';
import type { Pair } from './Pair';

const ID_STRIDE = 0x4000000;
const TRI_ID_LIMIT = 0x20000;
const TRI_INDEX_LIMIT = 0x80000;

export const len3 = (x: number, y: number, z: number): number => {
  const s = x * x + y * y + z * z;

  return s < 1e150 ? Math.sqrt(s) : Math.hypot(x, y, z);
};

export const pairKey = (a: number, b: number): number | string => (a < ID_STRIDE && b < ID_STRIDE ? a * ID_STRIDE + b : `${a}:${b}`);

export const triPairKey = (x: number, y: number, tri: number): number | string => {
  const t = tri + 1;

  return x < TRI_ID_LIMIT && y < TRI_ID_LIMIT && t >= 0 && t < TRI_INDEX_LIMIT
    ? (x * TRI_ID_LIMIT + y) * TRI_INDEX_LIMIT + t
    : `${x}:${y}:${tri}`;
};

export interface PendingImpact {
  valid: boolean;
  tEvent: number;
  a: Body | null;
  b: Body | null;
  x: Body | Child | null;
  y: Body | Child | null;
  triIndex: number;
  sensor: boolean;
  nx: number;
  ny: number;
  nz: number;
  wx: number;
  wy: number;
  wz: number;
}

export const createPendingImpact = (): PendingImpact => ({
  valid: false,
  tEvent: Infinity,
  a: null,
  b: null,
  x: null,
  y: null,
  triIndex: -1,
  sensor: false,
  nx: 0,
  ny: 0,
  nz: 0,
  wx: 0,
  wy: 0,
  wz: 0,
});

export const collectImpactIslandJoints = (pairs: readonly Pair[], joints: Joint[], bodies: Body[], seen: Set<Body>): Joint[] => {
  joints.length = 0;
  bodies.length = 0;
  seen.clear();

  const pushBody = (body: Body): void => {
    if (body.invMass && !seen.has(body)) {
      seen.add(body);
      bodies.push(body);
    }
  };

  for (let i = 0; i < pairs.length; i++) {
    const p = pairs[i]!;
    pushBody(p.a);
    pushBody(p.b);
  }

  for (let i = 0; i < bodies.length; i++) {
    const cur = bodies[i]!;
    const list = cur.joints;

    if (!list) {
      continue;
    }

    for (let k = 0; k < list.length; k++) {
      const j = list[k]!;
      const other = j.other(cur);

      if (!other.active) {
        continue;
      }

      if (!joints.includes(j)) {
        j.refreshImpactPose();
        joints.push(j);
      }

      pushBody(other);
    }
  }

  return joints;
};
