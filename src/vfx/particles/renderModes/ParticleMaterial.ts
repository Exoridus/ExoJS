import type { MaterialOptions } from '#rendering/material/Material';
import { Material } from '#rendering/material/Material';

/**
 * Material specialization for particle render modes.
 *
 * `Material`'s constructor is protected, so every material family declares a
 * thin subclass that fixes {@link target} and opens construction up - this is
 * the particle counterpart of core's `MeshMaterial` and `SpriteMaterial`.
 *
 * Particle draws bind their system-level state (transform, local bounds,
 * texture) through the renderer rather than through the material, so this
 * subclass adds no behaviour of its own; it exists to name the contract.
 */
export class ParticleMaterial extends Material {
  public readonly target = 'particle';

  public constructor(options: MaterialOptions) {
    super(options);
  }
}
