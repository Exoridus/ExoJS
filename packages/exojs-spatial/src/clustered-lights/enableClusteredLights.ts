import { ClusteredSpatialLightAssignment } from '#rendering/lightAssignment/ClusteredSpatialLightAssignment';
import { spatialLightAssignmentCapacity } from '#rendering/lightAssignment/SpatialLightAssignment';
import type { SpatialEnvironment } from '#SpatialEnvironment';

export interface ClusteredLightsOptions {
  /** Combined point and punctual light limit, from 8 to 4096. Defaults to 4096. */
  readonly maxPointLights?: number;
  /** Share identical cluster lists when profitable. Defaults to true. False keeps independent lists and automatic list fallback. */
  readonly shareLists?: boolean;
}

/**
 * Lets a SpatialEnvironment hold more than eight point lights. Every view that renders the environment assigns its
 * lights to view clusters, so each fragment shades only the lights that can reach it; views where most lights cover
 * most of the view use a plain per-fragment light list instead. Built-in materials, PBR and the screen-space lighting
 * capture shade every admitted light; the scene block of a custom SpatialShader still exposes only the first eight.
 *
 * Without this call an environment keeps its default of eight point lights and the clustering code stays out of the
 * bundle. The opt-in cannot be undone; calling it again updates capacity and list sharing. Admission is checked when the
 * environment renders or validates, also for lights that effect layers add. Where too many lights reach one cluster,
 * the dimmest are dropped there; SpatialFrameMetrics reports the dropped pairs and the renderer warns when they start.
 *
 * @throws RangeError when `maxPointLights` is not an integer from 8 to 4096 or is below the number of point lights
 * the environment already holds.
 */
export const enableClusteredLights = (environment: SpatialEnvironment, options: ClusteredLightsOptions = {}): void => {
  const capacity = options.maxPointLights ?? spatialLightAssignmentCapacity;

  if (!Number.isInteger(capacity) || capacity < 8 || capacity > spatialLightAssignmentCapacity) {
    throw new RangeError(`maxPointLights must be an integer from 8 to ${spatialLightAssignmentCapacity}.`);
  }

  const count = environment.pointLights.length + environment.punctualLights.length;

  if (count > capacity) {
    throw new RangeError(`The environment already holds ${count} point lights, more than ${capacity}.`);
  }

  environment._pointLightAssignment = options.shareLists === false ? 'unshared' : 'auto';
  environment._lightAssignment = ClusteredSpatialLightAssignment;
  environment._pointLightLimit = capacity;
};
