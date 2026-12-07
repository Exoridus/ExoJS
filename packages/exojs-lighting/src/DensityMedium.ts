import { BlendModes, MeshMaterial, type RenderBatch, type RenderTexture, Shader, type Texture, UniformType } from '@codexo/exojs';
import { type RenderBackend, RenderBackendType } from '@codexo/exojs/renderer-sdk';

import { type LightQuadMaterial, lightQuadUniforms } from './backends/lightQuads';
import densityFragment from './backends/shaders/chunks/density-medium.frag';
import densityWgsl from './backends/shaders/chunks/density-medium.wgsl';

const densityUniforms = {
  ...lightQuadUniforms,
  u_mediumDomain: UniformType.Vec4,
  u_mediumExtinction: UniformType.Vec4,
  u_mediumControls: UniformType.Vec4,
} as const;

/** Borrowed, live numeric field in world coordinates. No VFX runtime dependency. */
export interface DensityFieldSource {
  readonly texture: RenderTexture;
  readonly bounds: { readonly x: number; readonly y: number; readonly width: number; readonly height: number };
  readonly layout: 'center' | 'staggered';
  readonly units: 'scalar' | 'domain-per-second' | 'domain';
  readonly orientation: 1 | -1;
  readonly destroyed: boolean;
  prepare(backend: RenderBackend): void;
}

/** Optical properties of a world-space density field. */
export interface DensityMediumOptions {
  /** Extinction per density unit per world unit; linear RGB. Default `0.02`. */
  readonly extinction?: number | readonly [number, number, number];
  /** Density multiplier in `[0, 10000]`. Default `1`. */
  readonly densityScale?: number;
  /** Midpoint samples across the clipped ray, an integer in `[4, 64]`. Default `24`. */
  readonly samples?: number;
  /** Numeric source channel, `0` through `3`. Default `0` (fluid density). */
  readonly channel?: 0 | 1 | 2 | 3;
}

/**
 * A borrowed participating-medium density consumed directly by LightmapLighting.
 *
 * Point and spot lights integrate bounded world-space optical depth through the
 * field; transmittance multiplies existing shadow and thin-sheet terms. This is
 * extinction of direct light, not multiple scattering or a replacement for fog
 * presentation. Line and Sun lights currently retain their existing behavior.
 * ForwardLighting and RadianceLighting do not accept this option.
 *
 * A centered scalar GpuField, including FluidField.scalars, satisfies the source
 * contract directly. Advance its producer before lighting accumulation. The live
 * texture is resolved at draw time after publication; no texture is copied or
 * read back. The owner retains reset, resize and destruction responsibility.
 */
export class DensityMedium {
  public readonly field: DensityFieldSource;
  public readonly channel: 0 | 1 | 2 | 3;
  private _extinction: readonly [number, number, number] = Object.freeze([0.02, 0.02, 0.02]);
  private _densityScale = 1;
  private _samples = 24;

  public constructor(field: DensityFieldSource, options: DensityMediumOptions = {}) {
    if (field.layout !== 'center' || field.units !== 'scalar') {
      throw new RangeError('DensityMedium requires a centered scalar field in world coordinates.');
    }

    const channel = options.channel ?? 0;

    if (!Number.isInteger(channel) || channel < 0 || channel > 3) {
      throw new RangeError('DensityMedium channel must be 0, 1, 2 or 3.');
    }

    this.field = field;
    this.channel = channel;
    this.extinction = options.extinction ?? 0.02;
    this.densityScale = options.densityScale ?? 1;
    this.samples = options.samples ?? 24;
  }

  public get extinction(): readonly [number, number, number] {
    return this._extinction;
  }

  public set extinction(value: number | readonly number[]) {
    const red = typeof value === 'number' ? value : (value[0] ?? Number.NaN);
    const green = typeof value === 'number' ? value : (value[1] ?? Number.NaN);
    const blue = typeof value === 'number' ? value : (value[2] ?? Number.NaN);

    if (
      (typeof value !== 'number' && value.length !== 3) ||
      ![red, green, blue].every(channel => Number.isFinite(channel) && channel >= 0 && channel <= 10000)
    ) {
      throw new RangeError('DensityMedium extinction needs finite RGB channels in [0, 10000].');
    }

    if (red === this._extinction[0] && green === this._extinction[1] && blue === this._extinction[2]) {
      return;
    }

    this._extinction = Object.freeze([red, green, blue]);
  }

  public get densityScale(): number {
    return this._densityScale;
  }

  public set densityScale(value: number) {
    if (!Number.isFinite(value) || value < 0 || value > 10000) {
      throw new RangeError('DensityMedium densityScale must be finite and in [0, 10000].');
    }

    this._densityScale = value;
  }

  public get samples(): number {
    return this._samples;
  }

  public set samples(value: number) {
    if (!Number.isInteger(value) || value < 4 || value > 64) {
      throw new RangeError('DensityMedium samples must be an integer in [4, 64].');
    }

    this._samples = value;
  }

  /** Compose only when a caller opted into a density medium. @internal */
  public _createLightMaterial(
    base: Shader<typeof lightQuadUniforms>,
    textures: Record<string, Texture | RenderTexture>,
  ): LightQuadMaterial {
    if (base.glsl?.vertex == null || base.wgsl === null) {
      throw new Error('Density light composition requires both native shader sources.');
    }

    const glslPoint = /vec3\s+incident\s*=\s*v_tint\.rgb\s*\*\s*cookie\s*;/;
    const wgslPoint = /var\s+incident\s*=\s*input\.tint\.rgb\s*\*\s*cookie\s*;/;

    if (!glslPoint.test(base.glsl.fragment) || !wgslPoint.test(base.wgsl)) {
      throw new Error('The light shader is missing its density composition boundary.');
    }

    const glsl = base.glsl.fragment
      .replace(/void\s+main\s*\(\s*\)\s*\{/, `${densityFragment}\nvoid main() {`)
      .replace(glslPoint, '$& if (v_half == 0.0 && falloff > 0.0 && shadow > 0.0) { incident *= mediumTransmission(); }');
    const wgsl = base.wgsl
      .replace('@fragment', `${densityWgsl}\n@fragment`)
      .replace(wgslPoint, '$& if (input.half == 0.0 && falloff > 0.0 && shadow > 0.0) { incident *= mediumTransmission(input); }');

    return new MeshMaterial({
      shader: new Shader({ uniforms: densityUniforms, glsl: { vertex: base.glsl.vertex, fragment: glsl }, wgsl }),
      textures: { ...textures, u_density: this.field.texture },
      blendMode: BlendModes.Additive,
    });
  }

  /** Resolve the latest published surface after all world producers have drawn. @internal */
  public _bind(backend: RenderBackend, batches: Iterable<RenderBatch>): void {
    const field = this.field;

    if (field.destroyed) {
      throw new Error('The density field borrowed by Lighting has been destroyed.');
    }

    const bounds = field.bounds;
    const x = Math.fround(bounds.x);
    const y = Math.fround(bounds.y);
    const width = Math.fround(bounds.width);
    const height = Math.fround(bounds.height);
    const right = Math.fround(x + width);
    const bottom = Math.fround(y + height);

    if (
      !Number.isFinite(x) ||
      !Number.isFinite(y) ||
      !Number.isFinite(width) ||
      !Number.isFinite(height) ||
      !Number.isFinite(right) ||
      !Number.isFinite(bottom) ||
      right <= x ||
      bottom <= y ||
      width < 2 ** -126 ||
      height < 2 ** -126
    ) {
      throw new RangeError('Lighting density requires finite distinct float32 world-space corners and positive normal float32 extents.');
    }

    field.prepare(backend);
    const texture = field.texture;

    // Native mesh user-texture layouts currently declare filterable color
    // bindings even when this shader uses integer texel loads. Half floats work
    // everywhere; full floats need the granted WebGPU float32-filterable feature.
    if (backend.backendType === RenderBackendType.WebGpu && !backend.getColorFormatCapabilities(texture.format).filterable) {
      throw new Error(
        'DensityMedium requires a filterable native WebGPU color binding; use an RGBA16F field or enable float32-filterable.',
      );
    }

    for (const batch of batches) {
      const material = batch.material as MeshMaterial<typeof densityUniforms>;
      material.setTexture('u_density', texture);
      material.uniforms.u_mediumControls.set(this.samples, field.orientation, this.channel, 0);
      material.uniforms.u_mediumDomain.set(x, y, width, height);
      material.uniforms.u_mediumExtinction.set(this.extinction[0], this.extinction[1], this.extinction[2], this.densityScale);
    }
  }
}
