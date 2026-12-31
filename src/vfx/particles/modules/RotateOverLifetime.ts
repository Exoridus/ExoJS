import type { ParticleBatch } from '#vfx/particles/ParticleStorage';

import type { GlslContribution } from './GlslContribution';
import { ParticleUpdateModule } from './ParticleUpdateModule';
import type { WgslContribution } from './WgslContribution';

/**
 * Adds a constant angular acceleration to every live particle each frame
 * (analogous to the legacy `TorqueAffector`). The system's integrate pass
 * advances `rotation` from `rotationSpeed`; this module increments
 * `rotationSpeed` itself.
 *
 * Units: degrees per second². Negative values decelerate spin.
 *
 * GPU-eligible.
 */
export class RotateOverLifetime extends ParticleUpdateModule {
  public angularAcceleration: number;

  public constructor(angularAcceleration: number) {
    super();
    this.angularAcceleration = angularAcceleration;
  }

  public override apply(particles: ParticleBatch, dt: number): void {
    const { speed: rotationSpeeds } = particles.rotation;
    const liveCount = particles.count;
    const delta = this.angularAcceleration * dt;

    for (let i = 0; i < liveCount; i++) {
      rotationSpeeds[i] = (rotationSpeeds[i] ?? 0) + delta;
    }
  }

  public override glsl(): GlslContribution {
    return {
      ...this.wgsl(),
      body: `
rotation.y += u_RotateOverLifetime.angularAcceleration * dt;
      `,
    };
  }

  public override wgsl(): WgslContribution {
    return {
      key: 'RotateOverLifetime',
      uniforms: [{ name: 'angularAcceleration', type: 'f32' }],
      body: `
                rotInfo[idx].y = rotInfo[idx].y + modules.u_RotateOverLifetime.angularAcceleration * dt;
            `,
    };
  }

  public override writeUniforms(view: DataView, offset: number): void {
    view.setFloat32(offset + 0, this.angularAcceleration, true);
  }
}
