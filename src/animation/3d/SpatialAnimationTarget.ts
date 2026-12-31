import type { AnimationChannel, AnimationPose, AnimationTarget } from '#animation/AnimationPose';
import { Quaternion } from '#math/Quaternion';

import type { Node3D } from '#rendering/3d/Node3D';

import { QuaternionLayerBlending } from './quaternionBlending';

type SpatialPoseValues = Float64Array & Record<0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9, number>;

const paths = [
  'position.x',
  'position.y',
  'position.z',
  'rotation.x',
  'rotation.y',
  'rotation.z',
  'rotation.w',
  'scale.x',
  'scale.y',
  'scale.z',
] as const;

/**
 * Native AnimationPose target for a spatial transform. The ordinary animation
 * controller/system owns scheduling, state transitions and layering. Quaternion
 * groups are normalized during layer folding and when publishing the final pose,
 * before controller events.
 * Register a controller with AnimationSystem using this explicit target. The
 * caller owns that controller and removes/destroys it with the borrowed node.
 */
export class SpatialAnimationTarget implements AnimationTarget {
  public readonly animationClock: 'frame' | 'fixed';
  private readonly _values = new Float64Array(10) as SpatialPoseValues;
  private readonly _channels = new Map<string, AnimationChannel>();
  private readonly _rotation = new Quaternion();
  private readonly _quaternionLayers = new QuaternionLayerBlending(/^rotation\.[xyzw]$/);
  /** Bit per pose value a source has bound; unbound components keep their other writers' values. */
  private _bound = 0;

  public constructor(
    public readonly node: Node3D,
    clock: 'frame' | 'fixed' = 'frame',
  ) {
    if (node.destroyed || !['frame', 'fixed'].includes(clock)) {
      throw new Error('SpatialAnimationTarget requires a live node and a native animation clock.');
    }

    this.animationClock = clock;
    const p = node.position;
    const q = this._rotation.copy(node.rotation).normalize();
    const s = node.scale;
    this._values.set([p.x, p.y, p.z, q.x, q.y, q.z, q.w, s.x, s.y, s.z]);

    for (const [index, path] of paths.entries()) {
      const rest = this._values[index];

      if (rest === undefined) {
        throw new RangeError('Spatial animation channel exceeds its pose capacity.');
      }

      this._channels.set(path, {
        kind: 'number',
        rest,
        buffer: this._values,
        offset: index,
        write: value => {
          this._values[index] = value;
        },
      });
    }
  }

  public resolveAnimationChannel(path: string): AnimationChannel | undefined {
    const channel = this._channels.get(path);

    if (channel !== undefined) {
      this._bound |= 1 << paths.indexOf(path as (typeof paths)[number]);
    }

    return channel;
  }

  public animationLayerBlending(
    pose: AnimationPose,
    current: Float64Array,
    values: Float64Array,
    weights: Float64Array,
    additive: boolean,
  ): void {
    this._quaternionLayers.apply(pose, current, values, weights, additive);
  }

  public animationApplied(): void {
    if (this.node.destroyed) {
      throw new Error('Cannot apply animation to a destroyed spatial node.');
    }

    const v = this._values;

    for (let index = 0; index < v.length; index++) {
      if (!Number.isFinite(v[index])) {
        throw new RangeError('Spatial animation values must be finite.');
      }
    }

    const bound = this._bound;
    const { position, scale } = this.node;

    if ((bound & 0b111) !== 0) {
      position.set(bound & 1 ? v[0] : position.x, bound & 2 ? v[1] : position.y, bound & 4 ? v[2] : position.z);
    }

    if ((bound & 0b1111000) !== 0) {
      this.node.rotation.copy(this._rotation.set(v[3], v[4], v[5], v[6]).normalize());
    }

    if ((bound & 0b1110000000) !== 0) {
      scale.set(bound & 128 ? v[7] : scale.x, bound & 256 ? v[8] : scale.y, bound & 512 ? v[9] : scale.z);
    }
  }
}
