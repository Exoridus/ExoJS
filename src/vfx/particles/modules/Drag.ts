import type { ParticleBatch } from '#vfx/particles/ParticleStorage';

import type { GlslContribution } from './GlslContribution';
import { ParticleUpdateModule } from './ParticleUpdateModule';
import type { WgslContribution } from './WgslContribution';

/**
 * Multiplicative velocity damping. Each frame multiplies every live particle's
 * velocity by `(1 - drag * dt)`, approximating linear air resistance.
 *
 * `drag = 0` is no damping; `drag = 1` removes about 63% of velocity per
 * second in the small-step limit, and the exact factor depends on the frame
 * rate. Damping is monotonic only while `0 <= drag * dt <= 1`; beyond that the
 * factor changes sign, and past 2 its magnitude grows. Negative values
 * accelerate (don't do that unless you mean it).
 *
 * GPU-eligible.
 */
export class Drag extends ParticleUpdateModule {
  public drag: number;

  public constructor(drag: number) {
    super();
    this.drag = drag;
  }

  public override apply(particles: ParticleBatch, dt: number): void {
    const { x: velX, y: velY } = particles.velocity;
    const liveCount = particles.count;
    const factor = 1 - this.drag * dt;

    for (let i = 0; i < liveCount; i++) {
      velX[i] = (velX[i] ?? 0) * factor;
      velY[i] = (velY[i] ?? 0) * factor;
    }
  }

  public override glsl(): GlslContribution {
    return {
      ...this.wgsl(),
      body: `
velocity *= 1.0 - u_Drag.drag * dt;
      `,
    };
  }

  public override wgsl(): WgslContribution {
    return {
      key: 'Drag',
      uniforms: [{ name: 'drag', type: 'f32' }],
      body: `
                let dragFactor = 1.0 - modules.u_Drag.drag * dt;
                velocities[idx] = velocities[idx] * dragFactor;
            `,
    };
  }

  public override writeUniforms(view: DataView, offset: number): void {
    view.setFloat32(offset + 0, this.drag, true);
  }
}
