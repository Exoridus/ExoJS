import { BlendModes, MeshMaterial, type RenderBatch, type RenderTexture, Shader, type Texture, UniformType } from '@codexo/exojs';
import type { RenderBackend } from '@codexo/exojs/renderer-sdk';

import type { sunQuadUniforms } from './backends/FrameLightingBackend';
import { type LightQuadMaterial, lightQuadUniforms } from './backends/lightQuads';
import densityForwardFragment from './backends/shaders/chunks/density-forward.frag';
import densityForwardWgsl from './backends/shaders/chunks/density-forward.wgsl';
import densityLightFragment from './backends/shaders/chunks/density-light.frag';
import densityLightWgsl from './backends/shaders/chunks/density-light.wgsl';
import densityFragment from './backends/shaders/chunks/density-medium.frag';
import densityWgsl from './backends/shaders/chunks/density-medium.wgsl';
import densitySunFragment from './backends/shaders/chunks/density-sun.frag';
import densitySunWgsl from './backends/shaders/chunks/density-sun.wgsl';
import { resolveBorrowedField } from './borrowedField';
import type { LightingHost } from './LightingHost';

const mediumUniforms = {
  u_mediumDomain: UniformType.Vec4,
  u_mediumExtinction: UniformType.Vec4,
  u_mediumControls: UniformType.Vec4,
  u_mediumScattering: UniformType.Vec4,
} as const;
const densityUniforms = { ...lightQuadUniforms, ...mediumUniforms } as const;

type MediumMaterial = MeshMaterial<typeof mediumUniforms>;

interface LitShaderSource {
  readonly uniforms: object;
  readonly glsl: { readonly fragment: string } | null;
  readonly wgsl: string | null;
}

const domain: [number, number, number, number] = [0, 0, 0, 0];

// Production builds drop spaces beside punctuation, so composition anchors match any spacing.
const compose = (source: string, edits: ReadonlyArray<readonly [RegExp, string]>): string =>
  edits.reduce((text, [anchor, insert]) => {
    const match = anchor.exec(text);

    // A second site would be left without the medium, so every boundary must be unique.
    if (match === null || anchor.test(text.slice(match.index + match[0].length))) {
      throw new Error('The light shader needs exactly one match for each density composition boundary.');
    }

    return text.slice(0, match.index) + insert.replace('$&', () => match[0]) + text.slice(match.index + match[0].length);
  }, source);

const glslMain = /void\s+main\s*\(\s*\)\s*\{/;
const litAnchor = /lit\s*\+=\s*tint\.rgb\s*\*\s*\(\s*max\(\s*dot\(\s*normal\s*,\s*direction\s*\)\s*,\s*0\.0\s*\)/;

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
  /**
   * Single-scattering albedo in `[0, 1]`, linear RGB: the share of light the
   * medium column at a receiver sends toward the viewer. Default `0`, which
   * adds no in-scattering and no texture reads.
   */
  readonly scattering?: number | readonly [number, number, number];
  /** Thickness in world units of the medium column that scatters toward the viewer, in `[0, 10000]`. Default `32`. */
  readonly scatteringDepth?: number;
}

/**
 * A borrowed participating-medium density consumed directly by LightmapLighting.
 *
 * Point, spot and line lights integrate bounded world-space optical depth from
 * their nearest emitting point; Sun lights integrate from the receiver toward the
 * light's planar direction to the domain edge. Transmittance multiplies existing
 * shadow and thin-sheet terms. With {@link DensityMediumOptions.scattering},
 * lit density also glows: each receiver adds the light that reached it times
 * `scattering * (1 - exp(-extinction * densityScale * density * scatteringDepth))`,
 * independent of the surface normal. This is an artistic single-scattering
 * approximation, not multiple scattering or a replacement for fog presentation.
 * RadianceLighting does not accept this option.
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
  private _scattering: readonly [number, number, number] = Object.freeze([0, 0, 0]);
  private _scatteringDepth = 32;
  private _lit: unknown = null;
  private _litFrame = -1;
  private _litTexture: RenderTexture | null = null;
  private readonly _litDomain: [number, number, number, number] = [0, 0, 0, 0];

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
    this.scattering = options.scattering ?? 0;
    this.scatteringDepth = options.scatteringDepth ?? 32;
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

  public get scattering(): readonly [number, number, number] {
    return this._scattering;
  }

  public set scattering(value: number | readonly number[]) {
    const [red = Number.NaN, green = Number.NaN, blue = Number.NaN] = typeof value === 'number' ? [value, value, value] : value;

    if ((typeof value !== 'number' && value.length !== 3) || ![red, green, blue].every(channel => channel >= 0 && channel <= 1)) {
      throw new RangeError('DensityMedium scattering needs linear RGB channels in [0, 1].');
    }

    this._scattering = Object.freeze([red, green, blue]);
  }

  public get scatteringDepth(): number {
    return this._scatteringDepth;
  }

  public set scatteringDepth(value: number) {
    if (!(value >= 0 && value <= 10000)) {
      throw new RangeError('DensityMedium scatteringDepth must be in [0, 10000].');
    }

    this._scatteringDepth = value;
  }

  /** Compose only when a caller opted into a density medium. @internal */
  public _createLightMaterial(
    base: Shader<typeof lightQuadUniforms>,
    textures: Record<string, Texture | RenderTexture>,
  ): LightQuadMaterial {
    if (base.glsl?.vertex == null || base.wgsl === null) {
      throw new Error('Density light composition requires both native shader sources.');
    }

    const glsl = compose(base.glsl.fragment, [
      [glslMain, `${densityFragment}\n${densityLightFragment}\n$&`],
      [
        /vec3\s+incident\s*=\s*v_tint\.rgb\s*\*\s*cookie\s*;/,
        '$& vec3 mediumScatter = vec3(0.0); if (falloff > 0.0 && shadow > 0.0) { incident *= mediumTransmission(mediumScatter); }',
      ],
      [/\*\s*surfaceTerm\(\s*toSegment\s*\)\s*\)/, '* (surfaceTerm(toSegment) + mediumScatter))'],
    ]);
    const wgsl = compose(base.wgsl, [
      [/@fragment/, `${densityWgsl}\n${densityLightWgsl}\n$&`],
      [
        /var\s+incident\s*=\s*input\.tint\.rgb\s*\*\s*cookie\s*;/,
        '$& var mediumScatter = vec3<f32>(0.0); if (falloff > 0.0 && shadow > 0.0) { incident *= mediumTransmission(input, &mediumScatter); }',
      ],
      [/\*\s*shadow\s*\*\s*surface\s*\)/, '* shadow * (surface + mediumScatter))'],
    ]);

    return new MeshMaterial({
      shader: new Shader({ uniforms: densityUniforms, glsl: { vertex: base.glsl.vertex, fragment: glsl }, wgsl }),
      textures: { ...textures, u_density: this.field.texture },
      blendMode: BlendModes.Additive,
    });
  }

  /** Directional-light counterpart of {@link _createLightMaterial}. @internal */
  public _createSunMaterial(
    base: Shader<typeof sunQuadUniforms>,
    textures: Record<string, Texture | RenderTexture>,
  ): MeshMaterial<typeof sunQuadUniforms> {
    if (base.glsl?.vertex == null || base.wgsl === null) {
      throw new Error('Density light composition requires both native shader sources.');
    }

    const vertex = compose(base.glsl.vertex, [
      [glslMain, 'out vec2 v_mediumWorld;\n$&'],
      [/vec2\s+world\s*=\s*a_box\.xy\s*\+\s*a_box\.zw\s*\*\s*a_position\s*;/, '$& v_mediumWorld = world;'],
    ]);
    const fragment = compose(base.glsl.fragment, [
      [glslMain, `${densityFragment}\n${densitySunFragment}\n$&`],
      [/fragColor\s*=\s*vec4\(\s*v_tint\.rgb\s*\*/, '$& mediumSunTransmission() *'],
      [/\*\s*surfaceTerm\(\s*\)\s*\)/, '* (surfaceTerm() + mediumSunScatter()))'],
    ]);
    // The sun material binds two textures before the density, so its sampler pair moves down.
    const sunDensityWgsl = densityWgsl.replace('@binding(9)', '@binding(5)').replace('@binding(10)', '@binding(6)');
    const wgsl = compose(base.wgsl, [
      [/@location\(5\)\s*@interpolate\(flat\)\s*intensity\s*:\s*f32\s*,/, '$& @location(6) mediumWorld: vec2<f32>,'],
      [/let\s+world\s*=\s*input\.box\.xy\s*\+\s*input\.box\.zw\s*\*\s*input\.position\s*;/, '$& output.mediumWorld = world;'],
      [/@fragment/, `${sunDensityWgsl}\n${densitySunWgsl}\n$&`],
      [/return\s+vec4<f32>\(\s*input\.tint\.rgb\s*\*/, '$& mediumSunTransmission(input) *'],
      [/\*\s*shadow\s*\*\s*surface\s*\)/, '* shadow * (surface + mediumSunScatter(input)))'],
    ]);

    return new MeshMaterial({
      shader: new Shader({ uniforms: { ...base.uniforms, ...mediumUniforms }, glsl: { vertex, fragment }, wgsl }),
      textures: { ...textures, u_density: this.field.texture },
      blendMode: BlendModes.Additive,
    });
  }

  /** Forward lit-sprite material options with this medium composed in; one shader is shared by every material. @internal */
  public _litOptions<S extends LitShaderSource, T extends object>(base: S, textures: T): { shader: S; textures: T } {
    if (this._lit === null) {
      const glsl = compose(base.glsl?.fragment ?? '', [
        [
          /void\s+main\s*\(\s*void\s*\)\s*\{/,
          `${densityFragment}\n${densityForwardFragment}\n$& vec3 mediumScatter = mediumScatterAt(v_worldPosition);`,
        ],
        [
          litAnchor,
          'lit += mediumLight(v_worldPosition, toLight, falloff * coneTerm) * tint.rgb * ((max(dot(normal, direction), 0.0) + mediumScatter)',
        ],
      ]);
      // The lit sprite binds two textures before the density, so its sampler pair moves down.
      const forwardWgsl = densityWgsl.replace('@binding(9)', '@binding(5)').replace('@binding(10)', '@binding(6)');
      const wgsl = compose(base.wgsl ?? '', [
        [/@fragment/, `${forwardWgsl}\n${densityForwardWgsl}\n$&`],
        [
          /fn\s+fragmentMain\s*\([^)]*\)\s*->\s*@location\(0\)\s*vec4<f32>\s*\{/,
          '$& let mediumScatter = mediumScatterAt(input.worldPosition);',
        ],
        [/lit\s*=\s*lit\s*\+\s*/, '$& mediumLight(input.worldPosition, toLight, falloff * coneTerm) * '],
        [/\(\s*max\(\s*dot\(\s*normal\s*,\s*direction\s*\)\s*,\s*0\.0\s*\)/, '((max(dot(normal, direction), 0.0) + mediumScatter)'],
      ]);

      this._lit = new Shader({ uniforms: { ...base.uniforms, ...mediumUniforms }, glsl: { fragment: glsl }, wgsl });
    }

    return { shader: this._lit as S, textures: { ...textures, u_density: this.field.texture } };
  }

  /**
   * Bind the latest published surface as a lit sprite is queued. The field is validated and
   * prepared once per frame, and again whenever a producer publishes another surface. @internal
   */
  public _bindLit(material: object, host: LightingHost | null): void {
    if (host === null) {
      throw new Error('ForwardLighting needs its host to consume a DensityMedium.');
    }

    const frame = host.rendering.stats.frame;
    let texture = this._litTexture;

    if (texture === null || frame !== this._litFrame || this.field.destroyed || this.field.texture !== texture) {
      texture = this._litTexture = resolveBorrowedField(this.field, host.rendering.backend, 'DensityMedium', this._litDomain);
      this._litFrame = frame;
    }

    this._apply(material as MediumMaterial, texture, this._litDomain);
  }

  /** Resolve the latest published surface after all world producers have drawn. @internal */
  public _bind(backend: RenderBackend, batches: Iterable<RenderBatch>, sun: RenderBatch): void {
    const texture = resolveBorrowedField(this.field, backend, 'DensityMedium', domain);

    for (const batch of batches) {
      this._apply(batch.material as MediumMaterial, texture, domain);
    }

    this._apply(sun.material as MediumMaterial, texture, domain);
  }

  // Uniform writes that change no bytes leave the material's bind key and GPU block untouched.
  private _apply(material: MediumMaterial, texture: RenderTexture, area: readonly [number, number, number, number]): void {
    if (material._getTextureValue('u_density') !== texture) {
      material.setTexture('u_density', texture);
    }

    material.uniforms.u_mediumControls.set(this.samples, this.field.orientation, this.channel, 0);
    material.uniforms.u_mediumDomain.set(area[0], area[1], area[2], area[3]);
    material.uniforms.u_mediumExtinction.set(this.extinction[0], this.extinction[1], this.extinction[2], this.densityScale);
    material.uniforms.u_mediumScattering.set(this._scattering[0], this._scattering[1], this._scattering[2], this._scatteringDepth);
  }
}
