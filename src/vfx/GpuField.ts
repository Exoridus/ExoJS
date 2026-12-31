import { Color } from '#core/Color';
import type { Vector } from '#math/Vector';
import type { RenderBackend } from '#rendering/RenderBackend';
import type { RenderPassCoordinatorHost } from '#rendering/pass/RenderPassCoordinator';
import { type RenderPassDescriptor, StencilAttachmentMode } from '#rendering/pass/RenderPassDescriptor';
import type { WebGl2Backend } from '#rendering/webgl2/WebGl2Backend';
import type { WebGpuBackend } from '#rendering/webgpu/WebGpuBackend';
import { RenderError } from '#rendering/RenderError';
import { RenderTexture } from '#rendering/texture/RenderTexture';
import { ScaleModes, TextureFormat, WrapModes } from '#rendering/types';
import { RenderBackendType } from '#rendering/RenderBackendType';

import { isVfxBackendAvailable } from './backendAvailability';

/** Top-left origin and extent in the field's camera-independent domain. */
export interface GpuFieldBounds {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** A centered sample, or packed face velocities described by the producing solver. */
export type GpuFieldLayout = 'center' | 'staggered';

/** Numeric units of the stored samples; never a color-space conversion. */
export type GpuFieldUnits = 'scalar' | 'domain-per-second' | 'domain';

/** Construction options for {@link GpuField}. */
export interface GpuFieldOptions {
  /** Simulation texels on the x axis, an integer from 1 through 1024. */
  readonly width: number;
  /** Simulation texels on the y axis, an integer from 1 through 1024. */
  readonly height: number;
  /** Camera-independent domain. Defaults to `(0, 0, width, height)`. Copied. */
  readonly bounds?: GpuFieldBounds;
  /** Where each texel's samples live. Defaults to `'center'`. */
  readonly layout?: GpuFieldLayout;
  /** Sample units. Defaults to `'scalar'`. */
  readonly units?: GpuFieldUnits;
  /** Descriptive RGBA channel names; copying them does not configure shader decoding. */
  readonly channels?: readonly [string, string, string, string];
}

/**
 * An owned pair of signed, linear numeric RGBA16F render textures.
 *
 * Call {@link prepare} before sampling or writing, draw into {@link writeTexture},
 * then {@link swap} to publish it. The field identity is stable; its borrowed
 * {@link texture} rotates. Resolve that getter for every consuming pass rather
 * than retaining a previous frame's surface. No operation reads pixels back.
 *
 * Domain coordinates have a top-left origin and positive y down. Storage follows
 * the native render-target orientation: {@link orientation} is -1 on WebGL2 and
 * +1 on WebGPU. A domain UV maps to storage UV as `(u, .5 + (v-.5)*orientation)`.
 * Packed staggered fields additionally require their producer's channel offsets.
 *
 * The first backend to prepare the resource owns its device history. Sharing
 * across cameras on that backend is supported; sharing across backends is an
 * error. Context/device loss, {@link reset}, {@link resize} and domain changes
 * invalidate all history. The next preparation clears both surfaces to zero.
 * Camera motion alone does not reset a field fixed in world coordinates.
 */
export class GpuField {
  public readonly layout: GpuFieldLayout;
  public readonly units: GpuFieldUnits;
  public readonly channels: readonly [string, string, string, string];

  private readonly _surfaces: readonly [RenderTexture, RenderTexture];
  private readonly _clearPasses: readonly [RenderPassDescriptor, RenderPassDescriptor];
  private readonly _emptyPass = (): void => {
    // The child pass's load operation clears its attachment.
  };
  private readonly _onLost = (): void => {
    this._unavailable = true;
    this._invalidate();
  };
  private readonly _onRestored = (): void => {
    this._unavailable = false;
  };

  private _bounds: GpuFieldBounds;
  private _backend: RenderBackend | null = null;
  private _readIndex: 0 | 1 = 0;
  private _revision = 0;
  private _generation = 0;
  private _needsReset = true;
  private _unavailable = false;
  private _destroyed = false;

  public constructor(options: GpuFieldOptions) {
    validateExtent(options.width, options.height);
    this._bounds = copyBounds(options.bounds ?? { x: 0, y: 0, width: options.width, height: options.height });
    const { layout = 'center', units = 'scalar', channels = ['r', 'g', 'b', 'a'] } = options;

    if (!supportedLayouts.includes(layout) || !supportedUnits.includes(units)) {
      throw new RangeError('GpuField layout must be center or staggered; units must be scalar, domain or domain-per-second.');
    }

    this.layout = layout;
    this.units = units;
    this.channels = copyChannels(channels);

    const textureOptions = {
      format: TextureFormat.Rgba16F,
      scaleMode: ScaleModes.Nearest,
      wrapMode: WrapModes.ClampToEdge,
      premultiplyAlpha: false,
      generateMipMap: false,
    } as const;

    this._surfaces = [
      new RenderTexture(options.width, options.height, textureOptions),
      new RenderTexture(options.width, options.height, textureOptions),
    ];
    this._clearPasses = this._surfaces.map(target => ({
      target,
      view: target.view,
      load: 'clear',
      clearColor: Color.transparentBlack,
      stencil: StencilAttachmentMode.None,
    })) as unknown as readonly [RenderPassDescriptor, RenderPassDescriptor];
  }

  /** Current published read surface. Borrowed; never resize or destroy it. */
  public get texture(): RenderTexture {
    this._assertLive();

    return this._surfaces[this._readIndex];
  }

  /** Next write surface; distinct from {@link texture}. Borrowed. @advanced */
  public get writeTexture(): RenderTexture {
    this._assertLive();

    return this._surfaces[this._readIndex === 0 ? 1 : 0];
  }

  public get width(): number {
    return this._surfaces[0].width;
  }

  public get height(): number {
    return this._surfaces[0].height;
  }

  /** Domain metadata is immutable. Use {@link setBounds} to replace it and reset history. */
  public get bounds(): GpuFieldBounds {
    return this._bounds;
  }

  public get format(): TextureFormat.Rgba16F {
    return TextureFormat.Rgba16F;
  }

  /** Publication counter; advances on swap and history invalidation, not GPU completion. */
  public get revision(): number {
    return this._revision;
  }

  /** History epoch; changes on reset, resize, domain change and device/context loss. */
  public get generation(): number {
    return this._generation;
  }

  /** Whether both surfaces have been initialized for the current history epoch. */
  public get ready(): boolean {
    return !this._destroyed && !this._needsReset;
  }

  public get destroyed(): boolean {
    return this._destroyed;
  }

  /** Logical texture storage only: two surfaces, four channels, two bytes per channel. */
  public get memoryBytes(): number {
    return this.width * this.height * 16;
  }

  /** Native storage y direction relative to the top-left domain; prepare first. */
  public get orientation(): 1 | -1 {
    this._assertLive();

    if (this._backend === null) {
      throw new Error('GpuField.prepare() must establish a backend before reading its orientation.');
    }

    return this._backend.backendType === RenderBackendType.WebGl2 ? -1 : 1;
  }

  /**
   * Bind one backend, validate its numeric attachment support, and initialize
   * pending history. Steady-state calls neither allocate nor clear.
   */
  public prepare(backend: RenderBackend): void {
    this._assertLive();

    if (this._backend !== null && this._backend !== backend) {
      throw new Error('GpuField cannot share device history across rendering backends.');
    }

    if (this._unavailable || !isVfxBackendAvailable(backend)) {
      throw new RenderError({
        code: 'validation',
        backendType: backend.backendType,
        resource: 'GpuField',
        message: 'GPU field history is unavailable while its rendering backend recovers.',
      });
    }

    if (!this._needsReset) {
      return;
    }

    const capabilities = backend.getColorFormatCapabilities(TextureFormat.Rgba16F);

    if (!capabilities.renderable || !capabilities.blendable) {
      throw new RenderError({
        code: 'unsupported-format',
        backendType: backend.backendType,
        resource: 'GpuField',
        message: 'GPU fields require renderable and blendable RGBA16F attachments; this backend does not support them.',
      });
    }

    if (this.width > backend.maxTextureSize || this.height > backend.maxTextureSize) {
      throw new RenderError({
        code: 'unsupported-format',
        backendType: backend.backendType,
        resource: 'GpuField',
        message: 'GPU field dimensions exceed the active backend texture limit.',
      });
    }

    if (this._backend === null) {
      this._backend = backend;
      this._listen(true);
    }

    const coordinator = (backend as RenderBackend & Partial<RenderPassCoordinatorHost>).passCoordinator;

    for (const descriptor of this._clearPasses) {
      if (coordinator !== undefined) {
        coordinator.withChildPass(descriptor, this._emptyPass);
      } else {
        const previousTarget = backend.renderTarget;
        const previousView = backend.view;

        try {
          backend.setRenderTarget(descriptor.target);
          backend.setView(descriptor.view);
          backend.clear(Color.transparentBlack);
        } finally {
          backend.setRenderTarget(previousTarget);
          backend.setView(previousView);
        }
      }
    }

    this._needsReset = false;
  }

  /** Publish the completed write surface. The producer owns pass ordering. @advanced */
  public swap(): void {
    this._assertLive();

    if (this._needsReset) {
      throw new Error('GpuField.prepare() must initialize history before a write is published.');
    }

    this._readIndex = this._readIndex === 0 ? 1 : 0;
    this._revision++;
  }

  /** Discard history. Supplying the owning backend clears immediately; otherwise prepare clears next. */
  public reset(backend?: RenderBackend): void {
    this._assertLive();

    if (backend !== undefined && this._backend !== null && backend !== this._backend) {
      throw new Error('GpuField cannot reset history through a different rendering backend.');
    }

    this._invalidate();

    if (backend !== undefined) {
      this.prepare(backend);
    }
  }

  /** Change simulation texels without changing the domain extent; discards history. */
  public resize(width: number, height: number): void {
    this._assertLive();
    validateExtent(width, height);

    if (width === this.width && height === this.height) {
      return;
    }

    for (const texture of this._surfaces) {
      texture.setSize(width, height);
    }

    this._invalidate();
  }

  /** Replace the domain mapping. Existing data cannot be silently reinterpreted, so history resets. */
  public setBounds(bounds: GpuFieldBounds): void {
    this._assertLive();
    const previous = this._bounds;

    if (previous.x === bounds.x && previous.y === bounds.y && previous.width === bounds.width && previous.height === bounds.height) {
      return;
    }

    this._bounds = copyBounds(bounds);
    this._invalidate();
  }

  /** Convert a domain point into top-left UVs, without clamping or applying storage orientation. */
  public toUv(x: number, y: number, output: Vector): Vector {
    const bounds = this._bounds;

    return output.set((x - bounds.x) / bounds.width, (y - bounds.y) / bounds.height);
  }

  /** Release both surfaces and lifecycle listeners. Borrowed consumers never call this. */
  public destroy(): void {
    if (this._destroyed) {
      return;
    }

    this._destroyed = true;
    this._listen(false);
    this._backend = null;
    this._generation++;
    this._revision++;

    try {
      this._surfaces[0].destroy();
    } finally {
      this._surfaces[1].destroy();
    }
  }

  private _invalidate(): void {
    this._readIndex = 0;
    this._needsReset = true;
    this._generation++;
    this._revision++;
  }

  private _listen(add: boolean): void {
    const backend = this._backend;

    if (backend === null) {
      return;
    }

    const lost =
      backend.backendType === RenderBackendType.WebGl2 ? (backend as WebGl2Backend).onContextLost : (backend as WebGpuBackend).onDeviceLost;
    const restored =
      backend.backendType === RenderBackendType.WebGl2
        ? (backend as WebGl2Backend).onContextRestored
        : (backend as WebGpuBackend).onDeviceRestored;

    if (add) {
      lost.add(this._onLost);
      restored.add(this._onRestored);
    } else {
      lost.remove(this._onLost);
      restored.remove(this._onRestored);
    }
  }

  private _assertLive(): void {
    if (this._destroyed || this._surfaces[0].destroyed || this._surfaces[1].destroyed) {
      throw new Error('GpuField history has been destroyed and cannot be sampled or written.');
    }
  }
}

const supportedLayouts: readonly string[] = ['center', 'staggered'];
const supportedUnits: readonly string[] = ['scalar', 'domain', 'domain-per-second'];

const copyChannels = (channels: unknown): readonly [string, string, string, string] => {
  if (
    !Array.isArray(channels) ||
    channels.length !== 4 ||
    typeof channels[0] !== 'string' ||
    typeof channels[1] !== 'string' ||
    typeof channels[2] !== 'string' ||
    typeof channels[3] !== 'string'
  ) {
    throw new RangeError('GpuField channels must contain exactly four strings in RGBA order.');
  }

  return Object.freeze([channels[0], channels[1], channels[2], channels[3]]);
};

const validateExtent = (width: number, height: number): void => {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || width > 1024 || height > 1024) {
    throw new RangeError('GpuField dimensions must be integers between 1 and 1024.');
  }
};

const copyBounds = (bounds: GpuFieldBounds): GpuFieldBounds => {
  if (
    !Number.isFinite(Math.fround(bounds.x)) ||
    !Number.isFinite(Math.fround(bounds.y)) ||
    !Number.isFinite(Math.fround(bounds.width)) ||
    !Number.isFinite(Math.fround(bounds.height)) ||
    Math.fround(bounds.width) <= 0 ||
    Math.fround(bounds.height) <= 0
  ) {
    throw new RangeError('GpuField bounds require finite float32 coordinates and positive float32 extents.');
  }

  return Object.freeze({ x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height });
};
