import type { AnimationPose } from '@codexo/exojs';

const component = (values: ArrayLike<number>, index: number): number => {
  const value = values[index];

  if (value === undefined) {
    throw new RangeError('Quaternion channels exceed their bound pose capacity.');
  }

  return value;
};

/** Align a contribution to this layer's accumulated orientation, or its below value for the first source. */
export const quaternionBlendSign = (
  pose: AnimationPose,
  indices: ArrayLike<number>,
  x: number,
  y: number,
  z: number,
  w: number,
): number => {
  const ix = component(indices, 0);
  const iy = component(indices, 1);
  const iz = component(indices, 2);
  const iw = component(indices, 3);
  const dot =
    x * (pose.getLayerContribution(ix) ?? (pose.get(ix) as number)) +
    y * (pose.getLayerContribution(iy) ?? (pose.get(iy) as number)) +
    z * (pose.getLayerContribution(iz) ?? (pose.get(iz) as number)) +
    w * (pose.getLayerContribution(iw) ?? (pose.get(iw) as number));

  if (dot !== 0) {
    return dot < 0 ? -1 : 1;
  }

  // An exact half-turn has two equally short paths. Canonicalize antipodal keys
  // deterministically, without changing their interpolation or cubic tangents.
  let largest = x;

  if (Math.abs(y) > Math.abs(largest)) {
    largest = y;
  }

  if (Math.abs(z) > Math.abs(largest)) {
    largest = z;
  }

  if (Math.abs(w) > Math.abs(largest)) {
    largest = w;
  }

  return largest < 0 ? -1 : 1;
};

interface QuaternionGroups {
  readonly size: number;
  readonly indices: readonly Int32Array[];
}

/** Spatial-only coupled channel preparation; the native controller still owns every layer and weight. */
export class QuaternionLayerBlending {
  private readonly _groups = new WeakMap<AnimationPose, QuaternionGroups>();

  public constructor(private readonly _rotationPath: RegExp) {}

  public apply(pose: AnimationPose, current: Float64Array, values: Float64Array, weights: Float64Array, additive: boolean): void {
    if (additive) {
      return;
    }

    let groups = this._groups.get(pose);

    if (groups?.size !== pose.size) {
      const byPath = new Map<string, Int32Array>();

      for (let index = 0; index < pose.size; index++) {
        const path = pose.path(index);

        if (!this._rotationPath.test(path)) {
          continue;
        }

        const prefix = path.slice(0, -1);
        let indices = byPath.get(prefix);

        if (indices === undefined) {
          indices = new Int32Array(4).fill(-1);
          byPath.set(prefix, indices);
        }

        indices['xyzw'.indexOf(path.charAt(path.length - 1))] = index;
      }

      groups = { size: pose.size, indices: [...byPath.values()].filter(indices => indices.every(index => index !== -1)) };
      this._groups.set(pose, groups);
    }

    for (const indices of groups.indices) {
      const x = component(indices, 0);
      const y = component(indices, 1);
      const z = component(indices, 2);
      const w = component(indices, 3);
      const total = component(weights, x);

      // Partial scalar rotation tracks retain their existing contract. Native
      // quaternion sources bind and contribute all four channels together.
      if (total <= 0 || component(weights, y) !== total || component(weights, z) !== total || component(weights, w) !== total) {
        continue;
      }

      const cx = component(current, x);
      const cy = component(current, y);
      const cz = component(current, z);
      const cw = component(current, w);
      const vx = component(values, x);
      const vy = component(values, y);
      const vz = component(values, z);
      const vw = component(values, w);
      const belowLength = Math.hypot(cx, cy, cz, cw);
      const valueLength = Math.hypot(vx, vy, vz, vw);

      if (!(belowLength > 0) || !Number.isFinite(belowLength) || !(valueLength > 0) || !Number.isFinite(valueLength)) {
        throw new RangeError('Quaternion layer blends require finite nonzero orientations.');
      }

      const sign = cx * vx + cy * vy + cz * vz + cw * vw < 0 ? -1 : 1;
      current[x] = cx / belowLength;
      current[y] = cy / belowLength;
      current[z] = cz / belowLength;
      current[w] = cw / belowLength;
      // Preserve source coverage for the ordinary numeric layer fold. Only the
      // direction and length of this coupled group change, never its weights.
      values[x] = (vx / valueLength) * total * sign;
      values[y] = (vy / valueLength) * total * sign;
      values[z] = (vz / valueLength) * total * sign;
      values[w] = (vw / valueLength) * total * sign;
    }
  }
}
