import type { Vector3 } from '#math/Vector3';
import type { SpatialLightAssignment, SpatialLightAssignmentMode } from '#rendering/lightAssignment/SpatialLightAssignment';
import { spatialLightAssignmentCapacity } from '#rendering/lightAssignment/SpatialLightAssignment';

import { DirectionalLight3D } from './DirectionalLight3D';
import type { PointLight3D } from './PointLight3D';

const validateColor = (color: readonly number[]): void => {
  if (!Array.isArray(color) || color.length !== 3) {
    throw new RangeError('Environment colors must contain three finite linear RGB components.');
  }

  for (let index = 0; index < 3; index++) {
    const component: unknown = color[index];

    if (typeof component !== 'number' || !Number.isFinite(Math.fround(component)) || component < 0) {
      throw new RangeError('Environment colors must contain three finite linear RGB components.');
    }
  }
};

/**
 * Lightweight linear-light environment. Up to eight point lights complement one shadowed directional light;
 * enableClusteredLights from `@codexo/exojs/spatial/clustered-lights` admits more.
 */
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
  /** @internal Point-light admission limit; raised by enableClusteredLights. At most 4096. */
  public _pointLightLimit = 8;
  /** @internal Forces cluster or list assignment for tests and qualification arms; built-in rendering uses auto. */
  public _pointLightAssignment: SpatialLightAssignmentMode = 'auto';
  /** @internal Assignment the renderer uses for this environment; set by enableClusteredLights, list-only otherwise. */
  public _lightAssignment: (new () => SpatialLightAssignment) | null = null;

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
    this._validateLight();
    this._validateAtmosphere();
  }

  private _validateLight(): void {
    for (const color of [this.sunColor, this.skyAmbient, this.groundAmbient, this.fogColor]) {
      validateColor(color);
    }

    if (
      !Number.isFinite(this.sunIntensity) ||
      this.sunIntensity < 0 ||
      !Number.isFinite(this.ambientIntensity) ||
      this.ambientIntensity < 0
    ) {
      throw new RangeError('Light intensity must be finite and nonnegative.');
    }

    const direction = this.sunDirection;

    if (
      ![direction.x, direction.y, direction.z, this.shadowTarget.x, this.shadowTarget.y, this.shadowTarget.z].every(Number.isFinite) ||
      Math.hypot(direction.x, direction.y, direction.z) === 0
    ) {
      throw new RangeError('Invalid directional light transform.');
    }

    this._validatePointLightCount();

    for (const light of this.pointLights) {
      validateColor(light.color);

      if (
        !(light.radius > 0) ||
        !Number.isFinite(light.radius) ||
        !Number.isFinite(light.intensity) ||
        light.intensity < 0 ||
        !Number.isFinite(light.position.x) ||
        !Number.isFinite(light.position.y) ||
        !Number.isFinite(light.position.z)
      ) {
        throw new RangeError('Invalid spatial point light.');
      }
    }
  }

  private _validatePointLightCount(): void {
    const limit = this._pointLightLimit;

    if (!Number.isInteger(limit) || limit < 8 || limit > spatialLightAssignmentCapacity) {
      throw new RangeError('Invalid internal spatial point-light limit.');
    }

    if (this.pointLights.length > limit) {
      throw new RangeError(
        this._lightAssignment === null
          ? 'SpatialEnvironment supports at most eight point lights; enableClusteredLights admits more.'
          : `SpatialEnvironment admits at most ${limit} point lights.`,
      );
    }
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
