import { Color } from '#core/Color';
import { Matrix } from '#math/Matrix';
import type { Rectangle } from '#math/Rectangle';
import { BlendModes, ScaleModes, TextureFormat } from '#rendering/types';
import { CallbackRenderPass } from '#rendering/CallbackRenderPass';
import { DataTexture } from '#rendering/texture/DataTexture';
import type { Filter } from '#rendering/filters/Filter';
import { FilterPass } from '#rendering/FilterPass';
import { Geometry } from '#rendering/geometry/Geometry';
import { INSTANCE_TRANSFORM_GLSL, INSTANCE_TRANSFORM_WGSL } from '#rendering/shader/instanceContract';
import { MeshMaterial } from '#rendering/material/MeshMaterial';
import type { PassContext } from '#rendering/PassContext';
import { RenderBatch } from '#rendering/RenderBatch';
import { RenderTexture } from '#rendering/texture/RenderTexture';
import { Shader } from '#rendering/shader/Shader';
import { Texture } from '#rendering/texture/Texture';
import { UniformType } from '#rendering/uniforms/UniformType';
import { View } from '#rendering/View';

import type { DensityMedium } from '#lighting/2d/DensityMedium';
import type { FieldEmission, FieldEmissionDraw } from '#lighting/2d/FieldEmission';
import type { LightingDebugView, LightingQuality } from '#lighting/2d/Lighting';
import type { LightingHost } from '#lighting/2d/LightingHost';
import type { Light } from '#lighting/2d/lights/Light';
import { lightFalloff, lightHalfLength, lightHeight } from '#lighting/2d/lights/reach';
import { SpotLight } from '#lighting/2d/lights/SpotLight';
import { DirectionalLight } from '#lighting/2d/lights/DirectionalLight';
import { assertNumericNormalTexture, normalGreenSign } from '#lighting/2d/normals/NormalSource';
import type { NormalSurface } from '#lighting/2d/normals/NormalSurface';
import type { OccluderField } from '#lighting/2d/occluders/OccluderField';
import type { OccluderDrawable } from '#lighting/2d/occluders/OccluderSource';
import { buildShadowRow, buildSunShadowRow, shadowRowStride, shadowRowTexels } from '#lighting/2d/occluders/shadowMap';
import { collectAlphaMasks, destroyAlphaMaskBatches, drawAlphaMasks } from './alphaMask';
import { pickDebugTexture, releaseDestroyedBatches } from './backendHelpers';
import { fieldGrid } from './fieldGrid';
import type { LightingBackend } from './LightingBackend';
import { type LightQuadMaterial, LightQuads } from './lightQuads';
import {
  acquireNormalBatch,
  acquireNormalBatchGroup,
  destroyNormalBatchGroup,
  type NormalBatches,
  type NormalBatchGroup,
  releaseUnusedNormalBatches,
} from './normalBatches';
import lightCompositeFragment from '#lighting/2d/backends/shaders/light-composite.frag';
import lightCompositeVertex from '#lighting/2d/backends/shaders/light-composite.vert';
import lightCompositeWgsl from '#lighting/2d/backends/shaders/light-composite.wgsl';
import occluderDebugFragment from '#lighting/2d/backends/shaders/occluder-debug.frag';
import occluderDebugVertex from '#lighting/2d/backends/shaders/occluder-debug.vert';
import occluderDebugWgsl from '#lighting/2d/backends/shaders/occluder-debug.wgsl';
import occluderMaskFragment from '#lighting/2d/backends/shaders/occluder-mask.frag';
import occluderMaskVertex from '#lighting/2d/backends/shaders/occluder-mask.vert';
import occluderMaskWgsl from '#lighting/2d/backends/shaders/occluder-mask.wgsl';
import sunQuadFragment from '#lighting/2d/backends/shaders/sun-quad.frag';
import sunQuadVertex from '#lighting/2d/backends/shaders/sun-quad.vert';
import sunQuadWgsl from '#lighting/2d/backends/shaders/sun-quad.wgsl';
import { marchedDepthLowScale, ShadowMarchFiller } from './shadowMarch';
import {
  activeSunCount,
  claimShadowRow,
  claimSunShadowRow,
  removeStaleShadowRows,
  ShadowGeometryRevision,
  type ShadowRowState,
  sunShadowRange,
  type SunShadowRowState,
} from './shadowRows';

/**
 * The composite that multiplies the frame by the light: one instanced quad,
 * told the debug exposure and nothing else.
 * @internal
 */
export const lightCompositeShader = new Shader({
  uniformSchema: { u_exposure: UniformType.Float },
  glsl: { vertex: `#version 300 es\n${INSTANCE_TRANSFORM_GLSL}\n${lightCompositeVertex}`, fragment: lightCompositeFragment },
  wgsl: `${INSTANCE_TRANSFORM_WGSL}\n${lightCompositeWgsl}`,
});

export { lightQuadUniforms } from './lightQuads';

/** Reconstruction of a directional depth when the rows are marched into half floats. @internal */
export const sunQuadUniforms = { u_shadowDepthLowScale: UniformType.Float } as const;

/** Directional light program, composed exactly as both native backends compile it. @internal */
export const sunQuadShader = new Shader({
  uniformSchema: sunQuadUniforms,
  glsl: { vertex: `#version 300 es\n${INSTANCE_TRANSFORM_GLSL}\n${sunQuadVertex}`, fragment: sunQuadFragment },
  wgsl: `${INSTANCE_TRANSFORM_WGSL}\n${sunQuadWgsl}`,
});

/** Cone cosine that no direction can fail, which is how a point light says "no cone". */
const noCone = -1;
/** Shadow row a light without occluders in reach carries: the shader reads it as "nothing blocks". */
const noShadow = -1;
/**
 * Where along its half-length a finite line traces each of its shadow rows,
 * stratified over the segment. `light-quad` derives the same offsets from the
 * row index, so the two must change together.
 */
const lineShadowSamples = [-0.75, -0.25, 0.25, 0.75] as const;
/** The single row of any light that emits from a point, traced from its centre. */
const pointShadowSample = [0] as const;
const shadowSamples = (half: number): readonly number[] => (half > 0 ? lineShadowSamples : pointShadowSample);
/** Width of a debug occluder line, in world pixels. */
const debugLineWidth = 2;

const scratchPosition = { x: 0, y: 0 };
const scratchDirection = { x: 0, y: 0 };
const scratchInstance = { a_light: [noCone, noCone, 1, 0], a_shadow: [noShadow, 0], a_surface: [1, 0, 1, 0] };
const scratchSurface = { a_frame: [0, 0, 1, 1], a_basis: [1, 0, 0, 1] };
const scratchSun = { a_box: [0, 0, 1, 1], a_sun: [1, 0, 1, noShadow], a_range: [0, 1, 0, 1], a_beam: [1, 0] };
const scratchLinearAmbient = new Float32Array(4);

/** Unit quad in `-1..1`, which is the light's own space: distance from its centre in radii. */
const unitQuad = (): Geometry =>
  new Geometry({
    attributes: [{ name: 'a_position', size: 2, type: 'f32', normalized: false, offset: 0 }],
    stride: 8,
    vertexData: new Float32Array([-1, -1, 1, -1, 1, 1, -1, 1]),
    indices: new Uint16Array([0, 1, 2, 0, 2, 3]),
  });

/** Screen quad carrying its own texture coordinates, for the composite. */
const screenQuad = (): Geometry =>
  new Geometry({
    attributes: [
      { name: 'a_position', size: 2, type: 'f32', normalized: false, offset: 0 },
      { name: 'a_texcoord', size: 2, type: 'f32', normalized: false, offset: 8 },
    ],
    stride: 16,
    vertexData: new Float32Array([0, 0, 0, 0, 1, 0, 1, 0, 1, 1, 1, 1, 0, 1, 0, 1]),
    indices: new Uint16Array([0, 1, 2, 0, 2, 3]),
  });

/** Unit quad in `0..1`, which an instance transform maps onto a drawable's own box. */
const boxQuad = (): Geometry =>
  new Geometry({
    attributes: [{ name: 'a_position', size: 2, type: 'f32', normalized: false, offset: 0 }],
    stride: 8,
    vertexData: new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]),
    indices: new Uint16Array([0, 1, 2, 0, 2, 3]),
  });

/** Quad along `+x` and centred on `y`, which an instance transform maps onto one segment. */
const segmentQuad = (): Geometry =>
  new Geometry({
    attributes: [{ name: 'a_position', size: 2, type: 'f32', normalized: false, offset: 0 }],
    stride: 8,
    vertexData: new Float32Array([0, -0.5, 1, -0.5, 1, 0.5, 0, 0.5]),
    indices: new Uint16Array([0, 1, 2, 0, 2, 3]),
  });

/**
 * Which filler writes the shadow rows: the CPU segment walk, the GPU
 * march over the occluder mask, or the renderer's own choice.
 * @internal
 */
export type ShadowFillerOption = 'auto' | 'cpu' | 'gpu';

/** Construction options for every renderer that lights the application's frame. */
export interface FrameLightingBackendOptions {
  /** Borrowed direct-light extinction field, consumed by the lightmap path only. */
  readonly densityMedium?: DensityMedium | undefined;
  /** Borrowed emitting field, drawn into the light target by the lightmap path only. */
  readonly fieldEmission?: FieldEmission | undefined;
  /** The host whose frame is lit. The backend installs its passes in `app.framePasses`. */
  readonly app: LightingHost;
  /**
   * Texels per logical unit of the light target. Light is low-frequency, so
   * half resolution is hard to tell apart and costs a quarter of the fill.
   */
  readonly resolution: number;
  /** Angular bins for local lights, or linear strips for directional lights. */
  readonly shadowResolution: number;
  /** How far beyond the view the mask and the geometry a ray walks reach, as a fraction of the view per side. */
  readonly fieldMargin: number;
  /**
   * Filters over the composited frame, in order. Empty installs no pass and
   * allocates no intermediate; a non-empty chain makes the composite write an
   * off-screen target the filters read.
   */
  readonly post: readonly Filter[];
}

/**
 * Accumulates every light into a target of its own, then multiplies the drawn
 * frame by it.
 *
 * The trade against the forward renderer is the one that matters for a lit
 * scene: light no longer costs a loop iteration per fragment per light, so
 * there is no light cap, and the accumulated field is a texture a shadow term
 * can be folded into. Normal mapping comes from a prepass over the registered
 * surfaces instead of from the sprite stage, because the frame it multiplies is
 * already flat.
 *
 * Local lights batch by cookie texture: one instanced draw per distinct
 * cookie, and directional lights draw in a batch of their own. The instance
 * transform carries position, radius and cone rotation, the tint carries
 * colour, and three instance attributes carry the cone, the intensity, the
 * segment half-length, the light's row in the shadow map, its softness, and
 * the falloff radius, height and axis the surface-normal term reads. The quad is
 * the light's bounding square, so a light costs the fill of its own radius
 * rather than of the screen.
 *
 * # Accumulation
 *
 * The light target is `rgba16f` wherever one can be rendered into, so two
 * lights overlapping reach past `1.0` instead of saturating to white, and a
 * filter over the composite has something above the clipping point to read.
 * Where the format is unavailable - WebGL2 without `EXT_color_buffer_float` -
 * it falls back to `rgba8` and says so through {@link hdr}.
 *
 * # Shadows
 *
 * Each light gets one row of a shadow map: the distance to the nearest
 * occluder along every angular bin around it, computed on the CPU from the
 * occluder field and uploaded as one texture. The light shader reverses the
 * fragment's own direction into a bin and compares. Nothing about it is a
 * second draw, which is the point - a shadow pass per light would break the
 * batch the renderer exists for.
 * @internal
 */
export abstract class FrameLightingBackend implements LightingBackend {
  public readonly castsShadows = true;
  public readonly hdr: boolean;

  protected readonly _app: LightingHost;
  readonly #resolution: number;
  readonly #shadowResolution: number;
  readonly #fieldMargin: number;
  /**
   * The view the mask is drawn through and the transport tables are collected
   * over: the camera's own, widened by the margin. What reads them maps a
   * world position through this view's transform, so a turned camera turns
   * them with it.
   */
  protected readonly _fieldView = new View(0, 0, 1, 1);
  readonly #maskMaterial: MeshMaterial;
  readonly #compositeGeometry: Geometry = screenQuad();
  readonly #lightGeometry: Geometry = unitQuad();
  readonly #normalGeometry: Geometry = boxQuad();
  readonly #debugGeometry: Geometry = segmentQuad();
  /**
   * One batch per cookie texture, with the shared opaque white standing in for
   * "no cookie". A cookie is a texture and a texture is a material binding, so
   * lights shining through different patterns cannot share a draw - but lights
   * sharing one still do, and the uncookied majority stays in a single batch
   * however many of them there are.
   */
  readonly #lightBatches = new Map<Texture, RenderBatch>();
  /**
   * The directional lights, in a batch of their own. A sun has no radius to
   * normalize by and no falloff to apply, so it shares neither the light quad's
   * geometry nor its shader - but it shares the target, and additive blending
   * does not care which draw arrived first.
   */
  readonly #sunBatch: RenderBatch;
  readonly #sunMaterial: MeshMaterial<typeof sunQuadUniforms>;
  readonly #compositeMaterial: MeshMaterial<{ readonly u_exposure: UniformType.Float }>;
  readonly #debugMaterial: MeshMaterial;
  readonly #compositeBatch: RenderBatch;
  readonly #debugBatch: RenderBatch;
  /**
   * The occluder mask: this frame's blocking edges rasterised at the light
   * field's own resolution and size, so a fragment's position in one is its
   * position in the other.
   *
   * Parked at one texel and switched off unless something reads it - the
   * `mask` debug view, the shadow march, or the cascade chain - and a pass
   * that runs for nobody is the defect `post` shipped with once already.
   */
  protected readonly _maskTarget: RenderTexture;
  readonly #maskBatch: RenderBatch;
  readonly #maskPass: CallbackRenderPass;
  /**
   * The drawables this frame's sources handed over, held from `publish` until
   * the mask pass draws them. Copied out of the field rather than read through
   * it, because the field is the system's and is refilled without asking.
   */
  readonly #maskDrawables: OccluderDrawable[] = [];
  /** Source-alpha casters use their own threshold before any mask blending. */
  readonly #alphaMaskBatches = new Map<Texture | RenderTexture, RenderBatch>();
  readonly #normalTarget: RenderTexture;
  /** One material per texture pair, with a batch for each contiguous draw run. */
  readonly #normalBatches: NormalBatches = new Map();
  readonly #normalDrawOrder: RenderBatch[] = [];
  readonly #inactiveNormalBatches = new Set<NormalBatchGroup>();
  readonly #normalPass: CallbackRenderPass;
  readonly #lightPass: CallbackRenderPass;
  readonly #compositePass: CallbackRenderPass;
  readonly #debugPass: CallbackRenderPass;
  readonly #transform = new Matrix();
  readonly #tint = Color.white.clone();
  protected readonly _target: RenderTexture;
  /** The composite's destination while `post` has filters, and `null` otherwise. */
  readonly #shaded: RenderTexture | null;
  readonly #postPass: FilterPass | null;
  protected readonly _ambient: Color = Color.black.clone();
  /**
   * What `#lightPass` actually clears to - kept separate from {@link _ambient}
   * because the two need different decodes. `_target` is never `rgba8srgb`
   * (see its own doc), so the generic sRGB-target clear decode in the backend
   * never fires for it; the accumulation itself is linear, so this field carries
   * `_ambient` pre-decoded to linear light instead - the same conversion
   * {@link ForwardBackend}'s own ambient packing applies, just through the
   * `Color`-typed clear API a render pass takes rather than a numeric buffer,
   * which is why it goes through a byte (quantized) rather than the exact float
   * `ForwardBackend` writes.
   * {@link _ambient} itself stays a plain copy of what `publish()` was given -
   * the cascades decode it their own way, and decoding it twice here would be
   * wrong for them.
   */
  readonly #ambientClear: Color = Color.black.clone();
  #shadowMap: DataTexture<TextureFormat.Rgba32F>;
  readonly #shadowRowViews: Float32Array[] = [];
  readonly #lightQuads = new LightQuads();
  readonly #densityMedium: DensityMedium | undefined;
  readonly #emission: FieldEmissionDraw | null;
  /**
   * The directional lights' rows, in a texture of their own. A sun's row is
   * linear where a point light's is polar, so the two are numbered per texture
   * rather than by one counter across both.
   */
  #sunShadowMap: DataTexture<TextureFormat.R32F>;
  /** Built only where a float render target exists; `null` pins the renderer to the CPU filler. */
  readonly #filler: ShadowMarchFiller | null;
  /** Allocated only when a GPU-filled directional shadow is requested. */
  #sunFiller: ShadowMarchFiller | null = null;
  #fillerRequest: ShadowFillerOption = 'auto';
  /** What each light's rows were last built from, one entry per emitter sample. */
  readonly #shadowRows = new Map<Light, ShadowRowState[]>();
  readonly #sunShadowRows = new Map<Light, SunShadowRowState>();
  readonly #shadowGeometry = new ShadowGeometryRevision();
  #shadowEpoch = 0;
  #shadowClearance = 0.25;
  #shadowRowsRebuilt = 0;
  #firstDirtyRow = Infinity;
  #lastDirtyRow = -1;
  #shadowBytesUploaded = 0;
  #walkMaskEnabled = true;
  #compositeScale = 0;
  protected _activeCount = 0;
  #surfaceCount = 0;
  #debug: LightingDebugView = null;
  #debugExposure = 1;
  #attached = false;

  protected constructor(options: FrameLightingBackendOptions) {
    this.#densityMedium = options.densityMedium;
    this.#emission = options.fieldEmission?._createDraw() ?? null;
    this._app = options.app;
    this.#resolution = options.resolution;
    this.#shadowResolution = options.shadowResolution;
    this.#fieldMargin = options.fieldMargin;
    this.hdr = options.app.rendering.supportsColorFormat(TextureFormat.Rgba16F);
    // Half-float is filterable and blendable in WebGL2 and WebGPU alike, so the
    // only thing the format changes is the ceiling. It is not the default for a
    // render target, though, and a float target would otherwise point-sample -
    // which on a half-resolution light field is visible as blocky falloff.
    this._target = new RenderTexture(1, 1, {
      format: this.hdr ? TextureFormat.Rgba16F : TextureFormat.Rgba8,
      scaleMode: ScaleModes.Linear,
    });
    this.#shadowMap = new DataTexture({ width: this.#shadowResolution * shadowRowTexels, height: 1, format: TextureFormat.Rgba32F });
    this.#sunShadowMap = new DataTexture({ width: this.#shadowResolution, height: 1, format: TextureFormat.R32F });

    // Declaration order is the group(2) binding order on WebGPU: the shadow
    // rows at bindings 1/2 and the normal prepass at 3/4, matching
    // `sun-quad.wgsl`.
    const sunTextures = { u_shadow: this.#sunShadowMap, u_normal: transparentTexture() };
    this.#sunMaterial =
      options.densityMedium?._createSunMaterial(sunQuadShader, sunTextures) ??
      new MeshMaterial({ shader: sunQuadShader, textures: sunTextures, blendMode: BlendModes.Additive });

    this.#compositeMaterial = new MeshMaterial({
      shader: lightCompositeShader,
      textures: { u_frame: this._app.frameTexture, u_light: this._target },
      blendMode: BlendModes.Normal,
    });
    // A uniform starts at zero, and this one multiplies the whole composite.
    this.#compositeMaterial.uniforms.u_exposure.set(this.#debugExposure);

    this.#debugMaterial = new MeshMaterial({
      shader: new Shader({
        glsl: { vertex: `#version 300 es\n${INSTANCE_TRANSFORM_GLSL}\n${occluderDebugVertex}`, fragment: occluderDebugFragment },
        wgsl: `${INSTANCE_TRANSFORM_WGSL}\n${occluderDebugWgsl}`,
      }),
      blendMode: BlendModes.Normal,
    });

    this.#maskMaterial = new MeshMaterial({
      shader: new Shader({
        glsl: { vertex: `#version 300 es\n${INSTANCE_TRANSFORM_GLSL}\n${occluderMaskVertex}`, fragment: occluderMaskFragment },
        wgsl: `${INSTANCE_TRANSFORM_WGSL}\n${occluderMaskWgsl}`,
      }),
      blendMode: BlendModes.Normal,
    });

    this.#sunBatch = new RenderBatch(this.#lightGeometry, this.#sunMaterial, {
      instanceAttributes: [
        { name: 'a_box', format: 'float32x4' },
        { name: 'a_sun', format: 'float32x4' },
        { name: 'a_range', format: 'float32x4' },
        { name: 'a_beam', format: 'float32x2' },
      ],
    });
    this.#compositeBatch = new RenderBatch(this.#compositeGeometry, this.#compositeMaterial);
    this.#debugBatch = new RenderBatch(this.#debugGeometry, this.#debugMaterial);
    // The same geometry as the debug overlay, with a material of its own: an
    // edge in the mask is two texels wide with its coverage fading across them,
    // which is what a reader takes back as the edge's place within a texel.
    // The overlay draws the same edge as a solid line over the frame.
    this.#maskBatch = new RenderBatch(this.#debugGeometry, this.#maskMaterial);

    // Stock passes rather than passes of our own: the light field is a draw
    // into a target the engine redirects for us, and the composite and the
    // debug overlay are draws into whatever the frame slot has active.
    // The ambient clear belongs to the pass rather than to a `pass.clear()`
    // inside it: a clear issued from within an open pass is a draw on WebGL2
    // and nothing at all on WebGPU, where a load operation is fixed when the
    // pass begins. The colour is read at execute time, so a scene that fades
    // from day to night just mutates it.
    // Sized with the light target and only while something describes a surface:
    // a lightmap scene that registers none never pays for the attachment. The
    // clear is transparent black because alpha is coverage here - zero means
    // "nothing described a surface", and the rgb under it is never read.
    this._maskTarget = new RenderTexture(1, 1);
    this.#maskPass = new CallbackRenderPass(pass => this._drawMask(pass), {
      target: this._maskTarget,
      clear: Color.transparentBlack,
      label: 'lighting:occluder-mask',
      enabled: false,
    });
    // Built here rather than on demand so its pass can sit between the mask and
    // the accumulation in the frame slot: the pipeline appends, and a filler
    // switched on later would otherwise march after the light field read it.
    this.#filler = this.hdr ? new ShadowMarchFiller(this._maskTarget, this.#shadowResolution) : null;
    this.#normalTarget = new RenderTexture(1, 1);
    this.#normalPass = new CallbackRenderPass(pass => this._drawNormals(pass), {
      target: this.#normalTarget,
      clear: Color.transparentBlack,
      label: 'lighting:normals',
      enabled: false,
    });
    this.#lightPass = new CallbackRenderPass(pass => this._drawLights(pass), {
      target: this._target,
      clear: this.#ambientClear,
      label: 'lighting:accumulate',
    });
    // A filter reads a texture, so a chain needs the shaded frame to land in
    // one. It carries the light target's format rather than the frame's: the
    // whole reason to filter here instead of on a node is to see the light the
    // system produced, and an `rgba8` intermediate would clip it away again
    // between the composite and the first filter.
    this.#shaded =
      options.post.length === 0 ? null : new RenderTexture(1, 1, { format: this._target.format, scaleMode: ScaleModes.Linear });
    this.#compositePass = new CallbackRenderPass(pass => this._drawComposite(pass), {
      label: 'lighting:composite',
      ...(this.#shaded !== null && { target: this.#shaded, clear: Color.transparentBlack }),
    });
    this.#postPass = this.#shaded === null ? null : new FilterPass(this.#shaded, options.post, { label: 'lighting:post' });
    this.#debugPass = new CallbackRenderPass(pass => this._drawOccluders(pass), { label: 'lighting:occluder-debug' });
  }

  /**
   * Take this renderer's place in the frame.
   *
   * The passes are appended as one contiguous run, in the order they execute:
   * a walk's passes sit between the mask and the accumulation. Called by the
   * owning system once the renderer is fully built - never from a constructor,
   * where a subclass has no fields yet - and only while the frame it would
   * shade is the one on screen.
   */
  public attach(): void {
    if (this.#attached) {
      return;
    }

    this.#attached = true;
    this._syncMask();
    this._app.framePasses.addPass(this.#maskPass);
    this._attachMaskReaders();

    if (this.#filler !== null) {
      this._app.framePasses.addPass(this.#filler.pass);
    }

    if (this.#sunFiller !== null) {
      this._app.framePasses.addPass(this.#sunFiller.pass);
    }

    // The radiance gather reads the normals while it builds the light field, so
    // the prepass has to be ahead of the cascades; the quads read them in the
    // light pass, after the field passes.
    if (this._cascading) {
      this._app.framePasses.addPass(this.#normalPass);
    }

    this._attachFieldPasses();

    if (!this._cascading) {
      this._app.framePasses.addPass(this.#normalPass);
    }

    this._app.framePasses.addPass(this.#lightPass).addPass(this.#compositePass);

    if (this.#postPass !== null) {
      this._app.framePasses.addPass(this.#postPass);
    }

    // Last, so the silhouettes stay legible over whatever the chain did to the
    // frame: a debug overlay a bloom has smeared explains nothing.
    this._app.framePasses.addPass(this.#debugPass);
    this._app.onResize.add(this.#onResize);
  }

  /** Leave the frame, keeping every pass and target for the next {@link attach}. */
  public detach(): void {
    if (!this.#attached) {
      return;
    }

    this.#attached = false;
    this._app.onResize.remove(this.#onResize);
    this._detachOwnPasses();

    for (const pass of [
      this.#maskPass,
      this.#filler?.pass,
      this.#sunFiller?.pass,
      this.#normalPass,
      this.#lightPass,
      this.#compositePass,
      this.#postPass,
      this.#debugPass,
    ]) {
      if (pass) {
        this._app.framePasses.removePass(pass);
      }
    }
  }

  /* eslint-disable @typescript-eslint/no-empty-function -- these are the seams a renderer that walks the scene fills in; the one that lays quads down has nothing to put in any of them. */

  /** Passes that read the occluder mask, installed straight after it is drawn. */
  protected _attachMaskReaders(): void {}

  /** Passes that fill the light field before the accumulation would have. */
  protected _attachFieldPasses(): void {}

  /** Take those passes out of the frame again, keeping them for the next attach. */
  protected _detachOwnPasses(): void {}

  /** Release what the walk owns, once the renderer has left the frame for good. */
  protected _destroyOwnResources(): void {}

  /* eslint-enable @typescript-eslint/no-empty-function */

  /**
   * Whether this renderer fills the light field by walking the scene rather
   * than by laying one quad down per light.
   *
   * The frame is composed the same way either way, so this is what the shared
   * parts branch on: which passes run, whether the prepass is worth drawing,
   * and whether an outline has to be rasterised as well as tabulated.
   */
  protected abstract readonly _cascading: boolean;

  public get quality(): LightingQuality {
    return this._cascading ? 'radiance' : 'lightmap';
  }

  /**
   * Both of this renderer's modes shade against the prepass: the light quads
   * measure each light's direction against it, and the radiance gather weights
   * the finest cascade's four directions by it.
   */
  public readonly readsSurfaces = true;

  public get activeLightCount(): number {
    return this._activeCount;
  }

  /** Shadow rows rebuilt by the last publish. @internal */
  public get shadowRowsRebuilt(): number {
    return this.#shadowRowsRebuilt;
  }

  /** Shadow-atlas bytes marked for upload by the last publish. @internal */
  public get shadowBytesUploaded(): number {
    return this.#shadowBytesUploaded;
  }

  public get debugExposure(): number {
    return this.#debugExposure;
  }

  public set debugExposure(exposure: number) {
    this.#debugExposure = Math.max(0, exposure);
    this.#compositeMaterial.uniforms.u_exposure.set(this.#debugExposure);
  }

  public get debug(): LightingDebugView {
    return this.#debug;
  }

  public set debug(view: LightingDebugView) {
    if (this.#debug === view) {
      return;
    }

    this.#debug = view;
    // Showing an intermediate is multiplying a white frame by it, so the debug
    // views swap the composite's two inputs rather than carrying a second
    // shader that would have to be kept in step with the first.
    const intermediate = view === 'light' || view === 'normals' || view === 'mask';

    this._syncMask();
    this.#compositeMaterial.setTexture('u_frame', intermediate ? whiteTexture() : this._app.frameTexture);
    this.#compositeMaterial.setTexture('u_light', this._debugTexture(view));
  }

  private _debugTexture(view: LightingDebugView): RenderTexture | Texture {
    return pickDebugTexture(view, this.#normalPass.enabled ? this.#normalTarget : transparentTexture(), this._maskTarget, this._target);
  }

  /** The accumulated light, for a debug view that wants to show it. @internal */
  public get lightTexture(): RenderTexture {
    return this._target;
  }

  /** What the last {@link publish} actually clears {@link lightTexture} to - see {@link #ambientClear}. @internal */
  public get ambientClear(): Color {
    return this.#ambientClear;
  }

  /**
   * This frame's occluders as coverage, for what walks them: the block level
   * reduced from it and the transport walk that reads both. Holds nothing
   * unless {@link rasterisesOccluders} does.
   * @internal
   */
  public get maskTexture(): RenderTexture {
    return this._maskTarget;
  }

  /**
   * The filler actually writing the shadow rows, which is what a caller
   * reads back after asking for one: `'gpu'` needs a float render target, and
   * where there is none the request resolves to `'cpu'` rather than failing.
   *
   * `'auto'` is `'cpu'`. The march covers only what the occluder mask holds -
   * the camera's view and margin - so it stays opt-in until its picture is on the record
   * against the segment walk's.
   * @internal
   */
  public get shadowFiller(): 'cpu' | 'gpu' {
    return this.#fillerRequest === 'gpu' && this.#filler !== null ? 'gpu' : 'cpu';
  }

  public set shadowFiller(filler: ShadowFillerOption) {
    if (this.#fillerRequest === filler) {
      return;
    }

    this.#fillerRequest = filler;
    this.#shadowRows.clear();
    this.#sunShadowRows.clear();
    this._syncMask();
    this._bindSunShadows();

    for (const batch of this.#lightBatches.values()) {
      this._bindShadows(batch.material as LightQuadMaterial);
    }
  }

  /**
   * Only what reads the occluder mask can take a drawable instead of its
   * outline: the shadow march, and the cascades that trace the same field.
   */
  public get rasterisesOccluders(): boolean {
    return this._cascading || this.shadowFiller === 'gpu';
  }

  /**
   * The field's own bounds wherever the renderer rasterises occluders or
   * needs upstream sun casters, and the lights' reach otherwise.
   *
   * What the mask holds is what the cascades and the shadow march can see, so
   * that region - the camera's view plus the configured margin - is exactly
   * the set of occluders worth collecting. Bounding it by the lights' radii
   * instead drops a wall that still shadows: radiance carries light past a
   * light's nominal radius, and a pillar just outside it would appear and
   * disappear as a lamp drifts.
   */
  public collectRegion(out: Rectangle, directional = false): boolean {
    if (!this.rasterisesOccluders && !directional) {
      return false;
    }

    // Placed before `publish` gets to it, because the region is asked for
    // first: the field has to describe this frame's camera, not the last.
    this._followCamera();
    this._fieldView.getBounds(out);

    return true;
  }

  public publish(lights: readonly Light[], ambient: Color, occluders: OccluderField, surfaces: readonly NormalSurface[]): void {
    this._writeSurfaces(surfaces);
    this._resize();
    this._followCamera();
    this._ambient.copy(ambient);
    this._writeAmbientClear(ambient);

    let marching: boolean;

    try {
      marching = !this._cascading && this._writeLights(lights, occluders);
    } catch (error) {
      // A claim can precede both the row write and the atlas commit.
      this.#shadowRows.clear();
      this.#sunShadowRows.clear();

      throw error;
    }

    this._publishSources(lights);
    this._writeWalk(lights, occluders);
    this._writeMask(occluders);
    this._writeOccluderDebug(occluders);
    this._updateFields(marching);
  }

  /**
   * Lay out this frame's lights as quads and give each one its shadow row.
   * Answers whether the rows were marched rather than walked, which is what
   * the marcher's own uniforms then have to be pointed at.
   */
  private _writeLights(lights: readonly Light[], occluders: OccluderField): boolean {
    const rowBudget = lights.reduce((rows, light) => rows + shadowSamples(lightHalfLength(light)).length, 0);

    this._growShadowMap(rowBudget);

    this.#lightQuads.update(occluders, this.#lightBatches.values());

    for (const batch of this.#lightBatches.values()) {
      batch.clear();
    }

    const marching = this.shadowFiller === 'gpu';
    // A field of nothing but drawables still casts, but only for the filler
    // that can rasterise one: the segment walk has nothing to walk there.
    const casting = occluders.count > 0 || (marching && occluders.drawableCount > 0);
    const segments = occluders.segments;
    const segmentCount = occluders.count;
    const geometryRevision = casting ? this.#shadowGeometry.update(segments, segmentCount) : this.#shadowGeometry.current;
    const epoch = ++this.#shadowEpoch;

    this.#shadowRowsRebuilt = 0;
    this.#shadowBytesUploaded = 0;

    if (casting && marching) {
      this.#filler!.begin(rowBudget);
    }

    let written = 0;
    let shadowRow = 0;
    let plainBatch: RenderBatch | undefined;

    this.#firstDirtyRow = Infinity;
    this.#lastDirtyRow = -1;

    for (const light of lights) {
      if (!light.enabled || light.intensity <= 0) {
        continue;
      }

      const falloff = lightFalloff(light);

      if (falloff <= 0) {
        continue;
      }

      const half = lightHalfLength(light);
      const radius = falloff + half;

      light.getWorldPosition(scratchPosition);
      light.getWorldDirection(scratchDirection);
      writeCone(scratchInstance.a_light, light);
      scratchInstance.a_light[2] = light.intensity;
      scratchInstance.a_light[3] = half / falloff;

      if (!casting) {
        scratchInstance.a_shadow[0] = noShadow;
      } else {
        scratchInstance.a_shadow[0] = shadowRow;
        shadowRow += this._writeShadowRows(light, shadowRow, half, radius, occluders, epoch, marching);
      }

      scratchInstance.a_shadow[1] = light.softness;
      // What the `N dot L` term needs and the instance transform has already
      // folded away: the radius it normalized the quad by, the height the light
      // sits at, and the axis it rotated the quad onto.
      scratchInstance.a_surface[0] = falloff;
      scratchInstance.a_surface[1] = lightHeight(light);
      scratchInstance.a_surface[2] = scratchDirection.x;
      scratchInstance.a_surface[3] = scratchDirection.y;

      // Position, reach and rotation travel as the instance transform: a unit
      // quad scaled by the falloff radius across the light's axis and by the
      // whole reach along it IS the shape's bounding box, and the fragment
      // stage then measures in radii along that axis without knowing where it
      // is in the world.
      this.#transform.set(
        radius * scratchDirection.x,
        -falloff * scratchDirection.y,
        scratchPosition.x,
        radius * scratchDirection.y,
        falloff * scratchDirection.x,
        scratchPosition.y,
      );
      this.#tint.set(light.color.r, light.color.g, light.color.b, 255);
      const batch = light.cookie === null ? (plainBatch ??= this._lightBatch(whiteTexture())) : this._lightBatch(light.cookie);

      batch.add(this.#transform, this.#tint, scratchInstance);
      written++;
    }

    if (!casting || marching) {
      this.#shadowRows.clear();
    } else {
      removeStaleShadowRows(this.#shadowRows, epoch);
    }

    if (this.#lastDirtyRow >= this.#firstDirtyRow) {
      const rows = this.#lastDirtyRow - this.#firstDirtyRow + 1;

      this.#shadowMap.commitRect(0, this.#firstDirtyRow, this.#shadowResolution * shadowRowTexels, rows);
      this.#shadowBytesUploaded += this.#shadowResolution * rows * shadowRowStride * Float32Array.BYTES_PER_ELEMENT;
    }

    const suns = this._writeSuns(lights, casting, segments, segmentCount, geometryRevision, epoch);

    this._activeCount = written + suns;

    return casting && marching;
  }

  /**
   * Point whatever reads the mask at this frame's camera, once the mask itself
   * has been written: the marcher steps in mask texels, and the cascade chain
   * lays its probes out over what the camera can see.
   */
  private _updateFields(marching: boolean): void {
    const texel = this._maskTexel();

    if (marching) {
      this.#filler!.end(this._fieldView, texel);
      this.#sunFiller?.end(this._fieldView, texel);
    }

    this._updateWalk(texel);
  }

  /* eslint-disable @typescript-eslint/no-empty-function -- as above: the walk's seams, empty for the renderer that has no walk. */

  /**
   * Count this frame's sources, for a renderer that does not lay them out as
   * quads and so never counted them on the way.
   */
  protected _publishSources(_lights: readonly Light[]): void {}

  /** Turn this frame's occluders and lights into whatever the walk reads. */
  protected _writeWalk(_lights: readonly Light[], _occluders: OccluderField): void {}

  /** Lay the walk out over what the camera can see, `texel` being one mask texel in world units. */
  protected _updateWalk(_texel: number): void {}

  /** Let the walk's resources follow the mask, which has just been sized. */
  protected _resizeWalk(): void {}

  /** Tell the walk that the light target it may read back was resized under it. */
  protected _invalidateWalkHistory(): void {}

  /** Switch the walk's passes on or off with the mask's. */
  protected _syncWalk(_cascading: boolean, _rasterMask: boolean): void {}

  /* eslint-enable @typescript-eslint/no-empty-function */

  /**
   * Put the field view where the camera is, this frame: same centre, same
   * turn, the margin's worth wider on every side.
   */
  private _followCamera(): void {
    const view = this._app.rendering.view;
    const scale = 1 + 2 * this.#fieldMargin;

    this._fieldView.center.set(view.center.x, view.center.y);
    this._fieldView.width = view.width * scale;
    this._fieldView.height = view.height * scale;
    this._fieldView.rotation = view.rotation;
  }

  /**
   * Decode `ambient` into {@link #ambientClear}, the value `#lightPass`
   * actually clears to - see that field's own doc for why it differs from
   * {@link _ambient}.
   */
  private _writeAmbientClear(ambient: Color): void {
    ambient.writeLinear(scratchLinearAmbient);
    this.#ambientClear.set(
      scratchLinearAmbient[0]! * 255,
      scratchLinearAmbient[1]! * 255,
      scratchLinearAmbient[2]! * 255,
      scratchLinearAmbient[3],
    );
  }

  /**
   * Give one light the polar rows the shader will sample, one per emitter
   * sample, from whichever filler is active, and answer how many it took. The
   * light's position and axis are the ones the caller has just read into the
   * shared scratch. A finite line's samples see out to the opposite end of the
   * segment plus the falloff, which is `radius + half`.
   */
  private _writeShadowRows(
    light: Light,
    firstRow: number,
    half: number,
    radius: number,
    occluders: OccluderField,
    epoch: number,
    marching: boolean,
  ): number {
    const offsets = shadowSamples(half);
    const reach = radius + half;
    const axisX = scratchDirection.x;
    const axisY = scratchDirection.y;
    const bins = this.#shadowResolution;
    // Empty while marching: `_writeLights` clears the cache for the GPU filler.
    let states = this.#shadowRows.get(light);

    if (states === undefined && !marching) {
      states = [];
      this.#shadowRows.set(light, states);
    } else if (states !== undefined && states.length > offsets.length) {
      // A line shortened to a point leaves its other samples' rows to the next light.
      states.length = offsets.length;
    }

    for (let sample = 0; sample < offsets.length; sample++) {
      const row = firstRow + sample;
      const x = scratchPosition.x + axisX * half * offsets[sample]!;
      const y = scratchPosition.y + axisY * half * offsets[sample]!;

      if (marching) {
        this.#filler!.write(row, x, y, reach, axisX, axisY);
        this.#shadowRowsRebuilt++;
      } else if (claimShadowRow(states!, sample, row, x, y, axisX, axisY, reach, this.#shadowGeometry, epoch)) {
        const stride = bins * shadowRowStride;
        const view = (this.#shadowRowViews[row] ??= this.#shadowMap.buffer.subarray(row * stride, (row + 1) * stride));

        buildShadowRow(occluders.segments, occluders.count, x, y, axisX, axisY, reach, view, bins, this.#shadowGeometry.blocks);
        this.#shadowRowsRebuilt++;
        this.#firstDirtyRow = Math.min(this.#firstDirtyRow, row);
        this.#lastDirtyRow = row;
      }
    }

    return offsets.length;
  }

  /**
   * Write the directional lights, numbering their rows from zero in a shadow
   * texture of their own.
   *
   * A sun's quad is the camera's own world box and its shadow row is a line of
   * strips across the light rather than a circle of rays around it, because
   * there is no centre to measure angles from. The strips span the same box, so
   * the region the occluder sources were collected for has to cover it and
   * the upstream margin that can shadow it.
   */
  private _writeSuns(
    lights: readonly Light[],
    casting: boolean,
    segments: Float32Array,
    segmentCount: number,
    geometryRevision: number,
    epoch: number,
  ): number {
    this.#sunBatch.clear();

    const marching = this.shadowFiller === 'gpu';
    const rows = casting && marching ? activeSunCount(lights) : 0;

    if (rows > 0 && this.#sunFiller === null) {
      this.#sunFiller = new ShadowMarchFiller(this._maskTarget, this.#shadowResolution, true);

      if (this.#attached) {
        this._app.framePasses.insertPass(this.#sunFiller.pass, this._app.framePasses.indexOf(this.#filler!.pass) + 1);
      }
    }

    if (this.#sunFiller !== null) {
      this.#sunFiller.begin(rows);
      this.#sunFiller.pass.enabled = rows > 0;
    }

    this._bindSunShadows();

    let written = 0;
    let firstDirtyRow = Infinity;
    let lastDirtyRow = -1;

    for (const light of lights) {
      if (!(light instanceof DirectionalLight) || !light.enabled || light.intensity <= 0) {
        continue;
      }

      light.getWorldDirection(scratchDirection);

      const range = sunShadowRange(this._app.rendering.view.getBounds(), scratchDirection);

      if (!casting) {
        scratchSun.a_sun[3] = noShadow;
      } else if (marching) {
        scratchSun.a_sun[3] = written;
        this.#sunFiller!.write(
          written,
          range.alongX * range.depthMin + range.acrossX * range.spanMin,
          range.alongY * range.depthMin + range.acrossY * range.spanMin,
          range.depthSpan,
          range.alongX,
          range.alongY,
          range.spanSize,
        );
        this.#shadowRowsRebuilt++;
      } else {
        scratchSun.a_sun[3] = written;

        if (claimSunShadowRow(this.#sunShadowRows, light, written, range, geometryRevision, epoch)) {
          buildSunShadowRow(
            segments,
            segmentCount,
            range.alongX,
            range.alongY,
            range.acrossX,
            range.acrossY,
            range.spanMin,
            range.spanSize,
            range.depthMin,
            range.depthSpan,
            this.#sunShadowMap.buffer.subarray(written * this.#shadowResolution, (written + 1) * this.#shadowResolution),
            this.#shadowResolution,
          );
          this.#shadowRowsRebuilt++;
          firstDirtyRow = Math.min(firstDirtyRow, written);
          lastDirtyRow = written;
        }
      }

      scratchSun.a_box[0] = range.centerX;
      scratchSun.a_box[1] = range.centerY;
      scratchSun.a_box[2] = range.halfWidth;
      scratchSun.a_box[3] = range.halfHeight;
      scratchSun.a_sun[0] = range.alongX;
      scratchSun.a_sun[1] = range.alongY;
      scratchSun.a_sun[2] = light.elevationSlope;
      scratchSun.a_range[0] = range.spanMin;
      scratchSun.a_range[1] = range.spanSize;
      scratchSun.a_range[2] = range.depthMin;
      scratchSun.a_range[3] = range.depthSpan;
      scratchSun.a_beam[0] = light.intensity;
      scratchSun.a_beam[1] = light.softness;

      this.#transform.set(range.halfWidth, 0, range.centerX, 0, range.halfHeight, range.centerY);
      this.#tint.set(light.color.r, light.color.g, light.color.b, 255);
      this.#sunBatch.add(this.#transform, this.#tint, scratchSun);
      written++;
    }

    if (!casting || marching) {
      this.#sunShadowRows.clear();
    } else {
      removeStaleShadowRows(this.#sunShadowRows, epoch);
    }

    if (lastDirtyRow >= firstDirtyRow) {
      const dirtyRows = lastDirtyRow - firstDirtyRow + 1;

      this.#sunShadowMap.commitRect(0, firstDirtyRow, this.#shadowResolution, dirtyRows);
      this.#shadowBytesUploaded += this.#shadowResolution * dirtyRows * Float32Array.BYTES_PER_ELEMENT;
    }

    return written;
  }

  /** Surfaces the last publish actually wrote - hidden and untextured ones are skipped. */
  public get activeSurfaceCount(): number {
    return this.#surfaceCount;
  }

  /** The prepass normals, for a debug view that wants to show them. @internal */
  public get normalTexture(): RenderTexture {
    return this.#normalTarget;
  }

  public destroy(): void {
    this.detach();
    this._destroyOwnResources();
    this.#filler?.destroy();
    this.#sunFiller?.destroy();
    this.#maskPass.destroy();
    this.#normalPass.destroy();
    this.#lightPass.destroy();
    this.#compositePass.destroy();
    this.#debugPass.destroy();
    // The filters are the caller's; the pass only releases what it allocated.
    this.#postPass?.destroy();

    this.#shaded?.destroy();
    this.#compositeBatch.destroy();
    this.#debugBatch.destroy();
    this.#maskBatch.destroy();
    this.#maskMaterial.destroy();
    this.#compositeMaterial.destroy();
    this.#debugMaterial.destroy();
    this.#lightGeometry.destroy();
    this.#normalGeometry.destroy();
    this.#compositeGeometry.destroy();
    this.#debugGeometry.destroy();

    for (const batch of this.#lightBatches.values()) {
      batch.material?.destroy();
      batch.destroy();
    }

    this.#maskDrawables.length = 0;
    destroyAlphaMaskBatches(this.#alphaMaskBatches);
    this.#lightBatches.clear();
    this.#sunBatch.destroy();
    this.#sunMaterial.destroy();
    this.#emission?.destroy();

    for (const byNormal of this.#normalBatches.values()) {
      for (const group of byNormal.values()) {
        destroyNormalBatchGroup(group);
      }
    }

    this.#normalBatches.clear();
    this.#normalDrawOrder.length = 0;
    this.#inactiveNormalBatches.clear();
    this.#shadowRows.clear();
    this.#sunShadowRows.clear();
    this.#shadowGeometry.clear();
    this.#shadowRowViews.length = 0;
    this.#lightQuads.destroy();
    this.#shadowMap.destroy();
    this.#sunShadowMap.destroy();
    this._maskTarget.destroy();
    this.#normalTarget.destroy();
    this._target.destroy();
    this._activeCount = 0;
    this.#surfaceCount = 0;
  }

  /**
   * Lay every light onto the ambient the pass cleared to.
   *
   * They are drawn through the frame's own view, not the light target's, so
   * the field lines up with the frame it will multiply however the camera has
   * moved.
   */
  private _drawLights(pass: PassContext): void {
    this.#densityMedium?._bind(pass.backend, this.#lightBatches.values(), this.#sunBatch);

    for (const batch of this.#lightBatches.values()) {
      if (batch.count > 0) {
        pass.drawBatch(batch, { view: this._app.rendering.view });
      }
    }

    if (this.#sunBatch.count > 0) {
      pass.drawBatch(this.#sunBatch, { view: this._app.rendering.view });
    }

    this.#emission?.draw(pass, this._app.rendering.view);
  }

  /**
   * The composite spans the surface, so it is drawn in screen space. The
   * frame slot leaves the world view active, which would put a screen-sized
   * quad wherever the camera happens to be looking.
   */
  private _drawComposite(pass: PassContext): void {
    pass.drawBatch(this.#compositeBatch, { view: this._app.rendering.screenView });
  }

  /**
   * Lay every registered surface's normals over the flat field the pass cleared
   * to.
   *
   * Through the frame's own view, like the lights, so the normals line up with
   * the light field that will read them.
   */
  private _drawNormals(pass: PassContext): void {
    for (const batch of this.#normalDrawOrder) {
      pass.drawBatch(batch, { view: this._app.rendering.view });
    }
  }

  /**
   * One instance per registered surface, mapping the unit quad onto the
   * drawable's own box in world space.
   *
   * Batch contiguous surfaces with the same textures. Moving a later surface
   * into an earlier batch would let an intervening surface cover it.
   */
  private _writeSurfaces(surfaces: readonly NormalSurface[]): void {
    this.#inactiveNormalBatches.clear();

    for (const batch of this.#normalDrawOrder) {
      batch.clear();
    }

    this.#normalDrawOrder.length = 0;

    for (const byNormal of this.#normalBatches.values()) {
      for (const group of byNormal.values()) {
        group.used = 0;
      }
    }

    let written = 0;

    for (const { drawable, normals } of surfaces) {
      const albedo = drawable.texture;

      if (albedo === null || albedo.destroyed || normals.texture.destroyed) {
        continue;
      }

      const box = drawable.visible ? drawable.getLocalBounds() : null;

      if (box === null || box.width === 0 || box.height === 0) {
        // Visibility can change every frame. Keep a registered pair's existing
        // material warm, but never allocate a batch just to keep it inactive.
        const existing = this.#normalBatches.get(albedo)?.get(normals.texture);

        if (existing !== undefined) {
          this.#inactiveNormalBatches.add(existing);
        }

        continue;
      }

      const world = drawable.getWorldTransform();
      const frame = drawable.textureFrame;

      // Local 0..1 onto the drawable's box, then the box onto the world: the
      // fragment stage then works in the drawable's own space without knowing
      // where it sits.
      this.#transform.set(
        world.a * box.width,
        world.b * box.height,
        world.a * box.left + world.b * box.top + world.x,
        world.c * box.width,
        world.d * box.height,
        world.c * box.left + world.d * box.top + world.y,
      );

      scratchSurface.a_frame[0] = frame.left / albedo.width;
      scratchSurface.a_frame[1] = frame.top / albedo.height;
      scratchSurface.a_frame[2] = frame.width / albedo.width;
      scratchSurface.a_frame[3] = frame.height / albedo.height;
      // The drawable's own basis, not the composed one: the box scale would
      // survive the shader's normalize either way, but a mirrored box must flip
      // the normal and only the drawable knows whether it is mirrored.
      //
      // The source's channel convention rides in the same columns. The shader
      // builds its local y axis out of `(b, d)` alone, so negating that column
      // is exactly a green-channel flip - and it costs neither an instance
      // attribute nor a second batch for a DirectX map.
      const greenSign = normalGreenSign(normals);

      scratchSurface.a_basis[0] = world.a;
      scratchSurface.a_basis[1] = world.b * greenSign;
      scratchSurface.a_basis[2] = world.c;
      scratchSurface.a_basis[3] = world.d * greenSign;

      assertNumericNormalTexture(normals.texture);
      const group = acquireNormalBatchGroup(this.#normalBatches, albedo, normals.texture);
      let batch = this.#normalDrawOrder.at(-1);

      if (batch?.material !== group.material) {
        batch = acquireNormalBatch(group, this.#normalGeometry);
        this.#normalDrawOrder.push(batch);
      }

      batch.add(this.#transform, Color.white, scratchSurface);
      written++;
    }

    releaseUnusedNormalBatches(this.#normalBatches, this.#inactiveNormalBatches);

    const describes = written > 0;

    if (describes !== this.#normalPass.enabled) {
      this.#normalPass.enabled = describes;

      // An untouched render target holds whatever the driver left there, so the
      // light shader must never read the one-texel placeholder the prepass is
      // parked at. A texture that is zero everywhere reads as "nothing
      // described a surface", which is the term that changes nothing.
      for (const batch of this.#lightBatches.values()) {
        batch.material?.setTexture('u_normal', this._boundNormals());
      }

      this.#sunMaterial.setTexture('u_normal', this._boundNormals());
      this.#compositeMaterial.setTexture('u_light', this._debugTexture(this.#debug));
      this._shadeAgainstNormals(describes ? this.#normalTarget : null);
    }

    this.#surfaceCount = written;
  }

  /**
   * The light batch for one cookie, built on first use and kept for the
   * backend's life. A scene that switches a lamp's cookie back and forth keeps
   * both batches rather than rebuilding a material per frame; an unused one
   * holds a material and an empty instance buffer.
   */
  private _lightBatch(cookie: Texture): RenderBatch {
    const existing = this.#lightBatches.get(cookie);

    if (existing !== undefined) {
      return existing;
    }

    releaseDestroyedBatches(this.#lightBatches);

    const material = this.#lightQuads.createMaterial(this._boundShadows(), this._boundNormals(), cookie, this.#densityMedium);
    this._bindShadows(material);

    const batch = new RenderBatch(this.#lightGeometry, material, {
      instanceAttributes: [
        { name: 'a_light', format: 'float32x4' },
        { name: 'a_shadow', format: 'float32x2' },
        { name: 'a_surface', format: 'float32x4' },
      ],
    });

    this.#lightBatches.set(cookie, batch);

    return batch;
  }

  /** The polar rows the light shader should read: the marched atlas, or the walked ones. */
  private _boundShadows(): DataTexture<TextureFormat.Rgba32F> | RenderTexture {
    return this.shadowFiller === 'gpu' ? this.#filler!.texture : this.#shadowMap;
  }

  /** Point a light material at the bound rows, and at how finely their format stores a distance. */
  private _bindShadows(material: LightQuadMaterial): void {
    material.setTexture('u_shadow', this._boundShadows());
    material.uniforms.u_shadowDepthLowScale.set(this.shadowFiller === 'gpu' ? marchedDepthLowScale : 0);
    material.uniforms.u_shadowClearance.set(this.#shadowClearance);
  }

  private _bindSunShadows(): void {
    const marching = this.shadowFiller === 'gpu' && this.#sunFiller !== null;

    this.#sunMaterial.setTexture('u_shadow', marching ? this.#sunFiller!.texture : this.#sunShadowMap);
    this.#sunMaterial.uniforms.u_shadowDepthLowScale.set(marching ? marchedDepthLowScale : 0);
  }

  /**
   * Keep the mask pass on for whoever reads the mask - the cascades, the debug
   * view, or the march - and off for everyone else, and keep its target sized
   * to match.
   */
  protected _syncMask(): void {
    const marching = this.shadowFiller === 'gpu';
    const cascades = this._cascading;
    const cascadeMask = cascades && this.#walkMaskEnabled;

    this.#maskPass.enabled = cascadeMask || this.#debug === 'mask' || marching;
    // The cascades fill the light target themselves, ambient included, so the
    // quad accumulation has nothing left to do and its clear would undo them.
    this.#lightPass.enabled = !cascades;

    if (this.#filler !== null) {
      this.#filler.pass.enabled = marching;
    }

    if (this.#sunFiller !== null) {
      this.#sunFiller.pass.enabled = marching && !cascades;
    }

    this._syncWalk(cascades, cascadeMask);
    this._resize();
  }

  /** Enable the raster part of a walk only while this frame has raster geometry. */
  protected _setWalkMaskEnabled(enabled: boolean): void {
    if (this.#walkMaskEnabled === enabled) {
      return;
    }

    this.#walkMaskEnabled = enabled;
    this._syncMask();
  }

  /** One mask texel in world units, along whichever axis resolves it worse. */
  protected _maskTexel(): number {
    return Math.max(
      this._fieldView.width / Math.max(1, this._maskTarget.width),
      this._fieldView.height / Math.max(1, this._maskTarget.height),
    );
  }

  /** Hand a walk the prepass while it describes a surface, or take it back with `null`. */
  protected _shadeAgainstNormals(_normals: RenderTexture | null): void {
    // The light quads read the prepass in their own pass and have nothing to bind.
  }

  /** The normal field the light shader should read: the prepass, or nothing at all. */
  private _boundNormals(): Texture | RenderTexture {
    return this.#normalPass.enabled ? this.#normalTarget : transparentTexture();
  }

  /** Rasterise this frame's blocking edges, through the field's own view. */
  private _drawMask(pass: PassContext): void {
    const view = this._fieldView;

    if (this.#maskBatch.count > 0) {
      pass.drawBatch(this.#maskBatch, { view });
    }

    drawAlphaMasks(this.#alphaMaskBatches, pass, view);

    // A drawable blocks light where it is opaque, so what the mask needs from
    // it is the alpha it draws with - which is what drawing it here produces,
    // at its own place, for whatever it happens to be showing this frame.
    for (const drawable of this.#maskDrawables) {
      pass.render(drawable, { view });
    }
  }

  /**
   * One instance per collected segment, a texel wide to either side so no edge
   * can fall between two texels of the mask.
   *
   * The width is a floor rather than a knob. An edge thinner than a texel is an
   * edge a marcher can step over, and a tilemap wall one tile thick is exactly
   * the case that produces: the leak would look like a tuning problem and be a
   * sampling one. The mask material fades the coverage across that width, so
   * the edge itself still sits where the segment is, to a fraction of a texel.
   */
  private _writeMask(occluders: OccluderField): void {
    this.#maskBatch.clear();
    collectAlphaMasks(this.#alphaMaskBatches, this.#normalGeometry, occluders, this.#maskDrawables, this.#maskPass.enabled);

    if (!this.#maskPass.enabled) {
      return;
    }

    const texel = this._maskTexel();
    const segments = occluders.segments;
    // Under the cascades an outline is already in the transport tables,
    // exactly where it runs. Rasterising it here as well would widen it to the
    // two texels this batch draws and make the same wall block twice - so it
    // is drawn only for the readers that have no tables to consult: the light
    // quads, and the march that paints shadow rows out of the mask.
    const rasterises = !this._cascading || this.shadowFiller === 'gpu';
    const count = rasterises ? occluders.count : 0;

    for (let index = 0; index < count; index++) {
      const offset = index * 4;
      const x1 = segments[offset]!;
      const y1 = segments[offset + 1]!;
      const edgeX = segments[offset + 2]! - x1;
      const edgeY = segments[offset + 3]! - y1;
      const length = Math.hypot(edgeX, edgeY);

      if (length === 0) {
        continue;
      }

      const dirX = edgeX / length;
      const dirY = edgeY / length;

      // Lengthened by a texel at each end as well: two edges meeting at a corner
      // would otherwise leave a hole exactly one texel wide at the join.
      this.#transform.set(
        dirX * (length + texel * 2),
        -dirY * texel * 2,
        x1 - dirX * texel,
        dirY * (length + texel * 2),
        dirX * texel * 2,
        y1 - dirY * texel,
      );
      this.#maskBatch.add(this.#transform, Color.white);
    }
  }

  private _drawOccluders(pass: PassContext): void {
    if (this.#debug !== 'occluders' || this.#debugBatch.count === 0) {
      return;
    }

    pass.drawBatch(this.#debugBatch, { view: this._app.rendering.view });
  }

  /** One instance per collected segment, mapping the unit quad onto it. */
  private _writeOccluderDebug(occluders: OccluderField): void {
    this.#debugBatch.clear();

    if (this.#debug !== 'occluders') {
      return;
    }

    const segments = occluders.segments;

    for (let index = 0; index < occluders.count; index++) {
      const offset = index * 4;
      const x1 = segments[offset]!;
      const y1 = segments[offset + 1]!;
      const edgeX = segments[offset + 2]! - x1;
      const edgeY = segments[offset + 3]! - y1;
      const length = Math.hypot(edgeX, edgeY);

      if (length === 0) {
        continue;
      }

      const dirX = edgeX / length;
      const dirY = edgeY / length;

      this.#transform.set(dirX * length, -dirY * debugLineWidth, x1, dirY * length, dirX * debugLineWidth, y1);
      this.#debugBatch.add(this.#transform, debugColor);
    }
  }

  /**
   * One shadow row per emitter sample, numbered in light order, so a finite
   * line takes four consecutive rows. The map only ever grows: a scene that
   * once lit with fifty lights keeps the rows, which is a few hundred kilobytes
   * and saves reallocating whenever a light is toggled.
   */
  private _growShadowMap(needed: number): void {
    const rows = Math.max(1, needed);

    if (this.#shadowMap.height >= rows) {
      return;
    }

    this.#shadowMap.destroy();
    this.#sunShadowMap.destroy();
    this.#shadowRowViews.length = 0;
    this.#shadowRows.clear();
    this.#sunShadowRows.clear();
    this.#shadowMap = new DataTexture({ width: this.#shadowResolution * shadowRowTexels, height: rows, format: TextureFormat.Rgba32F });
    this.#sunShadowMap = new DataTexture({ width: this.#shadowResolution, height: rows, format: TextureFormat.R32F });

    for (const batch of this.#lightBatches.values()) {
      this._bindShadows(batch.material as LightQuadMaterial);
    }

    this._bindSunShadows();
  }

  readonly #onResize = (): void => {
    this._resize();
  };

  /**
   * Keep the light target on the frame's size at this backend's own resolution,
   * and the composite quad on the frame's size in logical units.
   *
   * The composite is one instance that never changes between resizes, so it is
   * written here rather than per frame: `add` copies into the instance buffer,
   * and re-copying an unchanged quad every frame is work the pass does not owe.
   */
  private _resize(): void {
    const logicalWidth = Math.max(1, this._app.width);
    const logicalHeight = Math.max(1, this._app.height);
    const width = Math.max(1, Math.round(logicalWidth * this.#resolution));
    const height = Math.max(1, Math.round(logicalHeight * this.#resolution));
    this.#shadowClearance = this._app.frameTexture.width > width ? 0.75 : 0.25;

    for (const batch of this.#lightBatches.values()) {
      this._bindShadows(batch.material as LightQuadMaterial);
    }

    // Ahead of the guard below, and off the frame rather than off the logical
    // size: what a filter reads has to match the frame texel for texel, and the
    // density it is rasterized at is the application's to decide.
    if (this.#shaded !== null) {
      this.#shaded.setSize(this._app.frameTexture.width, this._app.frameTexture.height);
      // The logical extent, like the frame's own view: the post chain reads the
      // density it runs at from it. The composite draws through the screen view
      // and never uses this one.
      this.#shaded.view.resize(logicalWidth, logicalHeight).setCenter(logicalWidth / 2, logicalHeight / 2);
    }

    // The light shader reads the normals at its own fragment position, so the
    // two targets must agree texel for texel. Held at one texel while nothing
    // describes a surface, which is what keeps the attachment free for a scene
    // that registers none.
    this.#normalTarget.setSize(this.#surfaceCount > 0 ? width : 1, this.#surfaceCount > 0 ? height : 1);
    // At the light field's density over the view and its margin, so a texel of
    // the mask is a texel of the block level reduced from it.
    //
    // Bounded on both axes, at the same aspect: past the bound the fields cost
    // more than the screen can show (see `MAX_FIELD_TEXELS`), and they share
    // the grid, so they are clamped together or not at all.
    const field = fieldGrid(Math.round(width * (1 + 2 * this.#fieldMargin)), Math.round(height * (1 + 2 * this.#fieldMargin)));
    const fieldWidth = field.width;
    const fieldHeight = field.height;

    const keepsMaskGrid = this._cascading || this.#maskPass.enabled;

    this._maskTarget.setSize(keepsMaskGrid ? fieldWidth : 1, keepsMaskGrid ? fieldHeight : 1);
    this._resizeWalk();

    // A debug view of a field-sized intermediate is drawn through a quad the
    // margin's worth larger than the screen, so what shows is the view's own
    // part of it, where the frame's pixels are, rather than the whole field
    // shrunk to fit.
    const scale = this.#debug === 'mask' ? 1 + 2 * this.#fieldMargin : 1;

    if (
      this._target.width === width &&
      this._target.height === height &&
      this.#compositeBatch.count > 0 &&
      this.#compositeScale === scale
    ) {
      return;
    }

    this._target.setSize(width, height);
    // A resized target holds nothing the bounce can read back as last frame's
    // light, whatever the driver left in it.
    this._invalidateWalkHistory();
    this.#compositeScale = scale;
    this.#compositeBatch.clear();
    this.#compositeBatch.add(
      this.#transform.set(
        logicalWidth * scale,
        0,
        (logicalWidth * (1 - scale)) / 2,
        0,
        logicalHeight * scale,
        (logicalHeight * (1 - scale)) / 2,
      ),
      Color.white,
    );
  }
}

/** Colour the `occluders` debug view draws collected silhouettes in. */
const debugColor = new Color(255, 96, 160);

const writeCone = (target: number[], light: Light): void => {
  if (!(light instanceof SpotLight)) {
    target[0] = noCone;
    target[1] = noCone;

    return;
  }

  const outer = Math.cos((Math.max(0, Math.min(90, light.angle)) * Math.PI) / 180);
  // The inner edge sits where the fade begins, so a cone softness of 0 collapses
  // the two and the shader's smoothstep degenerates to a hard edge on its own.
  const inner = Math.cos((Math.max(0, Math.min(90, light.angle * (1 - clamp01(light.coneSoftness)))) * Math.PI) / 180);

  target[0] = outer;
  target[1] = inner;
};

const clamp01 = (value: number): number => Math.min(1, Math.max(0, value));

/**
 * The shared opaque white the debug view multiplies instead of the frame. One
 * texel, created on first use and never destroyed: it outlives any one system
 * and costs four bytes.
 */
let white: Texture | null = null;

const whiteTexture = (): Texture => (white ??= Texture.fromColor(Color.white, 1));

/** The shared empty normal field, on the same terms: one texel, zero coverage. */
let transparent: Texture | null = null;

const transparentTexture = (): Texture => (transparent ??= Texture.fromColor(Color.transparentBlack, 1));
