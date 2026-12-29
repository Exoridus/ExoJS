import type { Vector3 } from '@codexo/exojs/math';

import type { Camera3D } from '#Camera3D';
import type { SpatialLight, SpatialLightAssignment, SpatialLightAssignmentMode } from '#rendering/lightAssignment/SpatialLightAssignment';
import { spatialLightAssignmentCapacity } from '#rendering/lightAssignment/SpatialLightAssignment';

import { DirectionalLight3D } from './DirectionalLight3D';
import type { PointLight3D } from './PointLight3D';
import type { PunctualLight3D } from './PunctualLight3D';

const finiteFloat = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(Math.fround(value));
const nonnegativeFloat = (value: unknown): boolean => finiteFloat(value) && value >= 0;

const validateColor = (color: readonly number[]): void => {
  if (
    !Array.isArray(color) ||
    color.length !== 3 ||
    !nonnegativeFloat(color[0]) ||
    !nonnegativeFloat(color[1]) ||
    !nonnegativeFloat(color[2])
  ) {
    throw new RangeError('Invalid linear RGB color.');
  }
};

/** How built-in materials evaluate point and visible punctual lights in each view. */
export type SpatialLightingMode = 'auto' | 'fixed' | 'clustered';

/** Linear-light environment with a shadowed sun and a shared budget for point and punctual lights. */
export class SpatialEnvironment {
  public readonly sun = new DirectionalLight3D();
  public ambientIntensity = 0.5;
  public skyAmbient: [number, number, number] = [0.58, 0.72, 0.95];
  public groundAmbient: [number, number, number] = [0.24, 0.22, 0.2];
  public fogColor: [number, number, number] = [0.14, 0.19, 0.28];
  public fogStart = 18;
  public fogEnd = 56;
  public fogDensity = 0;
  public readonly pointLights: PointLight3D[] = [];
  /** Additional unshadowed lights for built-in materials. They share the point-light budget. */
  public readonly punctualLights: PunctualLight3D[] = [];

  /** Share identical cluster lists when profitable. Defaults to true. */
  public shareLists = true;

  private _mode: SpatialLightingMode = 'auto';
  private _limit = 256;
  private readonly _combined: SpatialLight[] = [];

  /**
   * Defaults to auto. Small or dense views use one list. Larger, sparse views can use clusters.
   * Fixed evaluates every light. Clustered forces the grid, retaining up to 256 lights per cell.
   * A custom shader's scene block always contains at most the first eight point lights.
   */
  public get lightingMode(): SpatialLightingMode {
    return this._mode;
  }

  public set lightingMode(mode: SpatialLightingMode) {
    if (!['auto', 'fixed', 'clustered'].includes(mode)) {
      throw new RangeError('Invalid spatial lighting mode.');
    }

    this._mode = mode;
  }

  /**
   * Combined admission limit for point and punctual lights, including effect lights. Defaults to 256.
   * @throws RangeError for a non-integer, a value outside 8 to 4096 or a limit below the current count.
   */
  public get maxPointLights(): number {
    return this._limit;
  }

  public set maxPointLights(limit: number) {
    if (!Number.isInteger(limit) || limit < 8 || limit > spatialLightAssignmentCapacity) {
      throw new RangeError(`maxPointLights must be an integer from 8 to ${spatialLightAssignmentCapacity}.`);
    }

    this.#checkCapacity(limit);
    this._limit = limit;
  }

  #checkCapacity(limit: number): void {
    const count = this.pointLights.length + this.punctualLights.length;

    if (count > limit) {
      throw new RangeError(`${count} point and punctual lights, more than ${limit}.`);
    }
  }

  /** @internal Built-in materials share a combined list. Custom scene blocks keep the original point lights. */
  public _assignLights(camera: Camera3D, assignment: SpatialLightAssignment): void {
    const { pointLights, punctualLights, shareLists } = this;
    let mode: SpatialLightAssignmentMode = 'list';

    if (this._mode === 'clustered') {
      mode = shareLists ? 'clusters' : 'linear';
    } else if (this._mode === 'auto') {
      mode = shareLists ? 'auto' : 'unshared';
    }

    if (punctualLights.length === 0) {
      assignment.assign(camera, pointLights, mode);

      return;
    }

    const combined = this._combined;

    try {
      for (const light of pointLights) {
        combined.push(light);
      }

      for (const light of punctualLights) {
        if (!light.node.destroyed && light.node.worldVisible) {
          combined.push(light);
        }
      }

      assignment.assign(camera, combined, mode);
    } finally {
      // The assignment can outlive a view, environment or imported scene.
      combined.length = 0;
    }
  }

  public get sunDirection(): Vector3 {
    return this.sun.direction;
  }

  public get sunColor(): [number, number, number] {
    return this.sun.color;
  }

  public set sunColor(value: [number, number, number]) {
    this.sun.color = value;
  }

  public get sunIntensity(): number {
    return this.sun.intensity;
  }

  public set sunIntensity(value: number) {
    this.sun.intensity = value;
  }

  public get shadowEnabled(): boolean {
    return this.sun.shadows;
  }

  public set shadowEnabled(value: boolean) {
    this.sun.shadows = value;
  }

  public get shadowBias(): number {
    return this.sun.shadowBias;
  }

  public set shadowBias(value: number) {
    this.sun.shadowBias = value;
  }

  public get shadowExtent(): number {
    return this.sun.shadowExtent;
  }

  public set shadowExtent(value: number) {
    this.sun.shadowExtent = value;
  }

  public get shadowTarget(): Vector3 {
    return this.sun.shadowTarget;
  }

  public validate(): void {
    for (const color of [this.sunColor, this.skyAmbient, this.groundAmbient, this.fogColor]) {
      validateColor(color);
    }

    if (!nonnegativeFloat(this.sunIntensity) || !nonnegativeFloat(this.ambientIntensity)) {
      throw new RangeError('Invalid light intensity.');
    }

    const direction = this.sunDirection;

    if (
      ![direction.x, direction.y, direction.z, this.shadowTarget.x, this.shadowTarget.y, this.shadowTarget.z].every(Number.isFinite) ||
      Math.hypot(direction.x, direction.y, direction.z) === 0
    ) {
      throw new RangeError('Invalid directional light transform.');
    }

    this.#checkCapacity(this._limit);

    for (const light of this.punctualLights) {
      if (!light.node.destroyed) {
        validateColor(light.color);
        light.validate();
      }
    }

    for (const light of this.pointLights) {
      validateColor(light.color);

      if (
        !(light.radius > 0) ||
        !finiteFloat(light.radius) ||
        !nonnegativeFloat(light.intensity) ||
        !finiteFloat(light.position.x) ||
        !finiteFloat(light.position.y) ||
        !finiteFloat(light.position.z)
      ) {
        throw new RangeError('Invalid spatial point light.');
      }
    }

    this._validateAtmosphere();
  }

  private _validateAtmosphere(): void {
    if (
      !(this.shadowExtent > 0) ||
      !Number.isFinite(this.shadowExtent) ||
      !Number.isFinite(this.shadowBias) ||
      this.shadowBias < 0 ||
      !(this.sun.shadowNear > 0) ||
      !(this.sun.shadowFar > this.sun.shadowNear) ||
      !Number.isFinite(this.sun.shadowFar) ||
      !(this.sun.shadowDistance > 0) ||
      !Number.isFinite(this.sun.shadowDistance)
    ) {
      throw new RangeError('Invalid spatial shadow configuration.');
    }

    if (
      !(this.fogEnd > this.fogStart) ||
      !Number.isFinite(this.fogEnd) ||
      !Number.isFinite(this.fogStart) ||
      !Number.isFinite(this.fogDensity) ||
      this.fogDensity < 0
    ) {
      throw new RangeError('Invalid spatial fog configuration.');
    }
  }
}
