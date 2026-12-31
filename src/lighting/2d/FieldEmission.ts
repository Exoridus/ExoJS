import { Matrix } from '#math/Matrix';
import type { RenderBackend } from '#rendering/RenderBackend';
import { BlendModes } from '#rendering/types';
import { Geometry } from '#rendering/geometry/Geometry';
import { INSTANCE_TRANSFORM_GLSL, INSTANCE_TRANSFORM_WGSL } from '#rendering/shader/instanceContract';
import { MeshMaterial } from '#rendering/material/MeshMaterial';
import type { PassContext } from '#rendering/PassContext';
import { RenderBatch } from '#rendering/RenderBatch';
import type { RenderTexture } from '#rendering/texture/RenderTexture';
import { Shader } from '#rendering/shader/Shader';
import type { UniformFieldAccessors } from '#rendering/uniforms/uniformAccessors';
import { UniformType } from '#rendering/uniforms/UniformType';
import type { View } from '#rendering/View';

import emissionCascadeFragment from '#lighting/2d/backends/shaders/chunks/emission-cascade.frag';
import emissionCascadeWgsl from '#lighting/2d/backends/shaders/chunks/emission-cascade.wgsl';
import fieldIntegralFragment from '#lighting/2d/backends/shaders/chunks/field-integral.frag';
import fieldIntegralWgsl from '#lighting/2d/backends/shaders/chunks/field-integral.wgsl';
import fieldEmissionFragment from '#lighting/2d/backends/shaders/field-emission.frag';
import fieldEmissionVertex from '#lighting/2d/backends/shaders/field-emission.vert';
import fieldEmissionWgsl from '#lighting/2d/backends/shaders/field-emission.wgsl';
import { readRgb, resolveBorrowedField } from './borrowedField';
import type { DensityFieldSource } from './DensityMedium';

const emissionUniforms = {
  u_emissionRect: UniformType.Vec4,
  u_emissionDomain: UniformType.Vec4,
  u_emissionControls: UniformType.Vec4,
  u_emissionColor: UniformType.Vec4,
} as const;

const cascadeEmissionUniforms = {
  uEmissionDomain: UniformType.Vec4,
  uEmissionControls: UniformType.Vec4,
  uEmissionColor: UniformType.Vec4,
} as const;

interface CascadeShaderSource {
  readonly uniformSchema: object;
  readonly glsl: { readonly vertex?: string | null; readonly fragment: string } | null;
  readonly wgsl: string | null;
}

const cascadeDomain = [0, 0, 0, 0];

// Each cascade walk gathers the emission it passed before whatever stopped it.
// Production builds drop spaces beside punctuation, so the anchors match any spacing.
const addAlongWalks = (source: string, pattern: RegExp, insert: (end: string) => string): string => {
  let walks = 0;
  const composed = source.replace(pattern, (_walk: string, end: string) => {
    walks++;

    return insert(end);
  });

  if (walks !== 2) {
    throw new Error('The radiance cascade shader is missing its field emission composition boundary.');
  }

  return composed;
};

/** The emission gather program as both native backends compile it. @internal */
export const createFieldEmissionShader = (): Shader<typeof emissionUniforms> =>
  new Shader({
    uniformSchema: emissionUniforms,
    glsl: { vertex: `#version 300 es\n${INSTANCE_TRANSFORM_GLSL}\n${fieldEmissionVertex}`, fragment: fieldEmissionFragment },
    wgsl: `${INSTANCE_TRANSFORM_WGSL}\n${fieldEmissionWgsl}`,
  });

/** The GPU resources one lighting backend draws an emission with. @internal */
export interface FieldEmissionDraw {
  draw(pass: PassContext, view: View): void;
  destroy(): void;
}

/** How a borrowed scalar field emits light. */
export interface FieldEmissionOptions {
  /** Linear RGB light per unit of emitting field value. Default `1`. */
  readonly color?: number | readonly [number, number, number];
  /** Multiplier on `color` in `[0, 10000]`. Default `1`. */
  readonly intensity?: number;
  /** Field value subtracted before emitting; values at or below it emit nothing. Default `0`. */
  readonly threshold?: number;
  /** World units emitted light reaches beyond its source; finite and above 0. Default `64`. */
  readonly radius?: number;
  /** Gather taps per lightmap fragment, an integer in `[1, 64]`. Default `16`. */
  readonly samples?: number;
  /**
   * Numeric source channel, `0` through `3`, emitting `color` per unit value; or `'rgb'`, emitting the
   * field's first three channels as linear RGB light times `color`, for producers such as particle
   * deposits that store colored emission. Default `1` (fluid temperature).
   */
  readonly channel?: 0 | 1 | 2 | 3 | 'rgb';
}

const defaultColor = Object.freeze([1, 1, 1] as const);

/**
 * Light emitted by a borrowed scalar field into LightmapLighting, so a hot or
 * glowing field lights its surroundings without per-cell Light objects.
 *
 * Each lightmap fragment within `radius` of the field's domain gathers
 * `max(value - threshold, 0)` from `samples` fixed taps spread over a disc
 * of that radius, weighted by a smooth falloff that reaches zero at the rim,
 * and adds the weighted mean times `color * intensity`. A uniform field
 * covering the whole disc therefore adds exactly `color * intensity * value`,
 * and a fragment farther than `radius` from any emitting value receives
 * nothing. It is a bounded artistic gather: emitted light is not shadowed by
 * occluders, not attenuated by a {@link DensityMedium}, and ignores surface
 * normals. RadianceLighting instead takes the same field as a cascade emitter
 * whose light propagates, is blocked by occluders and is attenuated by a
 * {@link DensityMedium} (see `RadianceLightingOptions.fieldEmission`);
 * ForwardLighting does not accept it.
 *
 * The field contract, publication timing and ownership are the same as for
 * {@link DensityMedium}: the owner keeps reset, resize and destruction, and
 * the live texture is resolved at draw time. The same field may feed both.
 */
export class FieldEmission {
  public readonly field: DensityFieldSource;
  public readonly channel: 0 | 1 | 2 | 3 | 'rgb';
  private _color: readonly [number, number, number] = defaultColor;
  private _intensity = 1;
  private _threshold = 0;
  private _radius = 64;
  private _samples = 16;

  public constructor(field: DensityFieldSource, options: FieldEmissionOptions = {}) {
    if (field.layout !== 'center' || field.units !== 'scalar') {
      throw new RangeError('FieldEmission requires a centered scalar field in world coordinates.');
    }

    const channel = options.channel ?? 1;

    if (channel !== 'rgb' && (!Number.isInteger(channel) || channel < 0 || channel > 3)) {
      throw new RangeError("FieldEmission channel must be 0, 1, 2, 3 or 'rgb'.");
    }

    this.field = field;
    this.channel = channel;
    this.color = options.color ?? 1;
    this.intensity = options.intensity ?? 1;
    this.threshold = options.threshold ?? 0;
    this.radius = options.radius ?? 64;
    this.samples = options.samples ?? 16;
  }

  public get color(): readonly [number, number, number] {
    return this._color;
  }

  public set color(value: number | readonly number[]) {
    this._color = readRgb(value, 10000, 'FieldEmission color needs finite linear RGB channels in [0, 10000].');
  }

  public get intensity(): number {
    return this._intensity;
  }

  public set intensity(value: number) {
    if (!Number.isFinite(value) || value < 0 || value > 10000) {
      throw new RangeError('FieldEmission intensity must be finite and in [0, 10000].');
    }

    this._intensity = value;
  }

  public get threshold(): number {
    return this._threshold;
  }

  public set threshold(value: number) {
    if (!Number.isFinite(value)) {
      throw new RangeError('FieldEmission threshold must be finite.');
    }

    this._threshold = value;
  }

  public get radius(): number {
    return this._radius;
  }

  public set radius(value: number) {
    if (!Number.isFinite(value) || value <= 0) {
      throw new RangeError('FieldEmission radius must be finite and above 0.');
    }

    this._radius = value;
  }

  public get samples(): number {
    return this._samples;
  }

  public set samples(value: number) {
    if (!Number.isInteger(value) || value < 1 || value > 64) {
      throw new RangeError('FieldEmission samples must be an integer in [1, 64].');
    }

    this._samples = value;
  }

  /**
   * A radiance cascade level that also gathers this emission along every walk,
   * with the field texture at WebGPU `@group(1) @binding(binding)` and its sampler next. @internal
   */
  public _composeCascade<S extends CascadeShaderSource>(base: S, binding: number): S {
    const glsl = addAlongWalks(
      base.glsl?.fragment ?? '',
      /Transfer\s+walked\s*=\s*traceSegment\(\s*near\s*,\s*([^;]*)\)\s*;/g,
      end =>
        `Transfer walked = traceSegment(near, ${end}); walked.radiance += fieldEmissionAlong(near, walked.transmittance > 0.0 ? (${end}) : walked.surface);`,
    ).replace(/void\s+main\s*\(\s*\)\s*\{/, match => `${fieldIntegralFragment}\n${emissionCascadeFragment}\n${match}`);
    const wgsl = addAlongWalks(
      base.wgsl ?? '',
      /let\s+walked\s*=\s*traceSegment\(\s*near\s*,\s*([^;]*)\)\s*;/g,
      end =>
        `var walked = traceSegment(near, ${end}); walked.radiance += fieldEmissionAlong(near, select(walked.surface, ${end}, walked.transmittance > 0.0));`,
    ).replace(
      /@fragment\s+fn/,
      match =>
        `@group(1) @binding(${binding}) var uEmissionField: texture_2d<f32>;\n@group(1) @binding(${binding + 1}) var uEmissionFieldSampler: sampler;\n${fieldIntegralWgsl}\n${emissionCascadeWgsl}\n${match}`,
    );

    return new Shader({
      uniformSchema: { ...base.uniformSchema, ...cascadeEmissionUniforms },
      glsl: base.glsl?.vertex != null ? { vertex: base.glsl.vertex, fragment: glsl } : glsl,
      wgsl,
    }) as unknown as S;
  }

  /** Write this frame's cascade emission terms and return the live field texture. @internal */
  public _writeCascade(uniforms: object, backend: RenderBackend): RenderTexture {
    const texture = resolveBorrowedField(this.field, backend, 'FieldEmission', cascadeDomain);
    const target = uniforms as UniformFieldAccessors<typeof cascadeEmissionUniforms>;
    const [red, green, blue] = this._color;
    const [x, y, width, height] = cascadeDomain as [number, number, number, number];

    target.uEmissionDomain.set(x, y, width, height);
    target.uEmissionControls.set(this._samples, this.field.orientation, this.channel === 'rgb' ? 4 : this.channel, this._threshold);
    target.uEmissionColor.set(red * this._intensity, green * this._intensity, blue * this._intensity, 1 / this._radius);

    return texture;
  }

  /** Allocate the draw resources a lighting backend owns and destroys. @internal */
  public _createDraw(): FieldEmissionDraw {
    const geometry = new Geometry({
      attributes: [{ name: 'a_position', size: 2, type: 'f32', normalized: false, offset: 0 }],
      stride: 8,
      vertexData: new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]),
      indices: new Uint16Array([0, 1, 2, 0, 2, 3]),
    });
    const material = new MeshMaterial({
      shader: createFieldEmissionShader(),
      textures: { u_emission: this.field.texture },
      blendMode: BlendModes.Additive,
    });
    const batch = new RenderBatch(geometry, material);
    const transform = new Matrix();
    const domain = [0, 0, 0, 0];

    return {
      draw: (pass, view) => {
        const texture = resolveBorrowedField(this.field, pass.backend, 'FieldEmission', domain);
        const [x, y, width, height] = domain as [number, number, number, number];
        const radius = this._radius;
        const [red, green, blue] = this._color;
        const uniforms = material.uniforms;

        material.setTexture('u_emission', texture);
        uniforms.u_emissionDomain.set(x, y, width, height);
        uniforms.u_emissionRect.set(x - radius, y - radius, width + 2 * radius, height + 2 * radius);
        uniforms.u_emissionControls.set(this._samples, this.field.orientation, this.channel === 'rgb' ? 4 : this.channel, this._threshold);
        uniforms.u_emissionColor.set(red * this._intensity, green * this._intensity, blue * this._intensity, radius);
        batch.clear().add(transform.set(width + 2 * radius, 0, x - radius, 0, height + 2 * radius, y - radius));
        pass.drawBatch(batch, { view });
      },
      destroy: () => {
        batch.destroy();
        material.destroy();
        geometry.destroy();
      },
    };
  }
}
