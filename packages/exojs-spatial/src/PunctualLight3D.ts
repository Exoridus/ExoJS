import { Vector3, type Vector3Like } from '@codexo/exojs/math';

import type { Node3D } from '#Node3D';
import { swap } from '#rendering/lightAssignment/SpatialLightAssignment';

const origin = { x: 0, y: 0, z: 0 };
const forward = { x: 0, y: 0, z: -1 };
const lightKinds = { point: 1, spot: 2, directional: 3 };

/**
 * Unshadowed, node-bound light in linear RGB. Position and emission direction follow the
 * world transform, including animation. Scale never changes range, intensity or cone angles.
 * Add to SpatialEnvironment.punctualLights to illuminate built-in materials.
 */
export class PunctualLight3D {
  public color: [number, number, number] = [1, 1, 1];
  /** Candela for point and spot lights, lux for directional lights. */
  public intensity = 1;
  /** Positive cutoff distance for point and spot lights. Omit for unlimited inverse-square falloff. */
  public range: number | undefined;
  /** Spot cone half angles in radians. */
  public innerConeAngle = 0;
  public outerConeAngle = Math.PI / 4;

  private readonly _position = new Vector3();
  private readonly _direction = new Vector3();

  public constructor(
    public readonly type: 'point' | 'spot' | 'directional',
    public readonly node: Node3D,
  ) {}

  /** World location, ignored by directional lights. */
  public get position(): Vector3Like {
    return this.node.getWorldMatrix().transformPoint(origin, this._position);
  }

  /** World-space emission along local -Z, ignored by point lights. */
  public get direction(): Vector3Like {
    return this.node.getWorldMatrix().transformDirection(forward, this._direction).normalize();
  }

  /** Conservative assignment bound, independent of the cone. @internal */
  public get radius(): number {
    return this.range ?? Infinity;
  }

  /** @internal Additional inputs tracked by SpatialLightAssignment alongside the base point-light record. */
  public _capture(inputs: Float64Array, offset: number): boolean {
    const direction = this.direction;
    let changed = swap(inputs, offset, lightKinds[this.type]);
    changed = swap(inputs, offset + 1, direction.x) || changed;
    changed = swap(inputs, offset + 2, direction.y) || changed;
    changed = swap(inputs, offset + 3, direction.z) || changed;
    changed = swap(inputs, offset + 4, this.innerConeAngle) || changed;

    return swap(inputs, offset + 5, this.outerConeAngle) || changed;
  }

  /** @internal Two extra RGBA texels addressed by the base record. */
  public _pack(floats: Float32Array, offset: number): void {
    const direction = this.direction;
    floats[offset] = direction.x;
    floats[offset + 1] = direction.y;
    floats[offset + 2] = direction.z;
    floats[offset + 3] = this.range ?? 0;
    floats[offset + 4] = lightKinds[this.type];

    if (this.type === 'spot') {
      // Squared chord length is 2 * (1 - cos(angle)), but stays precise near the axis.
      // If the thresholds coincide in f32, keep the inner edge lit and turn off by the
      // next representable normal distance. Use the smallest normal f32 for subnormal widths.
      const inner = Math.fround(4 * Math.sin(this.innerConeAngle / 2) ** 2);
      const outer = Math.fround(4 * Math.sin(this.outerConeAngle / 2) ** 2);
      floats[offset + 5] = 1 / Math.max(outer - inner, inner * 2 ** -24, 2 ** -126);
      floats[offset + 6] = inner;
    }
  }

  /** @internal */
  public validate(): void {
    const { type, range, intensity, innerConeAngle, outerConeAngle } = this;

    if (
      !Object.hasOwn(lightKinds, type) ||
      !(intensity >= 0) ||
      !Number.isFinite(Math.fround(intensity)) ||
      (range !== undefined && (type === 'directional' || !(Math.fround(range) > 0) || !Number.isFinite(Math.fround(range)))) ||
      (type === 'spot' && !(innerConeAngle >= 0 && innerConeAngle < outerConeAngle && outerConeAngle <= Math.PI / 2))
    ) {
      throw new RangeError('Invalid spatial punctual light.');
    }

    const { x, y, z } = this.position;

    if (!Number.isFinite(Math.fround(x)) || !Number.isFinite(Math.fround(y)) || !Number.isFinite(Math.fround(z))) {
      throw new RangeError('Invalid punctual light position.');
    }

    if (type !== 'point') {
      const direction = this.direction;

      if (direction.x === 0 && direction.y === 0 && direction.z === 0) {
        throw new RangeError('A punctual light needs a nonzero emission direction.');
      }
    }
  }
}
