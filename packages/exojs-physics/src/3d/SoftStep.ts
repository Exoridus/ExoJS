import type { Body } from './Body';
import type { Joint, JointBreakEvent3D } from './Joint3D';
import type { Vec } from './math';
import type { Pair } from './Pair';

// Keep solver vectors separate from the polymorphic geometry dot product.
// Sharing its call sites boxes scalar intermediates in V8's inner loops.
export const rowDot = (a: Vec, b: Vec): number => a.x * b.x + a.y * b.y + a.z * b.z;

export const dropJoint = (list: Joint[], joint: Joint): void => {
  const index = list.indexOf(joint);

  if (index !== -1) {
    list.splice(index, 1);
  }
};

export const releaseJoints = (list: Joint[] | undefined, destroy: boolean): void => {
  if (!list) {
    return;
  }

  while (list.length > 0) {
    const joint = list[list.length - 1]!;

    if (destroy) {
      joint.destroy();
    } else {
      joint.detach();
    }
  }
};

export const checkLoads = (joints: Joint[], h: number, events: JointBreakEvent3D[]): void => {
  let keep = 0;

  for (let i = 0; i < joints.length; i++) {
    const joint = joints[i]!;
    const event = joint.load?.finish(joint, h);

    if (event) {
      joint.detach();
      events.push(event);
    } else {
      joints[keep++] = joint;
    }
  }

  joints.length = keep;
};

export const projectJoints = (
  joints: Joint[] | undefined,
  h: number,
  guard?: (body: Body, dx: number, dy: number, dz: number) => void,
): void => {
  if (!joints) {
    return;
  }

  for (let i = 0; i < joints.length; i++) {
    joints[i]!.projectPivot(h, guard);
  }
};

export const prepareJoints = (active: Body[], stamp: number, joints: Joint[], h: number): void => {
  joints.length = 0;

  for (let i = 0; i < active.length; i++) {
    const b = active[i]!;
    const list = b.joints;

    if (!list) {
      continue;
    }

    for (let k = 0; k < list.length; k++) {
      const j = list[k]!;

      if (j.stamp !== stamp && j.other(b).active) {
        j.stamp = stamp;
        j.prepare(h);
        joints.push(j);
      }
    }
  }

  for (let i = 0; i < joints.length; i++) {
    joints[i]!.warm();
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
  for (let i = 0; i < contacts.length; i++) {
    const p = contacts[i]!;

    // Restituting impulses act at the impact pose. Replaying a frozen
    // lever arm after tangential travel changes orbital momentum.
    if (!p.impact) {
      p.relax();
    }
  }

  if (joints) {
    for (let i = joints.length - 1; i >= 0; i--) {
      joints[i]!.relax();
    }
  }
};
