import type { AnimationEvent, AnimationSampler, AnimationSource } from '#animation/AnimationClip';
import type { AnimationPose } from '#animation/AnimationPose';
import { Quaternion, type QuaternionLike } from '#math/Quaternion';

import { quaternionBlendSign } from './quaternionBlending';

const requireValue = <T>(value: T | undefined): T => {
  if (value === undefined) {
    throw new RangeError('Quaternion key access exceeded the validated source capacity.');
  }

  return value;
};

/** Pairs a sample time with the quaternion orientation to reach at that time. */
export type QuaternionKey = readonly [time: number, value: QuaternionLike];

/** Defines a rotation animation with quaternion keys, path, duration and optional loop and event settings. */
export interface QuaternionAnimationOptions<E extends AnimationEvent = AnimationEvent> {
  readonly keys: readonly QuaternionKey[];
  readonly path?: string;
  readonly duration?: number;
  readonly loop?: boolean;
  readonly events?: readonly E[];
}

/**
 * Immutable SLERP keys for the existing AnimationController. Uses its numeric
 * pose channels and events, with no second runtime. Override-layer crossfades
 * use normalized linear quaternion blending through NodeAnimationTarget3D.
 * Masks must include all four rotation channels. Additive layers do not perform
 * quaternion composition and are intentionally unsupported.
 */
export class QuaternionAnimationSource<E extends AnimationEvent = AnimationEvent> implements AnimationSource<E> {
  public readonly duration: number;
  public readonly loop: boolean;
  public readonly events: readonly E[];
  public readonly path: string;
  private readonly _times: Float64Array;
  private readonly _rotations: readonly Quaternion[];

  public constructor(options: QuaternionAnimationOptions<E>) {
    if (options.keys.length === 0 || options.keys.length > 65_536) {
      throw new RangeError('Quaternion animation needs between one and 65536 keys.');
    }

    this.path = options.path ?? 'rotation';

    if (
      this.path.length > 1024 ||
      this.path.split('.').some(key => !/^[A-Za-z_$][\w$]*$/.test(key) || ['__proto__', 'prototype', 'constructor'].includes(key))
    ) {
      throw new TypeError('Quaternion animation path must be a plain property path.');
    }

    this._times = new Float64Array(options.keys.length);
    const rotations: Quaternion[] = [];
    let previousTime = -1;

    for (const [index, [time, value]] of options.keys.entries()) {
      if (!Number.isFinite(time) || time < 0 || time <= previousTime) {
        throw new RangeError('Quaternion key times must be finite, nonnegative and strictly increasing.');
      }

      const rotation = new Quaternion().copy(value).normalize();
      const previous = rotations[index - 1];
      let flip: boolean;

      if (previous !== undefined) {
        flip = previous.x * rotation.x + previous.y * rotation.y + previous.z * rotation.z + previous.w * rotation.w < 0;
      } else {
        // Canonicalize antipodal 180-degree keys as well as ordinary w<0 keys.
        const values = [rotation.x, rotation.y, rotation.z, rotation.w];
        let largest = 0;

        for (let component = 1; component < 4; component++) {
          if (Math.abs(requireValue(values[component])) > Math.abs(requireValue(values[largest]))) {
            largest = component;
          }
        }

        flip = requireValue(values[largest]) < 0;
      }

      if (flip) {
        rotation.set(-rotation.x, -rotation.y, -rotation.z, -rotation.w);
      }

      rotations.push(rotation);
      this._times[index] = time;
      previousTime = time;
    }

    this._rotations = rotations;
    this.duration = options.duration ?? previousTime;
    this.loop = options.loop ?? false;

    if (!Number.isFinite(this.duration) || this.duration < previousTime) {
      throw new RangeError('Quaternion duration must include every key and be finite.');
    }

    this.events = Object.freeze(
      [...(options.events ?? [])]
        .sort((a, b) => a.time - b.time)
        .map(event => {
          if (
            !Number.isFinite(event.time) ||
            event.time < 0 ||
            event.time > this.duration ||
            typeof event.name !== 'string' ||
            event.name.length === 0
          ) {
            throw new RangeError('Quaternion animation events require a name and a time within the clip.');
          }

          return Object.freeze({ ...event });
        }),
    );
  }

  public bind(pose: AnimationPose): AnimationSampler {
    const x = pose.channel(`${this.path}.x`);
    const y = pose.channel(`${this.path}.y`);
    const z = pose.channel(`${this.path}.z`);
    const w = pose.channel(`${this.path}.w`);

    for (const index of [x, y, z, w]) {
      if (pose.kind(index) !== 'number') {
        throw new TypeError('Quaternion channels must be numeric.');
      }
    }

    const rotation = new Quaternion();
    const indices = new Int32Array([x, y, z, w]);
    const times = this._times;
    const rotations = this._rotations;

    return {
      sample(time, weight) {
        if (!(weight > 0)) {
          return;
        }

        let low = 0;
        let high = times.length - 1;

        while (low < high) {
          const middle = Math.ceil((low + high) / 2);

          if (requireValue(times[middle]) <= time) {
            low = middle;
          } else {
            high = middle - 1;
          }
        }

        rotation.copy(requireValue(rotations[low]));

        if (low + 1 < times.length && time > requireValue(times[low])) {
          rotation.slerp(
            requireValue(rotations[low + 1]),
            Math.min(1, (time - requireValue(times[low])) / (requireValue(times[low + 1]) - requireValue(times[low]))),
          );
        }

        const sign = quaternionBlendSign(pose, indices, rotation.x, rotation.y, rotation.z, rotation.w);
        pose.add(x, rotation.x * sign, weight);
        pose.add(y, rotation.y * sign, weight);
        pose.add(z, rotation.z * sign, weight);
        pose.add(w, rotation.w * sign, weight);
      },
    };
  }
}
