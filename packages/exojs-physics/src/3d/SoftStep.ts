import type { Body } from './Body';
import type { Joint } from './Joint3D';
import type { Vec } from './math';
import type { Pair } from './Pair';

// Keep solver vectors separate from the polymorphic geometry dot product.
// Sharing its call sites boxes scalar intermediates in V8's inner loops.
export const rowDot = (a: Vec, b: Vec): number => a.x * b.x + a.y * b.y + a.z * b.z;

export const prepareJoints = (active: Body[], stamp: number, joints: Joint[], h: number): void => {
  joints.length = 0;

  for (const b of active) {
    if (!b.joints) {
      continue;
    }

    for (const j of b.joints) {
      if (j.stamp !== stamp && j.other(b).active) {
        j.stamp = stamp;
        j.prepare(h);
        joints.push(j);
      }
    }
  }

  for (const joint of joints) {
    joint.warm();
  }
};

export const solve = (iterations: number, joints: Joint[] | undefined, contacts: Pair[]): void => {
  for (let i = 0; i < iterations; i++) {
    if (joints) {
      for (let j = 0; j < joints.length; j++) {
        joints[j]!.solve();
      }
    }

    for (let j = 0; j < contacts.length; j++) {
      contacts[j]!.solve(true);
    }
  }

  // Complete a symmetric backward bilateral split sweep so reversed joint order
  // and last-iteration contact splits do not leave uncoupled anchors.
  if (joints) {
    for (let j = joints.length - 1; j >= 0; j--) {
      const joint = joints[j]!;

      if (joint.a.split || joint.b.split) {
        joint.coupleSplit();
      }
    }
  }
};

export const relax = (joints: Joint[] | undefined, contacts: Pair[]): void => {
  for (const p of contacts) {
    // Restituting impulses act at the impact pose. Replaying a frozen
    // lever arm after tangential travel changes orbital momentum.
    if (!p.impact) {
      p.solve(false);
    }
  }

  if (joints) {
    for (let i = joints.length - 1; i >= 0; i--) {
      joints[i]!.relax();
    }
  }
};
