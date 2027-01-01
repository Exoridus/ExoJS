import type { ParticleBatch } from '#vfx/particles/ParticleStorage';

import type { GlslContribution } from './GlslContribution';
import { ParticleUpdateModule } from './ParticleUpdateModule';
import type { WgslContribution } from './WgslContribution';

/** Sets the particle contact radius and how much motion rebounds or slows along a surface. */
export interface ParticleCollisionOptions {
  /** Fraction of inward normal speed reflected. Defaults to 0.5. */
  readonly restitution?: number;
  /** Fraction of tangential speed removed per contact. Defaults to 0. */
  readonly friction?: number;
  /** Collision radius in simulation units, independent of the sprite size. Defaults to 0. */
  readonly radius?: number;
}

/**
 * Visual particle collision with the half-plane dot(position, normal) >= offset + radius.
 * Supports CPU, transform feedback and compute; event subscribers select CPU simulation.
 * Resolves penetration, reflects inward velocity and applies tangential friction without PhysicsBody objects.
 */
export class CollideWithPlane extends ParticleUpdateModule {
  public readonly normalX: number;
  public readonly normalY: number;
  public offset: number;
  public restitution: number;
  public friction: number;
  public radius: number;

  public constructor(normalX: number, normalY: number, offset = 0, options: ParticleCollisionOptions = {}) {
    super();
    const length = Math.hypot(normalX, normalY);

    if (!Number.isFinite(length) || length === 0 || !Number.isFinite(offset)) {
      throw new RangeError('Particle collision plane requires a finite nonzero normal and finite offset.');
    }

    this.normalX = normalX / length;
    this.normalY = normalY / length;
    this.offset = offset / length;
    this.restitution = options.restitution ?? 0.5;
    this.friction = options.friction ?? 0;
    this.radius = options.radius ?? 0;
  }

  public override apply(particles: ParticleBatch, _dt: number): void {
    const nx = this.normalX;
    const ny = this.normalY;
    const restitution = Math.min(1, Math.max(0, this.restitution));
    const tangent = 1 - Math.min(1, Math.max(0, this.friction));
    const boundary = this.offset + Math.max(0, this.radius);

    for (let i = 0; i < particles.count; i++) {
      if (!particles.isAlive(i)) {
        continue;
      }

      const depth = boundary - (particles.position.x[i] ?? 0) * nx - (particles.position.y[i] ?? 0) * ny;

      if (depth <= 0) {
        continue;
      }

      particles.position.x[i] = (particles.position.x[i] ?? 0) + nx * depth;
      particles.position.y[i] = (particles.position.y[i] ?? 0) + ny * depth;
      const speed = (particles.velocity.x[i] ?? 0) * nx + (particles.velocity.y[i] ?? 0) * ny;

      if (speed < 0) {
        particles.velocity.x[i] = ((particles.velocity.x[i] ?? 0) - nx * speed) * tangent - nx * speed * restitution;
        particles.velocity.y[i] = ((particles.velocity.y[i] ?? 0) - ny * speed) * tangent - ny * speed * restitution;
        particles.reportCollision?.(i, nx, ny);
      }
    }
  }

  public override glsl(): GlslContribution {
    return {
      ...this.wgsl(),
      body: `
vec2 planeNormal = vec2(u_CollideWithPlane.nx, u_CollideWithPlane.ny);
float planeDepth = u_CollideWithPlane.boundary - dot(position, planeNormal);
if (planeDepth > 0.0) {
    position += planeNormal * planeDepth;
    float inward = dot(velocity, planeNormal);
    if (inward < 0.0) {
        velocity = (velocity - planeNormal * inward) * u_CollideWithPlane.tangent - planeNormal * inward * u_CollideWithPlane.restitution;
    }
}`,
    };
  }

  public override wgsl(): WgslContribution {
    return {
      key: 'CollideWithPlane',
      uniforms: [
        { name: 'nx', type: 'f32' },
        { name: 'ny', type: 'f32' },
        { name: 'boundary', type: 'f32' },
        { name: 'restitution', type: 'f32' },
        { name: 'tangent', type: 'f32' },
      ],
      body: `
let planeNormal = vec2<f32>(modules.u_CollideWithPlane.nx, modules.u_CollideWithPlane.ny);
let planeDepth = modules.u_CollideWithPlane.boundary - dot(positions[idx], planeNormal);
if (planeDepth > 0.0) {
    positions[idx] = positions[idx] + planeNormal * planeDepth;
    let inward = dot(velocities[idx], planeNormal);
    if (inward < 0.0) {
        velocities[idx] = (velocities[idx] - planeNormal * inward) * modules.u_CollideWithPlane.tangent - planeNormal * inward * modules.u_CollideWithPlane.restitution;
    }
}`,
    };
  }

  public override writeUniforms(view: DataView, offset: number): void {
    view.setFloat32(offset, this.normalX, true);
    view.setFloat32(offset + 4, this.normalY, true);
    view.setFloat32(offset + 8, this.offset + Math.max(0, this.radius), true);
    view.setFloat32(offset + 12, Math.min(1, Math.max(0, this.restitution)), true);
    view.setFloat32(offset + 16, 1 - Math.min(1, Math.max(0, this.friction)), true);
  }
}
