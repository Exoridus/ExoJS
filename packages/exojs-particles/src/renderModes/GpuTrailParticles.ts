import type { Material } from '@codexo/exojs';
import { Shader } from '@codexo/exojs';
import { colorShaderSourcesGlsl, colorShaderSourcesWgsl, spliceGlslPrologue } from '@codexo/exojs/renderer-sdk';

import type { ParticleBatch } from '#ParticleStorage';
import type { ParticleSystem } from '#ParticleSystem';

import { ParticleBufferLayout } from './ParticleBufferLayout';
import { ParticleMaterial } from './ParticleMaterial';
import { type GpuTrailSettings, ParticleRenderMode } from './ParticleRenderMode';
import fragmentSource from './shaders/trail.frag';
import vertexSource from './shaders/trail.vert';
import wgsl from './shaders/trail-particles.wgsl';

/** Fixed GPU history; each update records at most one sample when the interval expires. */
export interface GpuTrailParticlesOptions {
  readonly points?: number;
  readonly width?: number;
  readonly interval?: number;
  /**
   * Keep a dying particle's ribbon after death: the particle stops, disappears from quad outputs and
   * fires no further events, while its ribbon retracts into the death position over
   * `points * interval` seconds; then the slot is freed. Lingering particles count as alive in
   * diagnostics and occupy capacity until their ribbon is gone. Defaults to `false`.
   */
  readonly detach?: boolean;
}

/**
 * Device-resident history and ribbon triangles for an explicit GpuParticleProgram.
 * Histories use stable slots and generations; compact draw order never reassigns a trail.
 * Sampling runs during simulation, independently of visibility. Segments have butt caps
 * and a linear tail fade. They expire with the particle unless `detach` keeps them for one more
 * trail length.
 */
export class GpuTrailParticles extends ParticleRenderMode {
  public readonly instanced = false;
  public override readonly gpuTrail: GpuTrailSettings;
  public readonly dataLayout = new ParticleBufferLayout({
    attributes: [
      { name: 'a_position', size: 2, type: 'f32', normalized: false, offset: 0 },
      { name: 'a_texcoord', size: 2, type: 'f32', normalized: false, offset: 8 },
      { name: 'a_color', size: 4, type: 'u8', normalized: true, offset: 16 },
    ],
    stride: 20,
    topology: 'triangle-list',
    usage: 'stream',
  });

  private _material: ParticleMaterial | null = null;

  public constructor(options: GpuTrailParticlesOptions = {}) {
    super();
    const points = options.points ?? 8;
    const width = options.width ?? 2;
    const interval = options.interval ?? 1 / 30;

    if (
      !Number.isInteger(points) ||
      points < 2 ||
      points > 64 ||
      !Number.isFinite(Math.fround(width)) ||
      Math.fround(width) <= 0 ||
      width > 1e15 ||
      !Number.isFinite(Math.fround(interval)) ||
      Math.fround(interval) <= 0
    ) {
      throw new RangeError('GpuTrailParticles requires 2..64 history points, positive float32 width/interval and width at most 1e15.');
    }

    this.gpuTrail = { points, width, interval, detach: options.detach === true };
  }

  public get material(): Material {
    this._material ??= new ParticleMaterial({
      shader: new Shader({
        glsl: { vertex: spliceGlslPrologue(vertexSource, colorShaderSourcesGlsl), fragment: fragmentSource },
        wgsl: `${colorShaderSourcesWgsl}${wgsl}`,
      }),
    });

    return this._material;
  }

  public build(_system: ParticleSystem, _particles: ParticleBatch): void {
    throw new Error('GpuTrailParticles geometry is produced by a device-owned GpuParticleProgram.');
  }

  public override destroy(): void {
    this._material?.destroy();
    this._material = null;
  }
}
