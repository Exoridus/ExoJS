import type { Node3D } from '#rendering/3d/Node3D';

// Return whether scale noise can displace the solved elbow.
// Bound cumulative distortion even when several noisy ancestors stretch the same axis.
// Wanderer's exported thighs alone differ by 1.37e-5. Never rewrite the sampled scale.
export const validateIkScale = (middle: Node3D, allowReflection: boolean): boolean => {
  let spread = 1;

  for (let node: Node3D | null = middle; node; node = node.parent) {
    const { x, y, z } = node.scale;
    const a = allowReflection ? Math.abs(x) : x;
    const b = allowReflection ? Math.abs(y) : y;
    const c = allowReflection ? Math.abs(z) : z;

    if (a === b && a === c && a > 0 && Number.isFinite(a)) {
      continue;
    }

    const min = Math.min(a, b, c);
    spread *= Math.max(a, b, c) / min;

    if (!(min > 0 && spread <= 1.00002)) {
      const requirement = allowReflection ? 'nonzero uniform absolute' : 'positive uniform';

      throw new RangeError(
        `Unsupported IK scale at "${node.name ?? 'unnamed'}" (${x}, ${y}, ${z}). Use finite ${requirement} scale along the chain or exclude nonuniform scale animation.`,
      );
    }
  }

  return spread > 1;
};
