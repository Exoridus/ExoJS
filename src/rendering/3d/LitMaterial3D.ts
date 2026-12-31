import { Material3D, type SpatialMaterialOptions } from './Material3D';

/** Directional, point and hemisphere illumination with optional shadow reception. */
export class LitMaterial3D extends Material3D {
  public constructor(options: SpatialMaterialOptions = {}) {
    super({ ...options, unlit: false });
  }
}
