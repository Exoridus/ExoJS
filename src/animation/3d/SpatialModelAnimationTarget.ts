import type { AnimationChannel, AnimationPose, AnimationTarget } from '#animation/AnimationPose';
import { Quaternion } from '#math/Quaternion';

import { requireValue } from '#math/deformationData';
import type { MorphWeights3D } from '#rendering/3d/deformation/MorphWeights3D';
import type { Node3D } from '#rendering/3d/Node3D';

import { QuaternionLayerBlending } from './quaternionBlending';

interface NodePose {
  readonly node: Node3D;
  readonly values: Float64Array;
  readonly rotation: Quaternion;
  readonly morph: MorphWeights3D | null;
  readonly morphValues: Float64Array;
  readonly morphBound: Uint8Array;
  bound: number;
  active: boolean;
}

const components = ['x', 'y', 'z', 'w'] as const;

/**
 * One model instance's native controller target. Paths are nodes/index/property/component,
 * where property is translation, rotation, scale, or weights. Only resolved channels are owned;
 * unanimated node properties retain their other writers' values.
 */
export class SpatialModelAnimationTarget implements AnimationTarget {
  public readonly nodes: readonly Node3D[];
  public readonly animationClock: 'frame' | 'fixed';
  private readonly _poses: readonly NodePose[];
  private readonly _active: NodePose[] = [];
  private readonly _channels = new Map<string, AnimationChannel>();
  private readonly _quaternionLayers = new QuaternionLayerBlending(/^nodes\/(0|[1-9]\d*)\/rotation\/[xyzw]$/);
  private _destroyed = false;

  public constructor(
    nodes: readonly Node3D[],
    morphWeights: ReadonlyMap<number, MorphWeights3D> = new Map(),
    clock: 'frame' | 'fixed' = 'frame',
  ) {
    if (!['frame', 'fixed'].includes(clock)) {
      throw new RangeError('A spatial animation target requires a native frame or fixed clock.');
    }

    for (const [index, weights] of morphWeights) {
      if (!Number.isInteger(index) || index < 0 || nodes[index] === undefined || weights.destroyed) {
        throw new RangeError('Morph animation bindings require an existing node and live weights.');
      }
    }

    this.nodes = Object.freeze([...nodes]);
    this.animationClock = clock;
    this._poses = nodes.map((node, index) => {
      if (node.destroyed) {
        throw new Error('SpatialModelAnimationTarget requires live nodes.');
      }

      const morph = morphWeights.get(index) ?? null;
      const values = new Float64Array(10 + (morph?.count ?? 0));
      const rotation = new Quaternion().copy(node.rotation).normalize();
      values.set([
        node.position.x,
        node.position.y,
        node.position.z,
        rotation.x,
        rotation.y,
        rotation.z,
        rotation.w,
        node.scale.x,
        node.scale.y,
        node.scale.z,
      ]);

      if (morph !== null) {
        values.set(morph.values, 10);
      }

      return {
        node,
        values,
        rotation,
        morph,
        morphValues: values.subarray(10),
        morphBound: new Uint8Array(morph?.count ?? 0),
        bound: 0,
        active: false,
      };
    });
  }

  public get destroyed(): boolean {
    return this._destroyed;
  }

  public resolveAnimationChannel(path: string): AnimationChannel | undefined {
    if (this._destroyed) {
      throw new Error('Cannot bind a destroyed model animation target.');
    }

    const known = this._channels.get(path);

    if (known !== undefined) {
      return known;
    }

    const match = /^nodes\/(0|[1-9]\d*)\/(translation|rotation|scale|weights)\/([xyzw]|0|[1-9]\d*)$/.exec(path);

    if (match === null) {
      return undefined;
    }

    const pose = this._poses[Number(match[1])];

    if (pose === undefined) {
      return undefined;
    }

    const property = match[2];
    const component = requireValue(match[3]);
    let offset: number;

    if (property === 'weights') {
      const index = Number(component);

      if (!Number.isInteger(index) || index < 0 || index >= pose.morphBound.length) {
        return undefined;
      }

      offset = 10 + index;
      pose.morphBound[index] = 1;
    } else {
      const index = components.indexOf(component as (typeof components)[number]);

      if (index === -1 || (property !== 'rotation' && index > 2)) {
        return undefined;
      }

      offset = index;

      if (property === 'rotation') {
        offset += 3;
      } else if (property === 'scale') {
        offset += 7;
      }

      pose.bound |= 1 << offset;
    }

    const channel: AnimationChannel = {
      kind: 'number',
      rest: requireValue(pose.values[offset]),
      buffer: pose.values,
      offset,
      write(value) {
        pose.values[offset] = value;
      },
    };
    this._channels.set(path, channel);

    if (!pose.active) {
      pose.active = true;
      this._active.push(pose);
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

  /** Normalize quaternion blends and publish morph weights once, before the existing controller dispatches events. */
  public animationApplied(): void {
    if (this._destroyed) {
      throw new Error('Cannot apply animation to a destroyed model target.');
    }

    for (const pose of this._active) {
      this._validatePose(pose);
    }

    for (const pose of this._active) {
      this._applyPose(pose);
    }
  }

  /** Releases the target's bindings without destroying nodes, weights, or the separately owned controller. */
  public destroy(): void {
    this._destroyed = true;
    this._channels.clear();
    this._active.length = 0;
  }

  private _validatePose(pose: NodePose): void {
    if (pose.node.destroyed || pose.morph?.destroyed === true) {
      throw new Error('Cannot apply animation after a target node or its morph weights were destroyed.');
    }

    for (let index = 0; index < pose.values.length; index++) {
      if (!Number.isFinite(pose.values[index])) {
        throw new RangeError('Model animation values must be finite.');
      }
    }

    if ((pose.bound & 0b1111000) !== 0) {
      const values = pose.values;
      const current = pose.node.rotation;
      pose.rotation
        .set(
          pose.bound & 8 ? requireValue(values[3]) : current.x,
          pose.bound & 16 ? requireValue(values[4]) : current.y,
          pose.bound & 32 ? requireValue(values[5]) : current.z,
          pose.bound & 64 ? requireValue(values[6]) : current.w,
        )
        .normalize();
    }

    for (let index = 0; index < pose.morphBound.length; index++) {
      if (pose.morphBound[index] === 1 && !Number.isFinite(Math.fround(requireValue(pose.morphValues[index])))) {
        throw new RangeError('Animated morph weights must fit finite GPU floats.');
      }
    }
  }

  private _applyPose(pose: NodePose): void {
    const { node, values, bound } = pose;

    if ((bound & 0b111) !== 0) {
      node.position.set(
        bound & 1 ? requireValue(values[0]) : node.position.x,
        bound & 2 ? requireValue(values[1]) : node.position.y,
        bound & 4 ? requireValue(values[2]) : node.position.z,
      );
    }

    if ((bound & 0b1111000) !== 0) {
      node.rotation.copy(pose.rotation);
    }

    if ((bound & 0b1110000000) !== 0) {
      node.scale.set(
        bound & 128 ? requireValue(values[7]) : node.scale.x,
        bound & 256 ? requireValue(values[8]) : node.scale.y,
        bound & 512 ? requireValue(values[9]) : node.scale.z,
      );
    }

    if (pose.morph !== null) {
      for (let index = 0; index < pose.morphBound.length; index++) {
        if (pose.morphBound[index] === 0) {
          pose.morphValues[index] = requireValue(pose.morph.values[index]);
        }
      }

      pose.morph.setValues(pose.morphValues);
    }
  }
}
