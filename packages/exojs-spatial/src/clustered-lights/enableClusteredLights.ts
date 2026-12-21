import { ClusteredSpatialLightAssignment } from '#rendering/lightAssignment/ClusteredSpatialLightAssignment';
import { spatialLightAssignmentCapacity } from '#rendering/lightAssignment/SpatialLightAssignment';
import type { SpatialEnvironment } from '#SpatialEnvironment';

export interface ClusteredLightsOptions {
  /** Most point lights the environment admits, from 8 to 4096. Defaults to 4096. */
  readonly maxPointLights?: number;
}

/**
 * Lets a SpatialEnvironment hold more than eight point lights. Every view that renders the environment assigns its
 * lights to a 16 x 9 x 24 grid of view clusters, so each fragment shades only the lights that reach it; views where
 * most lights cover most of the view use a plain per-fragment light list instead. Built-in materials, PBR and the
 * screen-space lighting capture shade every admitted light; the scene block of a custom SpatialShader still exposes
 * only the first eight.
 *
 * Without this call an environment keeps its default of eight point lights and the clustering code stays out of the
 * bundle. Calling it again changes the capacity. A cluster keeps at most 256 lights (the brightest by intensity *
 * radius^2); SpatialFrameMetrics reports dropped pairs and the renderer warns when they start.
 *
 * @throws RangeError when `maxPointLights` is not an integer from 8 to 4096 or is below the number of point lights
 * the environment already holds.
 */
export const enableClusteredLights = (environment: SpatialEnvironment, options: ClusteredLightsOptions = {}): void => {
  const capacity = options.maxPointLights ?? spatialLightAssignmentCapacity;

  if (!Number.isInteger(capacity) || capacity < 8 || capacity > spatialLightAssignmentCapacity) {
    throw new RangeError(`maxPointLights must be an integer from 8 to ${spatialLightAssignmentCapacity}.`);
  }

  if (environment.pointLights.length > capacity) {
    throw new RangeError(`The environment already holds ${environment.pointLights.length} point lights, more than ${capacity}.`);
  }

  environment._lightAssignment = ClusteredSpatialLightAssignment;
  environment._pointLightLimit = capacity;
};
