import type { SpatialEnvironment } from '#lighting/3d/SpatialEnvironment';
import { spatialLightAssignmentCapacity } from '#lighting/3d/SpatialLightAssignment';

/** Limits point lights during clustered lighting and controls whether light lists can be shared. */
export interface ClusteredLightsOptions {
  /** Combined point and punctual light limit, from 8 to 4096. Defaults to 4096. */
  readonly maxPointLights?: number;
  /** Share identical cluster lists when profitable. Defaults to true. False keeps independent lists and automatic list fallback. */
  readonly shareLists?: boolean;
}

/**
 * Configures automatic lighting with the requested capacity and list sharing. Calling again resets omitted
 * options to their defaults. Set environment.lightingMode to 'clustered' to force clustering in every view.
 * @throws RangeError if the combined limit is invalid or below the current light count.
 */
export const enableClusteredLights = (environment: SpatialEnvironment, options: ClusteredLightsOptions = {}): void => {
  environment.maxPointLights = options.maxPointLights ?? spatialLightAssignmentCapacity;
  environment.shareLists = options.shareLists !== false;
  environment.lightingMode = 'auto';
};
