import type { SpatialEnvironment } from '#lighting/3d/SpatialEnvironment';
import { Matrix4 } from '#math/Matrix4';
import { writeSpatialPixelViewport } from '#rendering/3d/rendering/spatialViewport';
import type { SpatialIllumination, SpatialIlluminationCapture } from '#rendering/3d/SpatialIllumination';
import type { SpatialShader } from '#rendering/3d/SpatialShader';
import type { SpatialRenderView } from '#rendering/3d/spatialTypes';
import { ShaderFilter } from '#rendering/filters/ShaderFilter';
import { MultiRenderTarget } from '#rendering/MultiRenderTarget';
import { RenderTexture } from '#rendering/texture/RenderTexture';
import { ScaleModes, TextureFormat } from '#rendering/types';
import { WebGl2Backend } from '#rendering/webgl2/WebGl2Backend';
import type { WebGpuBackend } from '#rendering/webgpu/WebGpuBackend';

import { createSurfaceCaptureShader } from './createSurfaceCaptureShader';
import { LightingComposite } from './LightingComposite';
import { createScreenSpaceLightingShader, type screenSpaceLightingUniforms } from './screenSpaceLightingShaders';

/** Selects a low, balanced or high sampling budget for lighting calculated from the rendered view. */
export type ScreenSpaceLightingQuality = 'low' | 'balanced' | 'high';
/** Visibility bitmask is experimental: cheaper per pixel than ray-march but not quality-equivalent to it. */
export type ScreenSpaceLightingTechnique = 'ray-march' | 'visibility-bitmask';

/** Controls screen-space lighting cost and appearance through resolution scale, sampling technique, radius and intensity. */
export interface ScreenSpaceLightingOptions {
  readonly enabled?: boolean;
  readonly quality?: ScreenSpaceLightingQuality;
  /**
   * Defaults to ray-march. Visibility bitmask is experimental: individual receivers can deviate by about 20%
   * from the one-bounce reference, and small or grazing emitters may still be missed at low quality.
   */
  readonly technique?: ScreenSpaceLightingTechnique;
  /** Internal width and height relative to the actual destination pixels, in [0.25, 1]. */
  readonly resolutionScale?: number;
  /** Maximum transport distance in world units. Defaults to 3. */
  readonly radius?: number;
  /** Finite surface thickness in world units. Defaults to 0.15. */
  readonly thickness?: number;
  /** Diffuse indirect multiplier. Defaults to 1. */
  readonly intensity?: number;
  /** Occlusion applied only to hemisphere ambient, in [0, 1]. Defaults to 0.6. */
  readonly ambientOcclusion?: number;
}

/** Reports output and lighting resolutions and the ray and step budgets used for screen-space lighting. */
export interface ScreenSpaceLightingMetrics {
  outputWidth: number;
  outputHeight: number;
  lightingWidth: number;
  lightingHeight: number;
  /** Cosine hemisphere directions, or zero for the experimental bitmask estimator. */
  rayCount: number;
  /** Angular slices, or zero for the selected ray estimator. */
  sliceCount: number;
  /** Maximum samples per ray or per signed bitmask slice. */
  maxSteps: number;
  capturePasses: number;
  gatherPasses: number;
  compositionPasses: number;
  /** Logical texture storage including the capture depth; excludes native shader/driver metadata. */
  textureBytes: number;
  frames: number;
}

const qualitySamples = {
  low: { rays: 12, slices: 4, raySteps: 32, maskSteps: 64 },
  balanced: { rays: 24, slices: 6, raySteps: 64, maskSteps: 128 },
  high: { rays: 64, slices: 8, raySteps: 128, maskSteps: 256 },
} as const;

/**
 * Optional, stateless screen-space diffuse illumination and ambient occlusion.
 * Borrows native material surfaces and the existing shadow map; never traces offscreen or hidden geometry.
 * Uses a cleared single-sample view. Views that load existing depth use direct lighting.
 * Use an HDR target to retain emission above one.
 */
export class ScreenSpaceLighting implements SpatialIllumination, SpatialIlluminationCapture {
  public readonly metrics: ScreenSpaceLightingMetrics = {
    outputWidth: 0,
    outputHeight: 0,
    lightingWidth: 0,
    lightingHeight: 0,
    rayCount: 0,
    sliceCount: 0,
    maxSteps: 0,
    capturePasses: 0,
    gatherPasses: 0,
    compositionPasses: 0,
    textureBytes: 0,
    frames: 0,
  };

  private _enabled = true;
  private _quality: ScreenSpaceLightingQuality = 'balanced';
  private _technique: ScreenSpaceLightingTechnique = 'ray-march';
  private _resolutionScale = 0.5;
  private _radius = 3;
  private _thickness = 0.15;
  private _intensity = 1;
  private _ambientOcclusion = 0.6;
  private _version = 1;
  private _destroyed = false;
  private _target: MultiRenderTarget | null = null;
  private _indirect: RenderTexture | null = null;
  private _shader: SpatialShader | null = null;
  private readonly _captureVariants = new Map<SpatialShader, { capture: SpatialShader; release: () => void }>();
  private readonly _filters = new Map<ScreenSpaceLightingTechnique, ShaderFilter<typeof screenSpaceLightingUniforms>>();
  private readonly _composite = new LightingComposite();
  private readonly _compositionTextures: RenderTexture[] = [];
  private readonly _inverse = new Matrix4();
  private readonly _uniforms = new Float32Array(64);
  private readonly _pixelViewport = { x: 0, y: 0, width: 1, height: 1 };
  private readonly _values = {
    inverseViewProjection: this._uniforms.subarray(0, 16),
    viewProjection: this._uniforms.subarray(16, 32),
    eye: this._uniforms.subarray(32, 36),
    forward: this._uniforms.subarray(36, 40),
    viewport: this._uniforms.subarray(40, 44),
    sampling: this._uniforms.subarray(44, 48),
    ambientSky: this._uniforms.subarray(48, 52),
    ambientGround: this._uniforms.subarray(52, 56),
    fog: this._uniforms.subarray(56, 60),
    lighting: this._uniforms.subarray(60, 64),
  };

  public constructor(options: ScreenSpaceLightingOptions = {}) {
    this.enabled = options.enabled ?? true;
    this.quality = options.quality ?? 'balanced';
    this.technique = options.technique ?? 'ray-march';
    this.resolutionScale = options.resolutionScale ?? 0.5;
    this.radius = options.radius ?? 3;
    this.thickness = options.thickness ?? 0.15;
    this.intensity = options.intensity ?? 1;
    this.ambientOcclusion = options.ambientOcclusion ?? 0.6;
  }

  public get destroyed(): boolean {
    return this._destroyed;
  }

  public get version(): number {
    return this._version;
  }

  public get enabled(): boolean {
    return this._enabled;
  }

  public set enabled(value: boolean) {
    this._assertAlive();
    this._enabled = value;
    this._version++;
  }

  public get quality(): ScreenSpaceLightingQuality {
    return this._quality;
  }

  public set quality(value: ScreenSpaceLightingQuality) {
    this._assertAlive();

    if (!Object.hasOwn(qualitySamples, value)) {
      throw new RangeError('Unknown screen-space lighting quality.');
    }

    this._quality = value;
    this._version++;
  }

  public get technique(): ScreenSpaceLightingTechnique {
    return this._technique;
  }

  public set technique(value: ScreenSpaceLightingTechnique) {
    this._assertAlive();

    if (!['ray-march', 'visibility-bitmask'].includes(value)) {
      throw new RangeError('Unknown screen-space lighting technique.');
    }

    this._technique = value;
    this._version++;
  }

  public get resolutionScale(): number {
    return this._resolutionScale;
  }

  public set resolutionScale(value: number) {
    this._setFinite(value, 0.25, 1, 'Lighting resolution scale must be in [0.25, 1].');
    this._resolutionScale = value;
  }

  public get radius(): number {
    return this._radius;
  }

  public set radius(value: number) {
    this._setFinite(value, 0.0001, 60000, 'Lighting radius must be positive and at most 60000 world units.');
    this._radius = value;
  }

  public get thickness(): number {
    return this._thickness;
  }

  public set thickness(value: number) {
    this._setFinite(value, 0.0001, 60000, 'Lighting thickness must be positive and finite.');
    this._thickness = value;
  }

  public get intensity(): number {
    return this._intensity;
  }

  public set intensity(value: number) {
    this._setFinite(value, 0, 60000, 'Indirect intensity must be finite and nonnegative.');
    this._intensity = value;
  }

  public get ambientOcclusion(): number {
    return this._ambientOcclusion;
  }

  public set ambientOcclusion(value: number) {
    this._setFinite(value, 0, 1, 'Ambient occlusion must be in [0, 1].');
    this._ambientOcclusion = value;
  }

  /** Lighting-owned surfaces: normal/linear depth, diffuse response, direct diffuse/emission, native shaded color. */
  public get target(): MultiRenderTarget {
    this._assertAlive();

    if (this._target === null) {
      throw new Error('Screen-space surfaces are available after the first enabled render.');
    }

    return this._target;
  }

  public get shader(): SpatialShader {
    this._assertAlive();
    this._shader ??= createSurfaceCaptureShader();

    return this._shader;
  }

  /** @internal Reuse the material's vertex deformation and alpha contract in the surface pass. */
  public shaderFor(shader: SpatialShader): SpatialShader {
    this._assertAlive();
    let variant = this._captureVariants.get(shader);

    if (variant === undefined) {
      if (shader.destroyed) {
        throw new Error('Spatial illumination requires a live material shader.');
      }

      const capture = createSurfaceCaptureShader(shader);
      const release = shader.onDestroy.subscribe(() => {
        this._captureVariants.delete(shader);
        capture.destroy();
      });
      variant = { capture, release };
      this._captureVariants.set(shader, variant);
    }

    return variant.capture;
  }

  /** Reconstructed incident diffuse RGB and ambient visibility in alpha, before surface response. */
  public get indirectTexture(): RenderTexture | null {
    return this._indirect;
  }

  public prepare(
    backend: WebGl2Backend | WebGpuBackend,
    view: SpatialRenderView,
    destination: RenderTexture,
    environment: SpatialEnvironment,
    clear = view.clear,
  ): SpatialIlluminationCapture | null {
    this._assertAlive();
    this.metrics.capturePasses = this.metrics.gatherPasses = this.metrics.compositionPasses = 0;

    // The separate surface capture cannot test against depth retained from earlier draws.
    if (!this._enabled || clear === null) {
      return null;
    }

    if (destination.sampleCount !== 1) {
      throw new RangeError('ScreenSpaceLighting requires a single-sample spatial target.');
    }

    if (backend.maxColorAttachments < 4 || !backend.supportsColorFormat(TextureFormat.Rgba16F)) {
      throw new Error('ScreenSpaceLighting requires four color attachments and RGBA16F render targets.');
    }

    if (view.camera.far > 60000 || this._thickness > this._radius || this._radius > view.camera.far) {
      throw new RangeError('Lighting requires thickness <= radius <= camera far <= 60000 world units.');
    }

    this._resize(destination.width, destination.height);
    this._packUniforms(backend, view, destination, environment);
    this.metrics.capturePasses = 1;

    return this;
  }

  public compose(backend: WebGl2Backend | WebGpuBackend, _view: SpatialRenderView, destination: RenderTexture): void {
    this._assertAlive();
    const target = this.target;
    let filter = this._filters.get(this._technique);

    if (filter === undefined) {
      const bitmask = this._technique === 'visibility-bitmask';
      filter = new ShaderFilter({
        shader: createScreenSpaceLightingShader(bitmask),
        textures: { uRadiance: target.attachment(2), uDiffuse: target.attachment(1) },
      });
      this._filters.set(this._technique, filter);
    }

    const values = this._values;
    filter.uniforms.inverseViewProjection.set(values.inverseViewProjection);
    filter.uniforms.viewProjection.set(values.viewProjection);
    filter.uniforms.eye.set(values.eye[0]!, values.eye[1]!, values.eye[2]!, values.eye[3]!);
    filter.uniforms.forward.set(values.forward[0]!, values.forward[1]!, values.forward[2]!, values.forward[3]!);
    filter.uniforms.viewport.set(values.viewport[0]!, values.viewport[1]!, values.viewport[2]!, values.viewport[3]!);
    filter.uniforms.sampling.set(values.sampling[0]!, values.sampling[1]!, values.sampling[2]!, values.sampling[3]!);
    filter.uniforms.ambientSky.set(values.ambientSky[0]!, values.ambientSky[1]!, values.ambientSky[2]!, values.ambientSky[3]!);
    filter.uniforms.ambientGround.set(
      values.ambientGround[0]!,
      values.ambientGround[1]!,
      values.ambientGround[2]!,
      values.ambientGround[3]!,
    );
    filter.uniforms.fog.set(values.fog[0]!, values.fog[1]!, values.fog[2]!, values.fog[3]!);
    filter.uniforms.lighting.set(values.lighting[0]!, values.lighting[1]!, values.lighting[2]!, values.lighting[3]!);
    filter.apply(backend, target.attachment(0), this._indirect!);
    this.metrics.gatherPasses = 1;
    this._composite.apply(backend, destination, this._compositionTextures, this._uniforms);
    this.metrics.compositionPasses = 1;
    this.metrics.frames++;
  }

  public destroy(): void {
    if (this._destroyed) {
      return;
    }

    this._destroyed = true;
    this._composite.destroy();

    for (const filter of this._filters.values()) {
      filter.destroy();
    }

    this._filters.clear();

    for (const { capture, release } of this._captureVariants.values()) {
      release();
      capture.destroy();
    }

    this._captureVariants.clear();
    this._shader?.destroy();
    this._target?.destroy();
    this._indirect?.destroy();
    this._target = null;
    this._indirect = null;
    this._shader = null;
    this._compositionTextures.length = 0;
    this.metrics.textureBytes = 0;
  }

  private _resize(width: number, height: number): void {
    if (this._target === null) {
      this._target = new MultiRenderTarget(width, height, {
        formats: [TextureFormat.Rgba16F, TextureFormat.Rgba16F, TextureFormat.Rgba16F, TextureFormat.Rgba16F],
        depth: 'attachment',
        scaleMode: ScaleModes.Nearest,
        colorSpace: 'none',
      });
    } else if (this._target.width !== width || this._target.height !== height) {
      this._target.resize(width, height);
    }

    const lightingWidth = Math.max(1, Math.round(width * this._resolutionScale));
    const lightingHeight = Math.max(1, Math.round(height * this._resolutionScale));

    if (this._indirect === null) {
      this._indirect = new RenderTexture(lightingWidth, lightingHeight, {
        format: TextureFormat.Rgba16F,
        scaleMode: ScaleModes.Nearest,
        colorSpace: 'none',
      });
      this._compositionTextures.push(this._target.attachment(0), this._target.attachment(1), this._indirect, this._target.attachment(3));
    } else if (this._indirect.width !== lightingWidth || this._indirect.height !== lightingHeight) {
      this._indirect.setSize(lightingWidth, lightingHeight);
    }

    const metrics = this.metrics;
    metrics.outputWidth = width;
    metrics.outputHeight = height;
    metrics.lightingWidth = lightingWidth;
    metrics.lightingHeight = lightingHeight;
    metrics.textureBytes = width * height * 36 + lightingWidth * lightingHeight * 8;
  }

  private _packUniforms(
    backend: WebGl2Backend | WebGpuBackend,
    view: SpatialRenderView,
    target: RenderTexture,
    environment: SpatialEnvironment,
  ): void {
    const camera = view.camera;
    const world = camera.getWorldMatrix().elements;
    const data = this._uniforms;
    data.set(this._inverse.copy(camera.viewProjectionMatrix).invert().elements, 0);
    data.set(camera.viewProjectionMatrix.elements, 16);
    data[32] = world[12]!;
    data[33] = world[13]!;
    data[34] = world[14]!;
    data[35] = backend instanceof WebGl2Backend ? -1 : 0;
    data[36] = camera.forward.x;
    data[37] = camera.forward.y;
    data[38] = camera.forward.z;
    writeSpatialPixelViewport(this._pixelViewport, view.viewport, target.width, target.height);
    const viewport = this._pixelViewport;
    data[40] = viewport.x / target.width;
    data[41] = (backend instanceof WebGl2Backend ? target.height - viewport.y - viewport.height : viewport.y) / target.height;
    data[42] = viewport.width / target.width;
    data[43] = viewport.height / target.height;
    const samples = qualitySamples[this._quality];
    data[44] = this._radius;
    data[45] = this._thickness;
    data[46] = this._technique === 'visibility-bitmask' ? samples.slices : samples.rays;
    data[47] = this._technique === 'visibility-bitmask' ? samples.maskSteps : samples.raySteps;
    this.metrics.rayCount = this._technique === 'visibility-bitmask' ? 0 : data[46];
    this.metrics.sliceCount = this._technique === 'visibility-bitmask' ? data[46] : 0;
    this.metrics.maxSteps = data[47]!;

    for (let index = 0; index < 3; index++) {
      data[48 + index] = environment.skyAmbient[index]! * environment.ambientIntensity;
      data[52 + index] = environment.groundAmbient[index]! * environment.ambientIntensity;
    }

    data[56] = environment.fogStart;
    data[57] = environment.fogEnd;
    data[58] = environment.fogDensity;
    data[60] = this._intensity;
    data[61] = this._ambientOcclusion;
  }

  private _setFinite(value: number, minimum: number, maximum: number, message: string): void {
    this._assertAlive();

    if (!Number.isFinite(value) || value < minimum || value > maximum) {
      throw new RangeError(message);
    }

    this._version++;
  }

  private _assertAlive(): void {
    if (this._destroyed) {
      throw new Error('ScreenSpaceLighting has been destroyed.');
    }
  }
}
