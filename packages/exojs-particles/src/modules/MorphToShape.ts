import { Vector } from '@codexo/exojs';

import type { ParticleBatch } from '#ParticleStorage';
import type { ShapeCorrespondence } from '#sampling/ShapeCorrespondence';

import type { GlslContribution } from './GlslContribution';
import { UpdateModule } from './UpdateModule';
import type { WgslContribution } from './WgslContribution';

/** Motion and color controls for {@link MorphToShape}. */
export interface MorphToShapeOptions {
  /** Seconds for each particle's morph when progress is null. Default 2. */
  readonly duration?: number;
  /** An explicit shared progress in [0, 1], or null to use each particle's age. Default null. */
  readonly progress?: number | null;
  /** Maximum per-axis scatter at the middle of the morph, in local units. Default 0. */
  readonly dispersion?: number;
  /** Maximum deterministic per-particle delay in seconds in age-driven mode. Default 0. */
  readonly stagger?: number;
  /** Independent seed for the scatter pattern. Sample identity still uses ParticleWriter.seed. */
  readonly seed?: number;
  /** Interpolate the authored source and target colors. Default true. */
  readonly blendColors?: boolean;
}

const hash = (input: number): number => {
  let value = input >>> 0;

  value = Math.imul(value ^ (value >>> 16), 0x7feb352d);
  value = Math.imul(value ^ (value >>> 15), 0x846ca68b);

  return (value ^ (value >>> 16)) >>> 0;
};

const unitHash = (input: number): number => (hash(input) >>> 8) / 16777215;
const finite = (value: number, fallback: number): number => (Number.isFinite(Math.fround(value)) ? value : fallback);
const clamp = (value: number): number => Math.min(1, Math.max(0, value));

const interpolateColor = (from: number, to: number, progress: number): number => {
  let result = 0;

  for (let shift = 0; shift < 32; shift += 8) {
    const a = (from >>> shift) & 255;
    const b = (to >>> shift) & 255;

    result |= Math.floor(a + (b - a) * progress + 0.5) << shift;
  }

  return result >>> 0;
};

/**
 * Prescribes each particle's position along a source-to-target morph, addressed by
 * its stable seed modulo correspondence.count. Uses smoothstep motion and a seeded
 * polynomial scatter arc: both endpoints are exact and evaluation does not depend
 * on frame rate, previous positions, or slot compaction.
 *
 * This module owns position and resets velocity to zero. Place it before any desired
 * visual offsets; integrating forces before it has no effect on the prescribed path.
 * Source/target offsets and motion controls are live uniforms. The correspondence
 * and its numeric/color tables are immutable and may be shared; GPU resources belong
 * to the particle system. CPU, WebGL2 and WebGPU use the same formulas, with ordinary
 * floating-point differences. No CPU readback is needed.
 */
export class MorphToShape extends UpdateModule {
  public readonly correspondence: ShapeCorrespondence;
  public readonly sourceOffset = new Vector();
  public readonly targetOffset = new Vector();
  public duration: number;
  public progress: number | null;
  public dispersion: number;
  public stagger: number;
  public seed: number;
  public blendColors: boolean;

  private readonly _width: number;
  private readonly _height: number;
  private readonly _positions: Float32Array<ArrayBuffer>;
  private readonly _sourceColors: Uint8Array<ArrayBuffer>;
  private readonly _targetColors: Uint8Array<ArrayBuffer>;
  private readonly _textures: ReadonlyMap<string, Float32Array<ArrayBuffer> | Uint8Array<ArrayBuffer>>;

  public constructor(correspondence: ShapeCorrespondence, options: MorphToShapeOptions = {}) {
    super();
    this.correspondence = correspondence;
    this.duration = options.duration ?? 2;
    this.progress = options.progress ?? null;
    this.dispersion = options.dispersion ?? 0;
    this.stagger = options.stagger ?? 0;
    this.seed = options.seed ?? 0;
    this.blendColors = options.blendColors ?? true;
    this._width = Math.min(1024, Math.max(1, correspondence.count));
    this._height = Math.max(1, Math.ceil(correspondence.count / this._width));
    const channels = this._width * this._height * 4;

    this._positions = new Float32Array(channels);
    this._sourceColors = new Uint8Array(channels);
    this._targetColors = new Uint8Array(channels);

    for (let i = 0; i < correspondence.count; i++) {
      this._positions[i * 4] = correspondence.source.getX(i);
      this._positions[i * 4 + 1] = correspondence.source.getY(i);
      this._positions[i * 4 + 2] = correspondence.target.getX(i);
      this._positions[i * 4 + 3] = correspondence.target.getY(i);
      const source = correspondence.source.getColor(i);
      const target = correspondence.target.getColor(i);

      for (let channel = 0; channel < 4; channel++) {
        this._sourceColors[i * 4 + channel] = (source >>> (channel * 8)) & 255;
        this._targetColors[i * 4 + channel] = (target >>> (channel * 8)) & 255;
      }
    }

    this._textures = new Map<string, Float32Array<ArrayBuffer> | Uint8Array<ArrayBuffer>>([
      ['positions', this._positions],
      ['sourceColor', this._sourceColors],
      ['targetColor', this._targetColors],
    ]);
  }

  public override apply(particles: ParticleBatch, _dt: number): void {
    const count = this.correspondence.count;

    if (count === 0) {
      return;
    }

    const duration = Math.max(0.000001, finite(this.duration, 2));
    const progress = this.progress === null ? -1 : clamp(finite(this.progress, 0));
    const dispersion = finite(this.dispersion, 0);
    const stagger = Math.max(0, finite(this.stagger, 0));
    const sourceX = finite(this.sourceOffset.x, 0);
    const sourceY = finite(this.sourceOffset.y, 0);
    const targetX = finite(this.targetOffset.x, 0);
    const targetY = finite(this.targetOffset.y, 0);

    for (let i = 0; i < particles.count; i++) {
      if (!particles.isAlive(i)) {
        continue;
      }

      const particleSeed = particles.seed?.[i] ?? 0;
      const index = particleSeed % count;
      const randomSeed = particleSeed ^ this.seed;
      const t =
        progress < 0 ? clamp(((particles.timing.elapsed[i] ?? 0) - unitHash(randomSeed ^ 0x68bc21eb) * stagger) / duration) : progress;
      const smooth = t * t * (3 - 2 * t);
      const arc = 4 * t * (1 - t) * dispersion;
      const base = index * 4;
      const x0 = (this._positions[base] ?? 0) + sourceX;
      const y0 = (this._positions[base + 1] ?? 0) + sourceY;
      const x1 = (this._positions[base + 2] ?? 0) + targetX;
      const y1 = (this._positions[base + 3] ?? 0) + targetY;

      particles.position.x[i] = x0 + (x1 - x0) * smooth + (unitHash(randomSeed) * 2 - 1) * arc;
      particles.position.y[i] = y0 + (y1 - y0) * smooth + (unitHash(randomSeed ^ 0x9e3779b9) * 2 - 1) * arc;
      particles.velocity.x[i] = 0;
      particles.velocity.y[i] = 0;

      if (this.blendColors) {
        particles.color[i] = interpolateColor(
          this.correspondence.source.getColor(index),
          this.correspondence.target.getColor(index),
          smooth,
        );
      }
    }
  }

  public override wgsl(): WgslContribution {
    return {
      key: 'MorphToShape',
      uniforms: [
        { name: 'sourceOffset', type: 'vec2<f32>' },
        { name: 'targetOffset', type: 'vec2<f32>' },
        { name: 'duration', type: 'f32' },
        { name: 'progress', type: 'f32' },
        { name: 'dispersion', type: 'f32' },
        { name: 'seed', type: 'u32' },
        { name: 'count', type: 'u32' },
        { name: 'width', type: 'u32' },
        { name: 'blendColors', type: 'u32' },
        { name: 'stagger', type: 'f32' },
      ],
      textures: [
        { name: 'positions', format: 'rgba32float', width: this._width, height: this._height },
        { name: 'sourceColor', format: 'rgba8unorm', width: this._width, height: this._height },
        { name: 'targetColor', format: 'rgba8unorm', width: this._width, height: this._height },
      ],
      prelude: `
fn MorphToShape_hash(input: u32) -> f32 {
    var value = input;
    value = (value ^ (value >> 16u)) * 0x7feb352du;
    value = (value ^ (value >> 15u)) * 0x846ca68bu;
    value = value ^ (value >> 16u);
    return f32(value >> 8u) / 16777215.0;
}
      `,
      body: `
if (modules.u_MorphToShape.count > 0u) {
    let morphIndex = seed % modules.u_MorphToShape.count;
    let morphTexel = vec2<i32>(i32(morphIndex % modules.u_MorphToShape.width), i32(morphIndex / modules.u_MorphToShape.width));
    let morphPoints = textureLoad(u_MorphToShape_positions, morphTexel, 0);
    let morphSeed = seed ^ modules.u_MorphToShape.seed;
    var morphT = modules.u_MorphToShape.progress;
    if (morphT < 0.0) {
        morphT = clamp((timing[idx].x - MorphToShape_hash(morphSeed ^ 0x68bc21ebu) * modules.u_MorphToShape.stagger) / modules.u_MorphToShape.duration, 0.0, 1.0);
    }
    let morphSmooth = morphT * morphT * (3.0 - 2.0 * morphT);
    let morphArc = 4.0 * morphT * (1.0 - morphT) * modules.u_MorphToShape.dispersion;
    let morphScatter = vec2<f32>(MorphToShape_hash(morphSeed), MorphToShape_hash(morphSeed ^ 0x9e3779b9u)) * 2.0 - vec2<f32>(1.0);
    let morphStart = morphPoints.xy + modules.u_MorphToShape.sourceOffset;
    let morphEnd = morphPoints.zw + modules.u_MorphToShape.targetOffset;
    positions[idx] = morphStart + (morphEnd - morphStart) * morphSmooth + morphScatter * morphArc;
    velocities[idx] = vec2<f32>(0.0);
    if (modules.u_MorphToShape.blendColors != 0u) {
        let morphSource = textureLoad(u_MorphToShape_sourceColor, morphTexel, 0);
        let morphTarget = textureLoad(u_MorphToShape_targetColor, morphTexel, 0);
        let morphColor = vec4<u32>(floor((morphSource + (morphTarget - morphSource) * morphSmooth) * 255.0 + vec4<f32>(0.5)));
        color[idx] = morphColor.x | (morphColor.y << 8u) | (morphColor.z << 16u) | (morphColor.w << 24u);
    }
}
      `,
    };
  }

  public override glsl(): GlslContribution {
    return {
      ...this.wgsl(),
      prelude: `
float MorphToShape_hash(uint inputValue) {
    uint value = inputValue;
    value = (value ^ (value >> 16u)) * 0x7feb352du;
    value = (value ^ (value >> 15u)) * 0x846ca68bu;
    value = value ^ (value >> 16u);
    return float(value >> 8u) / 16777215.0;
}
      `,
      body: `
if (u_MorphToShape.count > 0u) {
    uint morphIndex = seed % u_MorphToShape.count;
    ivec2 morphTexel = ivec2(int(morphIndex % u_MorphToShape.width), int(morphIndex / u_MorphToShape.width));
    vec4 morphPoints = texelFetch(u_MorphToShape_positions, morphTexel, 0);
    uint morphSeed = seed ^ u_MorphToShape.seed;
    float morphT = u_MorphToShape.progress;
    if (morphT < 0.0) {
        morphT = clamp((timing.x - MorphToShape_hash(morphSeed ^ 0x68bc21ebu) * u_MorphToShape.stagger) / u_MorphToShape.duration, 0.0, 1.0);
    }
    float morphSmooth = morphT * morphT * (3.0 - 2.0 * morphT);
    float morphArc = 4.0 * morphT * (1.0 - morphT) * u_MorphToShape.dispersion;
    vec2 morphScatter = vec2(MorphToShape_hash(morphSeed), MorphToShape_hash(morphSeed ^ 0x9e3779b9u)) * 2.0 - vec2(1.0);
    vec2 morphStart = morphPoints.xy + u_MorphToShape.sourceOffset;
    vec2 morphEnd = morphPoints.zw + u_MorphToShape.targetOffset;
    position = morphStart + (morphEnd - morphStart) * morphSmooth + morphScatter * morphArc;
    velocity = vec2(0.0);
    if (u_MorphToShape.blendColors != 0u) {
        vec4 morphSource = texelFetch(u_MorphToShape_sourceColor, morphTexel, 0);
        vec4 morphTarget = texelFetch(u_MorphToShape_targetColor, morphTexel, 0);
        uvec4 morphColor = uvec4(floor((morphSource + (morphTarget - morphSource) * morphSmooth) * 255.0 + vec4(0.5)));
        color = morphColor.r | (morphColor.g << 8u) | (morphColor.b << 16u) | (morphColor.a << 24u);
    }
}
      `,
    };
  }

  public override textureData(): ReadonlyMap<string, Float32Array<ArrayBuffer> | Uint8Array<ArrayBuffer>> {
    return this._textures;
  }

  public override writeUniforms(view: DataView, offset: number, _dt: number): void {
    view.setFloat32(offset, finite(this.sourceOffset.x, 0), true);
    view.setFloat32(offset + 4, finite(this.sourceOffset.y, 0), true);
    view.setFloat32(offset + 8, finite(this.targetOffset.x, 0), true);
    view.setFloat32(offset + 12, finite(this.targetOffset.y, 0), true);
    view.setFloat32(offset + 16, Math.max(0.000001, finite(this.duration, 2)), true);
    view.setFloat32(offset + 20, this.progress === null ? -1 : clamp(finite(this.progress, 0)), true);
    view.setFloat32(offset + 24, finite(this.dispersion, 0), true);
    view.setUint32(offset + 28, this.seed >>> 0, true);
    view.setUint32(offset + 32, this.correspondence.count, true);
    view.setUint32(offset + 36, this._width, true);
    view.setUint32(offset + 40, this.blendColors ? 1 : 0, true);
    view.setFloat32(offset + 44, Math.max(0, finite(this.stagger, 0)), true);
  }
}
