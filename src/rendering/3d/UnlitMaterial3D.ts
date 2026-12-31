import { Material3D, type SpatialMaterialOptions } from './Material3D';

/** Texture, color and emission without spatial light evaluation; fog still applies. */
export class UnlitMaterial3D extends Material3D {
  public constructor(options: SpatialMaterialOptions = {}) {
    super({ ...options, unlit: true });
  }
}
