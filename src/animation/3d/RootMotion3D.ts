import { Vector3, type Vector3Like } from '#math/Vector3';

import type { Node3D } from '#rendering/3d/Node3D';

/** Extract blended translation from a dedicated motion joint. The caller owns animation and collision. */
export class RootMotion3D {
  private readonly anchor: Vector3;
  private readonly previous: Vector3;
  private readonly delta = new Vector3();

  /** Bind at the in-place origin, before sampling. */
  public constructor(private readonly joint: Node3D) {
    this.anchor = joint.position.clone();
    this.previous = this.anchor.clone();
  }

  /** Establish a new baseline after evaluating a seek or a discontinuous clip change. */
  public reset(): void {
    this.previous.copy(this.joint.position);
    this.joint.position.copy(this.anchor);
  }

  /**
   * Run the native controller once, strip translation and return borrowed world displacement.
   * Supply signed local distance across completed cycles on wrapping ticks only.
   * Pass the result to move OR discard it during a procedural action.
   */
  public sample(evaluate: () => void, cycles?: Vector3Like): Vector3Like {
    const { joint, previous, delta } = this;
    joint.position.copy(previous);

    try {
      evaluate();
      delta.copy(joint.position).subtract(previous);

      if (cycles) {
        delta.add(cycles);
      }

      if (joint.parent) {
        joint.parent.getWorldMatrix().transformDirection(delta, delta);
      }

      if (!Number.isFinite(delta.lengthSquared)) {
        throw new RangeError('Invalid root motion.');
      }

      previous.copy(joint.position);

      return delta;
    } finally {
      joint.position.copy(this.anchor);
    }
  }
}
