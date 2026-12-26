import type { RenderBackend } from '#rendering/RenderBackend';
import { RenderBackendType } from '#rendering/RenderBackendType';
import { Shader, type ShaderOptions } from '#rendering/shader/Shader';
import type { RenderTexture } from '#rendering/texture/RenderTexture';
import type { Texture } from '#rendering/texture/Texture';
import type { UniformFieldAccessors } from '#rendering/uniforms/uniformAccessors';
import type { UniformBlockData } from '#rendering/uniforms/UniformBlockData';
import type { UniformBlockRecord, UniformFields, UniformStructInput } from '#rendering/uniforms/uniformDeclarations';
import { filterUniformGroup } from '#rendering/uniforms/uniformLayout';
import type { UniformBlockDataRecord, UniformBlockInitialValues } from '#rendering/uniforms/uniformSchema';
import { applyInitialBlockValues, createUniformBlockData, uniformBlockRecord } from '#rendering/uniforms/uniformSchema';

import { Filter } from './Filter';
import { ShaderFilterBackendError } from './ShaderFilterBackendError';
import { WebGl2ShaderFilterPass } from './WebGl2ShaderFilterPass';
import { WebGpuShaderFilterPass } from './WebGpuShaderFilterPass';

/**
 * A scalar number, vector tuple, typed array, or texture - the value types a
 * {@link ShaderFilter} accepts for a user uniform and marshals to the active
 * backend.
 */
export type ShaderFilterUniformValue =
  | number
  | readonly [number, number]
  | readonly [number, number, number]
  | readonly [number, number, number, number]
  | Float32Array
  | Int32Array
  | Texture
  | RenderTexture;

/**
 * The per-backend half of a {@link ShaderFilter}: one object per language that
 * owns the compiled program/pipeline and draws the fullscreen quad. Built on the
 * first application against a backend of that kind and reused afterwards.
 * @internal
 */
export interface ShaderFilterPass {
  apply(backend: RenderBackend, input: RenderTexture, output: RenderTexture, resolution: number): void;
  destroy(): void;
}

/** The shader languages a {@link ShaderFilter} can carry. */
export type ShaderFilterLanguage = 'glsl' | 'wgsl';

/**
 * What {@link ShaderFilter.uniforms} exposes: typed accessors when the shader
 * source declares `uniformSchema`, the read-only value record when it declares no
 * schema, and nothing when it declares named blocks instead.
 */
export type ShaderFilterUniformsView<F, B> = F extends undefined
  ? B extends undefined
    ? Readonly<Record<string, ShaderFilterUniformValue>>
    : never
  : UniformFieldAccessors<Extract<F, UniformFields>>;

/** What {@link ShaderFilter.uniformBlocks} exposes for a named-block schema. */
export type ShaderFilterBlocksView<B> = B extends undefined ? never : UniformBlockDataRecord<Extract<B, UniformBlockRecord>>;

/** Starting values accepted for the filter's declared uniforms. */
export type ShaderFilterUniformValues<F, B> = F extends undefined
  ? B extends undefined
    ? Record<string, ShaderFilterUniformValue>
    : never
  : UniformStructInput<Extract<F, UniformFields>>;

/** A uniform name the raw path accepts; `never` once a schema is declared. */
export type ShaderFilterRawUniformName<F, B> = F extends undefined ? (B extends undefined ? string : never) : never;

/** Construction options for a {@link ShaderFilter}. */
export type ShaderFilterOptions<F extends UniformFields | undefined = undefined, B extends UniformBlockRecord | undefined = undefined> = (
  | (ShaderOptions<F, B> & { readonly shader?: never })
  | {
      readonly shader: Shader<F, B>;
      readonly glsl?: never;
      readonly wgsl?: never;
      readonly autoUpgrade?: never;
      readonly uniformSchema?: never;
      readonly uniformBlockSchema?: never;
    }
) & {
  /**
   * Starting values for the declared uniforms, or - on a source without a
   * schema - the initial uniform record, updated at runtime through
   * {@link ShaderFilter.setUniform} / {@link ShaderFilter.setUniforms}.
   */
  readonly uniforms?: ShaderFilterUniformValues<F, B>;

  /** Starting values per named block, for a source declaring `uniformBlockSchema`. */
  readonly uniformBlocks?: B extends undefined ? never : UniformBlockInitialValues<Extract<B, UniformBlockRecord>>;

  /**
   * Textures bound after the uniform blocks, in declaration order, each
   * followed by its sampler. Use this rather than texture-valued `uniforms`
   * entries whenever the source declares a uniform schema.
   */
  readonly textures?: Record<string, Texture | RenderTexture>;
};

/**
 * What a filter pass binds, owned by the filter and read live on every draw.
 * @internal
 */
export interface ShaderFilterBindings {
  readonly uniforms: Readonly<Record<string, ShaderFilterUniformValue>>;
  readonly blocks: readonly UniformBlockData[];
  readonly textures: Readonly<Record<string, Texture | RenderTexture>>;
}

/**
 * A {@link Filter} that renders its input through a user-supplied shader, in
 * whichever language the active backend speaks.
 *
 * One filter carries both sources - GLSL for WebGL2, WGSL for WebGPU - on the
 * same {@link Shader} contract materials use, and picks between them
 * internally. Supply both and the filter runs unchanged under
 * `backend: 'auto'`, where the engine decides which backend it gets.
 *
 * ## Usage
 *
 * ```ts
 * const filter = new ShaderFilter({
 *   glsl: {
 *     fragment: `#version 300 es
 *       precision mediump float;
 *       uniform sampler2D uTexture;
 *       uniform float uTime;
 *       in vec2 vUv;
 *       out vec4 fragColor;
 *       void main() {
 *         fragColor = texture(uTexture, vUv);
 *       }
 *     `,
 *   },
 *   wgsl: `
 *     struct Uniforms { uTime: f32 };
 *
 *     @group(0) @binding(1) var uTexture: texture_2d<f32>;
 *     @group(0) @binding(2) var uSampler: sampler;
 *     @group(1) @binding(0) var<uniform> uniforms: Uniforms;
 *
 *     @fragment
 *     fn fragmentMain(@location(0) vUv: vec2<f32>) -> @location(0) vec4<f32> {
 *       return textureSample(uTexture, uSampler, vUv);
 *     }
 *   `,
 *   uniforms: { uTime: 0 },
 * });
 *
 * filter.setUniform('uTime', performance.now() / 1000);
 * sprite.filters = [filter];
 * ```
 *
 * ## Auto-bound entries
 *
 * Both languages receive the filter's input texture, the output dimensions and
 * the v-axis orientation, and both see a `vUv` varying running 0..1 across the
 * quad. Declare only the ones the source reads.
 *
 * ### GLSL
 *
 * ```glsl
 * uniform sampler2D uTexture;  // the filter's input, texture slot 0
 * uniform vec2 uResolution;    // output dimensions in texels
 * uniform float uOrientation;  // sign of the v axis against the effect domain
 * in vec2 vUv;
 * ```
 *
 * ### WGSL
 *
 * ```wgsl
 * @group(0) @binding(0) var<uniform> uResolution: vec2<f32>;
 * @group(0) @binding(1) var uTexture: texture_2d<f32>;
 * @group(0) @binding(2) var uSampler: sampler;
 * @group(0) @binding(3) var<uniform> uOrientation: f32;
 * ```
 *
 * ## Sampling and the v axis
 *
 * `vUv` addresses the input in TEXEL space: sampling `uTexture` at `vUv`
 * reproduces the input unchanged, whatever the effect domain looks like. The
 * two backends store that domain the other way up, though - a WebGL2 render
 * texture bottom-up, a WebGPU one top-down - so `v` runs downwards through the
 * effect on one and upwards on the other.
 *
 * `uOrientation` is the sign that relates the two: `+1` where `v` grows ALONG
 * the effect domain's y axis (downwards) and `-1` where it grows against it.
 * Multiply the v component of any DIRECTIONAL offset by it and one source
 * behaves identically on both backends:
 *
 * ```glsl
 * // Read the texel `dy` below this one, on either backend.
 * vec4 below = texture(uTexture, vUv + vec2(0.0, dy * uOrientation));
 * ```
 *
 * Offsets that are not directional - a radial blur kernel, a symmetric
 * neighbourhood, anything that only recolours its own texel - need nothing.
 * The same sign also maps `vUv` onto a texture sampled ALONGSIDE the input
 * (a displacement or mask map, whose own row 0 is its top on both backends):
 * `0.5 + (vUv.y - 0.5) * uOrientation` is that texture's v.
 *
 * ## Color contract
 *
 * `uTexture` is the filter chain's actual working-format render texture, so a
 * sample from it is already hardware-decoded, linear-light, premultiplied
 * color - never call `pow(color, vec3(2.2))` or any other transfer function on
 * it. Return the fragment in the same domain (linear, premultiplied RGB,
 * straight alpha): the next filter in the chain, and the engine's own output
 * transform, both assume every stage agrees on it. A filter whose input or
 * output is genuinely non-color data (a mask, a displacement field) is the
 * author's own contract to keep straight - nothing here infers "data" from a
 * texture's channel layout or declared name.
 *
 * ## User uniforms
 *
 * A reusable {@link Shader} can declare its uniforms,
 * in which case the engine generates both languages' declarations from one
 * layout and {@link uniforms} becomes a namespace of typed accessors:
 *
 * ```ts
 * const shader = new Shader({
 *   glsl: { fragment },
 *   wgsl,
 *   uniformSchema: { uTime: UniformType.Float },
 * });
 *
 * const filter = new ShaderFilter({shader});
 *
 * filter.uniforms.uTime.set(elapsed);
 * ```
 *
 * Both bodies then read through the instance name `uniforms`, textures are
 * declared in `textures`, and {@link setUniform} is gone from the type.
 *
 * Without a declaration the source keeps today's contract: anything in
 * {@link uniforms} is bound after the auto-binds, GLSL resolves them by name
 * with texture uniforms claiming slots 1..N, and WGSL packs every non-texture
 * uniform into one buffer at `@group(1) @binding(0)`, each in a 16-byte slot in
 * the order the record holds them. An existing name keeps its slot for the
 * pass's life, and the record order is the layout order, so pass values in the
 * order the WGSL declares them. A name added later appends a slot at the end and
 * cannot move the slots before it, but it is not part of the pipeline's declared
 * layout. Texture uniforms follow from `@group(1) @binding(1)` onwards, each
 * followed by its sampler.
 *
 * ## Missing sources
 *
 * A filter that carries only one language throws
 * {@link ShaderFilterBackendError} when it attaches to a backend speaking the
 * other one - before it compiles or allocates anything.
 * @stable
 */
export class ShaderFilter<
  const F extends UniformFields | undefined = undefined,
  const B extends UniformBlockRecord | undefined = undefined,
> extends Filter {
  private readonly _uniforms: Record<string, ShaderFilterUniformValue>;
  private readonly _shader: Shader<F, B>;
  private readonly _bindings: ShaderFilterBindings;
  private readonly _uniformsView: unknown;
  private readonly _uniformBlocksView: unknown;

  private _glslPassRef: WeakRef<ShaderFilterPass> | null = null;
  private _wgslPassRef: WeakRef<ShaderFilterPass> | null = null;
  /**
   * Per-backend pass cache so one filter instance shared across multiple live
   * Applications keeps isolated GL/WebGPU pipelines and buffers per owner.
   * Keyed weakly by backend so destroyed backends and their passes are never pinned.
   */
  private readonly _passesByBackend = new WeakMap<RenderBackend, ShaderFilterPass>();
  private readonly _trackedPasses = new Set<WeakRef<ShaderFilterPass>>();

  private get _glslPass(): ShaderFilterPass | null {
    return this._glslPassRef?.deref() ?? null;
  }

  private get _wgslPass(): ShaderFilterPass | null {
    return this._wgslPassRef?.deref() ?? null;
  }

  public constructor(options: ShaderFilterOptions<F, B>) {
    super();

    const { shader, uniforms, uniformBlocks, textures, ...definition } = options;

    if (uniformBlocks !== undefined && !(shader?.uniformBlockSchema ?? definition.uniformBlockSchema)) {
      throw new Error('ShaderFilter.uniformBlocks requires uniformBlockSchema.');
    }

    if (shader && Object.keys(definition).length > 0) {
      throw new Error('ShaderFilter takes either a shader or an inline definition.');
    }

    this._shader = shader ?? new Shader<F, B>(definition);
    const schema = this._shader.uniformLayout;
    // A typed write reaches the GPU through the block's revision, but a cached
    // or retained representation of the owning node would keep replaying the
    // frame the old value produced unless the block reports the change too.
    const blocks = schema === null ? [] : createUniformBlockData(schema, () => this.invalidate());

    this._uniforms = schema === null ? { ...(uniforms as Record<string, ShaderFilterUniformValue> | undefined) } : {};
    this._bindings = { uniforms: this._uniforms, blocks, textures: { ...textures } };

    if (schema === null) {
      this._uniformsView = this._uniforms;
      this._uniformBlocksView = undefined;
    } else {
      applyInitialBlockValues(blocks, schema.implicit, uniforms, uniformBlocks);
      this._uniformsView = schema.implicit ? blocks[0]!.uniforms : undefined;
      this._uniformBlocksView = schema.implicit ? undefined : uniformBlockRecord(blocks);
    }
  }

  /** The source pair this filter runs, before applying fullscreen defaults. */
  public get shader(): Shader<F, B> {
    return this._shader;
  }

  /**
   * The typed accessors of the declared uniform block, or - on a source without
   * a schema - the current uniform values, for reading.
   *
   * The untyped record is deliberately not writable: a value written straight
   * into it would reach the GPU on the next draw but tell nobody, so a cached or
   * retained representation of the owning node would keep replaying the frame
   * the old value produced. Write through {@link setUniform} / {@link setUniforms}.
   */
  public get uniforms(): ShaderFilterUniformsView<F, B> {
    return this._uniformsView as ShaderFilterUniformsView<F, B>;
  }

  /** The declared named uniform blocks, each owning its own values. */
  public get uniformBlocks(): ShaderFilterBlocksView<B> {
    return this._uniformBlocksView as ShaderFilterBlocksView<B>;
  }

  /** Whether this filter carries a source the given backend can run. */
  public supports(backendType: RenderBackendType): boolean {
    return backendType === RenderBackendType.WebGpu ? this._shader.wgsl !== null : this._shader.glsl !== null;
  }

  /**
   * Set one uniform and notify every node rendering this filter.
   *
   * Only available on a source that declares no uniform schema; a typed filter
   * writes through {@link uniforms} instead.
   */
  public setUniform(name: ShaderFilterRawUniformName<F, B>, value: ShaderFilterUniformValue): this {
    this._assertRawUniforms();
    this._uniforms[name as string] = value;
    this.invalidate();

    return this;
  }

  /** Set several uniforms, notifying once for the batch. */
  public setUniforms(
    values: ShaderFilterRawUniformName<F, B> extends never ? never : Readonly<Record<string, ShaderFilterUniformValue>>,
  ): this {
    this._assertRawUniforms();

    for (const name of Object.keys(values)) {
      // In-bounds: `name` comes from `values`' own keys.
      this._uniforms[name] = values[name]!;
    }

    this.invalidate();

    return this;
  }

  /**
   * Replace a texture declared in `textures`. The passes read the record on
   * every draw, so the next one samples the replacement.
   * @internal
   */
  public _setTexture(name: string, texture: Texture | RenderTexture): void {
    const textures = this._bindings.textures as Record<string, Texture | RenderTexture>;

    if (!Object.prototype.hasOwnProperty.call(textures, name)) {
      throw new Error(`ShaderFilter texture \`${name}\` was not declared in \`textures\`.`);
    }

    textures[name] = texture;
    this.invalidate();
  }

  public apply(backend: RenderBackend, input: RenderTexture, output: RenderTexture, resolution = 1): void {
    this._attach(backend).apply(backend, input, output, resolution);
  }

  public override destroy(): void {
    super.destroy();

    for (const ref of this._trackedPasses) {
      const pass = ref.deref();

      if (pass !== undefined) {
        if (pass === this._glslPass) {
          this._glslPassRef = null;
        } else if (pass === this._wgslPass) {
          this._wgslPassRef = null;
        }

        pass.destroy();
      }
    }

    this._trackedPasses.clear();
    this._glslPassRef = null;
    this._wgslPassRef = null;

    for (const key of Object.keys(this._uniforms)) {
      delete this._uniforms[key];
    }
  }

  /**
   * Bind this filter to `backend`, building its per-language pass on the first
   * attachment and reusing it afterwards.
   *
   * The source check happens HERE rather than inside the pass body: it is the
   * earliest moment the filter knows which language is being asked of it, and it
   * runs before the pass compiles a program or allocates a buffer, so a filter
   * missing the active backend's source fails on attachment instead of leaking
   * half-built GPU state into a draw.
   *
   * A filter carrying both sources may be attached to both backends in turn -
   * each keeps its own pass.
   */
  private _attach(backend: RenderBackend): ShaderFilterPass {
    const existing = this._passesByBackend.get(backend);

    if (existing !== undefined) {
      return existing;
    }

    let pass: ShaderFilterPass;

    if (backend.backendType === RenderBackendType.WebGpu) {
      const wgsl = this._shader._resolveWgsl(filterUniformGroup);

      if (wgsl === null) {
        throw new ShaderFilterBackendError(RenderBackendType.WebGpu, 'wgsl');
      }

      pass = new WebGpuShaderFilterPass(this._shader, wgsl, this._bindings);
      this._wgslPassRef = new WeakRef(pass);
    } else {
      const glsl = this._shader._resolveGlsl(true);

      if (glsl === null) {
        throw new ShaderFilterBackendError(backend.backendType, 'glsl');
      }

      pass = new WebGl2ShaderFilterPass(glsl.vertex!, glsl.fragment, this._bindings, this._shader);
      this._glslPassRef = new WeakRef(pass);
    }

    for (const ref of this._trackedPasses) {
      if (ref.deref() === undefined) {
        this._trackedPasses.delete(ref);
      }
    }

    this._passesByBackend.set(backend, pass);
    this._trackedPasses.add(new WeakRef(pass));

    return pass;
  }

  private _assertRawUniforms(): void {
    if (this._bindings.blocks.length > 0) {
      throw new Error(
        'ShaderFilter.setUniform is not available on a shader source that declares uniforms; write through `filter.uniforms` instead.',
      );
    }
  }
}
