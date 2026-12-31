import type { ParticleBatch } from '#vfx/particles/ParticleStorage';

import type { GlslContribution } from './GlslContribution';
import { ParticleUpdateModule } from './ParticleUpdateModule';
import type { WgslContribution } from './WgslContribution';

/**
 * Adds a constant 2D acceleration to every live particle's velocity each
 * frame. Use for gravity (`new ApplyForce(0, 980)`), wind, or any uniform
 * force field. Force is applied to all particles equally. For per-particle
 * variation, subclass it with a gated CPU body plus matching GLSL/WGSL and a
 * key of its own: two ApplyForce instances share the shader key and are
 * rejected by the GPU simulation backends (the CPU path does not check keys).
 *
 * GPU-eligible: implements {@link ParticleUpdateModule.wgsl} so this module runs in
 * the system's compute shader on WebGPU backends with no CPU readback.
 */
export class ApplyForce extends ParticleUpdateModule {
  public accelerationX: number;
  public accelerationY: number;

  public constructor(accelerationX: number, accelerationY: number) {
    super();
    this.accelerationX = accelerationX;
    this.accelerationY = accelerationY;
  }

  public override apply(particles: ParticleBatch, dt: number): void {
    const { x: velX, y: velY } = particles.velocity;
    const liveCount = particles.count;
    const ax = this.accelerationX * dt;
    const ay = this.accelerationY * dt;

    for (let i = 0; i < liveCount; i++) {
      velX[i] = (velX[i] ?? 0) + ax;
      velY[i] = (velY[i] ?? 0) + ay;
    }
  }

  public override glsl(): GlslContribution {
    return {
      ...this.wgsl(),
      body: `
velocity += vec2(u_ApplyForce.ax, u_ApplyForce.ay) * dt;
      `,
    };
  }

  public override wgsl(): WgslContribution {
    return {
      key: 'ApplyForce',
      uniforms: [
        { name: 'ax', type: 'f32' },
        { name: 'ay', type: 'f32' },
      ],
      body: `
                velocities[idx] = velocities[idx] + vec2<f32>(modules.u_ApplyForce.ax, modules.u_ApplyForce.ay) * dt;
            `,
    };
  }

  public override writeUniforms(view: DataView, offset: number): void {
    view.setFloat32(offset + 0, this.accelerationX, true);
    view.setFloat32(offset + 4, this.accelerationY, true);
  }
}
