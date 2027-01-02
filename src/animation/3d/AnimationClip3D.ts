import type { AnimationEvent, AnimationSampler, AnimationSource } from '#animation/AnimationClip';
import type { AnimationPose } from '#animation/AnimationPose';
import { requireValue } from '#math/deformationData';
import { Quaternion } from '#math/Quaternion';
import type { Vector3 } from '#math/Vector3';

import { quaternionBlendSign } from './quaternionBlending';

/** The property a channel animates on its target node. Use weights for morph targets. */
export type AnimationClipPath3D = 'translation' | 'rotation' | 'scale' | 'weights';
/** How to sample between keys. Channels default to LINEAR. CUBICSPLINE also requires incoming and outgoing tangents. */
export type AnimationClipInterpolation3D = 'STEP' | 'LINEAR' | 'CUBICSPLINE';

/** Key times and values for one property of one node. Each key must have the number of components required by its path. */
export interface AnimationClipChannel3D {
  readonly nodeIndex: number;
  readonly path: AnimationClipPath3D;
  readonly interpolation?: AnimationClipInterpolation3D;
  /** Seconds relative to the beginning of the clip, strictly increasing and nonnegative. */
  readonly times: ArrayLike<number>;
  /** Key-major data. Cubic keys store all in-tangents, all values, then all out-tangents. */
  readonly values: ArrayLike<number>;
  /** Three for translation/scale, four for rotation, morph target count for weights. */
  readonly itemSize: number;
}

/** Build a clip from channels and optional events. Duration is in seconds and must include the last key and event. Looping is off by default. */
export interface AnimationClipOptions3D<E extends AnimationEvent = AnimationEvent> {
  readonly name?: string;
  readonly duration?: number;
  readonly loop?: boolean;
  readonly channels: readonly AnimationClipChannel3D[];
  readonly events?: readonly E[];
}

interface ChannelData {
  readonly nodeIndex: number;
  readonly path: AnimationClipPath3D;
  readonly interpolation: AnimationClipInterpolation3D;
  readonly times: Float64Array;
  readonly values: Float64Array;
  readonly itemSize: number;
}

interface BoundChannel {
  readonly data: ChannelData;
  readonly indices: Int32Array;
  readonly value: Float64Array;
  readonly start: Quaternion;
  readonly end: Quaternion;
}

const componentNames = ['x', 'y', 'z', 'w'] as const;

const validateChannelDescriptor = (input: AnimationClipChannel3D): void => {
  const { nodeIndex, path, itemSize } = input;
  const interpolation = input.interpolation ?? 'LINEAR';

  if (
    !Number.isSafeInteger(nodeIndex) ||
    nodeIndex < 0 ||
    !['translation', 'rotation', 'scale', 'weights'].includes(path) ||
    !['STEP', 'LINEAR', 'CUBICSPLINE'].includes(interpolation) ||
    !Number.isSafeInteger(itemSize) ||
    itemSize < 1 ||
    (path !== 'weights' && itemSize !== (path === 'rotation' ? 4 : 3))
  ) {
    throw new RangeError('Spatial animation channels require a node index, supported property/interpolation, and matching item size.');
  }
};

const copyChannel = (input: AnimationClipChannel3D): ChannelData => {
  validateChannelDescriptor(input);
  const { nodeIndex, path, itemSize } = input;
  const interpolation = input.interpolation ?? 'LINEAR';

  const times = Float64Array.from(input.times);
  const values = Float64Array.from(input.values);
  const cubic = interpolation === 'CUBICSPLINE';

  if (times.length === 0 || (cubic && times.length < 2) || values.length !== times.length * itemSize * (cubic ? 3 : 1)) {
    throw new RangeError(
      'Spatial animation output count must match its key times and interpolation. Cubic channels need at least two keys.',
    );
  }

  let previous = -1;

  for (const time of times) {
    if (!Number.isFinite(time) || time < 0 || time <= previous) {
      throw new RangeError('Spatial animation times must be finite, nonnegative, and strictly increasing.');
    }

    previous = time;
  }

  for (const value of values) {
    if (!Number.isFinite(value)) {
      throw new RangeError('Spatial animation key values and tangents must be finite.');
    }
  }

  if (path === 'rotation') {
    const rotation = new Quaternion();

    for (let offset = cubic ? itemSize : 0; offset < values.length; offset += itemSize * (cubic ? 3 : 1)) {
      const key = values.subarray(offset, offset + itemSize);

      if (key.every(value => value === 0)) {
        throw new RangeError('Spatial rotation keys must be nonzero quaternions.');
      }

      // Cubic keys keep their authored length because their tangents refer to it.
      if (!cubic) {
        rotation.set(requireValue(key[0]), requireValue(key[1]), requireValue(key[2]), requireValue(key[3])).normalize();
        key.set([rotation.x, rotation.y, rotation.z, rotation.w]);
      }
    }
  }

  return { nodeIndex, path, interpolation, times, values, itemSize };
};

const sampleChannel = (bound: BoundChannel, time: number): void => {
  const { data, value } = bound;
  const { times, values, itemSize, interpolation } = data;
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

  const cubic = interpolation === 'CUBICSPLINE';
  const stride = itemSize * (cubic ? 3 : 1);
  const offset = low * stride + (cubic ? itemSize : 0);

  if (time <= requireValue(times[low]) || low === times.length - 1 || interpolation === 'STEP') {
    for (let component = 0; component < itemSize; component++) {
      value[component] = requireValue(values[offset + component]);
    }
  } else {
    const seconds = requireValue(times[low + 1]) - requireValue(times[low]);
    const factor = (time - requireValue(times[low])) / seconds;
    const next = offset + stride;

    if (cubic) {
      const squared = factor * factor;
      const cubed = squared * factor;
      const firstValue = 2 * cubed - 3 * squared + 1;
      const firstTangent = seconds * (cubed - 2 * squared + factor);
      const nextValue = -2 * cubed + 3 * squared;
      const nextTangent = seconds * (cubed - squared);

      for (let component = 0; component < itemSize; component++) {
        value[component] =
          firstValue * requireValue(values[offset + component]) +
          firstTangent * requireValue(values[offset + itemSize + component]) +
          nextValue * requireValue(values[next + component]) +
          nextTangent * requireValue(values[next - itemSize + component]);
      }
    } else if (data.path === 'rotation') {
      bound.start.set(
        requireValue(values[offset]),
        requireValue(values[offset + 1]),
        requireValue(values[offset + 2]),
        requireValue(values[offset + 3]),
      );
      bound.end.set(
        requireValue(values[next]),
        requireValue(values[next + 1]),
        requireValue(values[next + 2]),
        requireValue(values[next + 3]),
      );
      bound.start.slerp(bound.end, factor);
      value[0] = bound.start.x;
      value[1] = bound.start.y;
      value[2] = bound.start.z;
      value[3] = bound.start.w;
    } else {
      for (let component = 0; component < itemSize; component++) {
        value[component] = (1 - factor) * requireValue(values[offset + component]) + factor * requireValue(values[next + component]);
      }
    }
  }

  // Other interpolations already yield unit quaternions, because their keys are stored normalized.
  if (cubic && data.path === 'rotation') {
    // Cubic quaternion tangents are ordinary four-component derivatives, never normalized or sign-flipped.
    bound.start.set(requireValue(value[0]), requireValue(value[1]), requireValue(value[2]), requireValue(value[3])).normalize();
    value[0] = bound.start.x;
    value[1] = bound.start.y;
    value[2] = bound.start.z;
    value[3] = bound.start.w;
  }
};

/**
 * Shared glTF-compatible TRS/morph keys for the existing AnimationController.
 * No scheduler or independent playback state is created. Quaternion override
 * crossfades are hemisphere-aligned normalized linear blends. Masks should
 * include a whole rotation; additive quaternion composition is unsupported.
 */
export class AnimationClip3D<E extends AnimationEvent = AnimationEvent> implements AnimationSource<E> {
  public readonly name: string;
  public readonly duration: number;
  public readonly loop: boolean;
  public readonly events: readonly E[];
  /** Native channel paths, useful for whole-node/property masks. */
  public readonly paths: readonly string[];
  private readonly _channels: readonly ChannelData[];

  public constructor(options: AnimationClipOptions3D<E>) {
    this.name = options.name ?? '';
    this.loop = options.loop ?? false;
    const seen = new Set<string>();
    let last = 0;
    const paths: string[] = [];
    this._channels = options.channels.map(input => {
      const channel = copyChannel(input);
      const key = `${channel.nodeIndex}/${channel.path}`;

      if (seen.has(key)) {
        throw new RangeError('A spatial animation clip cannot target the same node property twice.');
      }

      seen.add(key);
      last = Math.max(last, requireValue(channel.times[channel.times.length - 1]));

      for (let component = 0; component < channel.itemSize; component++) {
        paths.push(
          `nodes/${channel.nodeIndex}/${channel.path}/${channel.path === 'weights' ? component : requireValue(componentNames[component])}`,
        );
      }

      return channel;
    });

    const events = [...(options.events ?? [])].sort((a, b) => a.time - b.time);

    for (const event of events) {
      if (!Number.isFinite(event.time) || event.time < 0 || typeof event.name !== 'string' || event.name.length === 0) {
        throw new RangeError('Spatial animation events require a name and a finite nonnegative time.');
      }

      last = Math.max(last, event.time);
    }

    this.duration = options.duration ?? last;

    if (!Number.isFinite(this.duration) || this.duration < last) {
      throw new RangeError('Spatial animation duration must be finite and include every key and event.');
    }

    this.events = Object.freeze(events.map(event => Object.freeze({ ...event })));
    this.paths = Object.freeze(paths);
  }

  /** Read an absolute local translation with native interpolation, without advancing playback or dispatching events. */
  public bindTranslation(nodeIndex: number): (time: number, out: Vector3) => void {
    const data = this._channels.find(channel => channel.nodeIndex === nodeIndex && channel.path === 'translation');

    if (!data) {
      throw new RangeError('Missing translation track.');
    }

    const value = new Float64Array(3);
    const bound = { data, value, indices: new Int32Array(0), start: new Quaternion(), end: new Quaternion() };

    return (time, out) => {
      if (!(time >= 0 && time <= this.duration)) {
        throw new RangeError('Time outside clip.');
      }

      sampleChannel(bound, time);
      out.set(requireValue(value[0]), requireValue(value[1]), requireValue(value[2]));
    };
  }

  public bind(pose: AnimationPose): AnimationSampler {
    const channels: BoundChannel[] = this._channels.map(data => {
      const indices = new Int32Array(data.itemSize);

      for (let component = 0; component < indices.length; component++) {
        const name = data.path === 'weights' ? component : requireValue(componentNames[component]);
        const index = pose.channel(`nodes/${data.nodeIndex}/${data.path}/${name}`);

        if (pose.kind(index) !== 'number') {
          throw new TypeError('Spatial animation channels must be numeric.');
        }

        indices[component] = index;
      }

      return { data, indices, value: new Float64Array(data.itemSize), start: new Quaternion(), end: new Quaternion() };
    });

    return {
      sample(time, weight) {
        if (!(weight > 0)) {
          return;
        }

        for (const bound of channels) {
          sampleChannel(bound, time);
          let sign = 1;

          if (bound.data.path === 'rotation') {
            const { value, indices } = bound;
            sign = quaternionBlendSign(
              pose,
              indices,
              requireValue(value[0]),
              requireValue(value[1]),
              requireValue(value[2]),
              requireValue(value[3]),
            );
          }

          for (let component = 0; component < bound.indices.length; component++) {
            pose.add(requireValue(bound.indices[component]), requireValue(bound.value[component]) * sign, weight);
          }
        }
      },
    };
  }
}
