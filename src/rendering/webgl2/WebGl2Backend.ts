/*
 * eslint-disable-next-line is not enough for `max-lines`: the rule reports the
 * file, not a line. This backend is one cohesive GL surface that grew past the
 * limit with instanced-draw support, and splitting it would scatter tightly
 * coupled GL state across modules. Known deviation, candidate for extraction.
 */
/* eslint-disable max-lines */
import type { Application } from '#core/Application';
import type { CanvasAlphaMode, RenderingApplicationOptions } from '#core/application/ApplicationOptions';
import { Capabilities } from '#core/Capabilities';
import { Color } from '#core/Color';
import { Signal } from '#core/Signal';
import { Matrix } from '#math/Matrix';
import type { Rectangle } from '#math/Rectangle';
import { Vector } from '#math/Vector';
import { getWebGl2Context, type RenderSurface } from '#platform/RenderSurface';
import { assertLiveRenderTarget, assertLiveTexture } from '#rendering/assertLiveResource';
import type { BackendRenderPass } from '#rendering/BackendRenderPass';
import type { Drawable } from '#rendering/Drawable';
import type { Geometry } from '#rendering/geometry/Geometry';
import { dataTextureBytesPerPixel, estimateTextureBytes, GpuResourceAccountant } from '#rendering/GpuResourceAccountant';
import type { GpuResourceAccounting } from '#rendering/GpuResourceAccounting';
import type { GpuTimer } from '#rendering/GpuTimer';
import { attachmentBlendModesDiffer } from '#rendering/material/MeshMaterial';
import { defaultPipelineState, type PipelineState } from '#rendering/material/pipelineState';
import type { Mesh } from '#rendering/mesh/Mesh';
import {
  assertBatchSingleAttachment,
  assertDrawsAllAttachments,
  assertPerAttachmentBlendSupported,
  assertSingleAttachmentCompose,
} from '#rendering/multiAttachmentGuard';
import { isMultiAttachmentTarget, MultiRenderTarget } from '#rendering/MultiRenderTarget';
import { createPixelArray, type PixelArray, type PixelDataType } from '#rendering/pixelPayload';
import type { PixelReadback } from '#rendering/PixelReadback';
import type { PersistentSlotBundle } from '#rendering/plan/persistentSlotDraw';
import { type DrawCommand, drawCommandUsesSharedTransform, RenderEntryKind } from '#rendering/plan/renderCommand';
import type { RenderRootSource } from '#rendering/plan/RenderRootSource';
import type { ScopeEntry } from '#rendering/plan/RenderScope';
import {
  type RetainedBatchCapableRenderer,
  type RetainedBatchInstruction,
  retainedGenerationUnstamped,
  RetainedInstructionKind,
  type RetainedInstructionSet,
  stampRetainedBatchGeneration,
} from '#rendering/plan/RetainedInstructionSet';
import type { ColorFormatCapabilities, RenderBackend } from '#rendering/RenderBackend';
import { sanitizeSurfacePixelRatio } from '#rendering/RenderBackend';
import { RenderBackendType } from '#rendering/RenderBackendType';
import type { InstanceDataView } from '#rendering/RenderBatch';
import type { Renderer } from '#rendering/Renderer';
import { RendererRegistry } from '#rendering/RendererRegistry';
import { RenderError } from '#rendering/RenderError';
import type { RenderStats } from '#rendering/RenderStats';
import { createRenderStats, resetRenderStats } from '#rendering/RenderStats';
import { RenderTarget } from '#rendering/RenderTarget';
import { RenderTexturePool } from '#rendering/RenderTexturePool';
import {
  createTransformTextureLayout,
  createTransformTextureRect,
  tintTextureRect,
  type TransformTextureLayout,
  transformTextureRect,
} from '#rendering/shader/transformTextureLayout';
import { compressedPayloadOf } from '#rendering/texture/compressedPayload';
import type { CompressedTextureFormat } from '#rendering/texture/CompressedTextureFormat';
import { DataTexture, type DataTextureFormat } from '#rendering/texture/DataTexture';
import { DepthTexture } from '#rendering/texture/DepthTexture';
import { isFullyOpaqueLevel } from '#rendering/texture/pixelPayload';
import { markClearCoverage, releaseOpaqueContent, RenderTexture } from '#rendering/texture/RenderTexture';
import { Texture } from '#rendering/texture/Texture';
import { type SamplerOptions, samplerStateKey } from '#rendering/texture/TextureOptions';
import { TransformBuffer } from '#rendering/TransformBuffer';
import { BlendModes, type ColorTextureFormat, ScaleModes, TextureFormat } from '#rendering/types';
import type { View } from '#rendering/View';
import type { WebGl2Shader } from '#rendering/webgl2/WebGl2Shader';

import { probeWebgl2CompressedFormats, type Webgl2CompressedFormatSupport } from './compressedFormat';
import { createWebGl2GpuTimer } from './createWebGl2GpuTimer';
import { flipRowsInPlace } from './flipRowsInPlace';
import { WebGl2BackdropBlendCompositor } from './WebGl2BackdropBlendCompositor';
import { WebGl2MaskCompositor } from './WebGl2MaskCompositor';
import { WebGl2MeshRenderer } from './WebGl2MeshRenderer';
import { WebGl2PassCoordinator } from './WebGl2PassCoordinator';
import type { PersistentSlotCapableRenderer, WebGl2PersistentSlotStore } from './WebGl2PersistentSlotStore';
import { WebGl2PixelReadback, type WebGl2PixelReadbackHost } from './WebGl2PixelReadback';
import {
  type WebGl2RecordedTextureState,
  type WebGl2RetainedBatchPayload,
  type WebGl2RetainedBatchReplayer,
  type WebGl2RetainedGeometryRef,
  WebGl2RetainedGroupResources,
  type WebGl2RetainedNodeIndexRange,
} from './WebGl2RetainedGroupResources';
import { WebGl2StencilClipper } from './WebGl2StencilClipper';
import { WebGl2TextureNormalizer } from './WebGl2TextureNormalizer';
import type { WebGl2VertexArrayObject } from './WebGl2VertexArrayObject';

// Inline GL debug helpers - replaces the webgl-debug vendor lib.
// Used only in dev builds when renderingOptions.debug = true (see __DEV__ gates below).
const glEnumToString = (gl: WebGL2RenderingContext, value: number): string => {
  const ctor = gl.constructor as unknown as Record<string, unknown>;

  for (const key of Object.getOwnPropertyNames(ctor)) {
    if (ctor[key] === value) {
      return key;
    }
  }

  return `0x${value.toString(16).padStart(4, '0').toUpperCase()}`;
};

const glArgsToString = (gl: WebGL2RenderingContext, args: unknown[]): string =>
  args.map(a => (typeof a === 'number' ? glEnumToString(gl, a) : String(a))).join(', ');

// A dev-only call tracer: the routed logger may already be gone by the time a
// GL call misbehaves, so this writes to the console directly. Stripped from
// production builds with the rest of the `__DEV__` branch.
/* eslint-disable no-console */
const makeWebGl2DebugContext = (gl: WebGL2RenderingContext): WebGL2RenderingContext =>
  new Proxy(gl, {
    get(target, prop, receiver) {
      // `Reflect.get` is typed `any`; contain it as `unknown` so the non-function
      // branch returns a safe value and the function branch narrows via `typeof`.
      const value: unknown = Reflect.get(target, prop, receiver);

      if (typeof value !== 'function') {
        return value;
      }

      const name = String(prop);

      return (...args: unknown[]) => {
        if (__DEV__) {
          console.log(`gl.${name}(${glArgsToString(target, args)})`);

          for (const arg of args) {
            if (arg === undefined) {
              console.error(`undefined passed to gl.${name}(${glArgsToString(target, args)})`);
            }
          }
        }

        const result = Reflect.apply(value as (...a: unknown[]) => unknown, target, args);

        if (name !== 'getError') {
          const err = target.getError();

          if (err !== target.NO_ERROR) {
            throw new Error(`${glEnumToString(target, err)} was caused by call to: ${name}`);
          }
        }

        return result;
      };
    },
  });

interface ManagedTextureState {
  readonly handle: WebGLTexture;
  /**
   * Sampling state the handle's filter/wrap parameters were last set from.
   * Tracked separately from `version` because GL keeps those parameters on the
   * texture object: a content re-upload must not re-issue them, and a
   * filter/wrap change must not drag a full re-upload along with it.
   */
  samplerKey: number;
  version: number;
  width: number;
  height: number;
  /** GPU bytes currently booked for this texture's storage (0 until first upload). */
  accountedBytes: number;
  sharedBitmap?: SharedWebGlBitmap;
  sampler?: WebGLSampler;
  /**
   * Reusable packing buffer for a partial `DataTexture` upload (see
   * `_syncTexture`'s partial branch), sized to the largest region packed so
   * far and never shrunk. Kept per-texture (not a shared backend scratch) so
   * concurrently-tracked `DataTexture`s (e.g. the transform + tint pair, each
   * syncing every flush of a barrier-heavy scene) never race over one buffer.
   * `null` until the first partial upload; the array kind narrows to the
   * texture's own buffer kind (`Float32Array` for `rgba32f`/`r32f`, `Uint8Array`
   * for `rgba8`/`r8`) and never changes for a given texture instance.
   */
  partialUploadScratch: Float32Array | Uint8Array | null;
}

interface SharedWebGlBitmap {
  readonly bitmap: ImageBitmap;
  readonly format: number;
  readonly generateMipMap: boolean;
  readonly premultiply: boolean;
  readonly normalize: boolean;
  readonly storage: ManagedTextureState;
  owners: number;
}

/**
 * Colour attachments this context accepts in one framebuffer.
 *
 * The lower of the two limits: a framebuffer may carry `MAX_COLOR_ATTACHMENTS`
 * textures, but a draw can only write `MAX_DRAW_BUFFERS` of them, and an
 * attachment nothing can write to is not usable capacity.
 */
const readMaxColorAttachments = (gl: WebGL2RenderingContext): number => {
  const attachments = gl.getParameter(gl.MAX_COLOR_ATTACHMENTS) as number;
  const drawBuffers = gl.getParameter(gl.MAX_DRAW_BUFFERS) as number;

  return Math.max(Math.min(typeof attachments === 'number' ? attachments : 1, typeof drawBuffers === 'number' ? drawBuffers : 1), 1);
};

interface ManagedRenderTargetState {
  framebuffer: WebGLFramebuffer | null;
  version: number;
  /**
   * GL texture currently attached at each colour slot. One entry for an ordinary
   * `RenderTexture`, one per attachment for a {@link MultiRenderTarget} - so a
   * re-attach is decided per slot rather than for the framebuffer as a whole.
   */
  attachedTextures: Array<WebGLTexture | null>;
  stencilRenderbuffer: WebGLRenderbuffer | null;
  /**
   * `DEPTH24_STENCIL8` texture attached in place of the renderbuffer, for a
   * target that opted into a sampleable depth attachment. Exactly one of the
   * two is ever non-null: they occupy the same `DEPTH_STENCIL_ATTACHMENT` slot.
   */
  depthStencilTexture: WebGLTexture | null;
  stencilWidth: number;
  stencilHeight: number;
  /** Sample count {@link stencilRenderbuffer} is allocated at; 0 while single-sample. */
  stencilSamples: number;
  /** Bytes booked with the accountant for whichever of the two above is allocated. */
  stencilAccountedBytes: number;
  /**
   * Multisample colour storage, attached in place of {@link attachedTextures}
   * while the target's {@link RenderTarget.sampleCount} is above `1`. Its
   * samples are resolved into the target's own colour texture, which is why
   * that texture is not attached to this framebuffer in the meantime.
   */
  multisampleColor: WebGLRenderbuffer | null;
  multisampleWidth: number;
  multisampleHeight: number;
  multisampleSamples: number;
  /** Bytes booked with the accountant for {@link multisampleColor}. */
  multisampleAccountedBytes: number;
  /**
   * Frames holding `COLOR_ATTACHMENT0` on the target's colour texture - the
   * destination {@link multisampleColor} resolves into. Distinct from the
   * target's own framebuffer, which carries the renderbuffer while multisampling.
   */
  resolveFramebuffer: WebGLFramebuffer | null;
  /** Colour texture currently attached to {@link resolveFramebuffer}. */
  resolveTexture: WebGLTexture | null;
  /**
   * Whether {@link multisampleColor} may hold content the resolve destination
   * does not: set when the multisample storage is allocated and on every bind
   * that reuses it, cleared by a resolve. Deliberately conservative - a bind
   * that drew nothing costs one redundant resolve, never a stale read.
   */
  multisampleDirty: boolean;
}

interface StencilClipEntry {
  readonly shape: Geometry;
  readonly transform: Matrix;
}

// Stencil clipping is per-target: each framebuffer owns its stencil buffer, so
// a clip established on one target must not affect rendering into another
// (e.g. an alpha-mask capture nested inside a stencil clip). State is keyed by
// the target it was pushed on and re-applied on every target switch.
interface StencilTargetState {
  depth: number;
  stack: StencilClipEntry[];
}

interface PixelClipBoundsState {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface DestroyListenable {
  addDestroyListener(listener: () => void): unknown;
  removeDestroyListener(listener: () => void): unknown;
}

interface ReleaseListenable {
  addReleaseListener(listener: () => void): unknown;
  removeReleaseListener(listener: () => void): unknown;
}

// One open retained-capture window. Frames stack for nested
// recording groups: a flushed batch's bytes are stored once in the
// INNERMOST frame's bundle, while its instruction is appended to every open
// frame's set. `payloads` collects this frame's own recorded batches for the
// capture-end finalize (node-index rebase, transform-row copy, VAO wiring).
interface RetainedCaptureFrame {
  readonly set: RetainedInstructionSet;
  readonly bundle: WebGl2RetainedGroupResources;
  readonly payloads: WebGl2RetainedBatchPayload[];
  /**
   * This frame's own batch instructions, created with the unstamped
   * generation sentinel and stamped at capture end via the official
   * plan-layer seam (after the bundle finalize; a capture that never
   * finalizes - context loss - leaves them unstamped and the set invalid).
   */
  readonly instructions: RetainedBatchInstruction[];
  /** Set by {@link WebGl2Backend._poisonRetainedCaptures}: the set can never validate, so capture end skips the finalize. */
  poisoned: boolean;
}

// Scratch texture unit used to sync a RenderTexture target's color texture
// (see _prepareRenderTarget). _syncTexture binds on the active unit and only
// the ACTIVE unit is restored afterwards - the binding itself stays. The unit
// must therefore be one no shader program ever samples: units 0..15 are the
// sprite batcher's base-texture slots and unit 16 hosts the shared transform
// buffer texture, so the scratch unit sits above them at 17 (WebGL2 guarantees
// MAX_COMBINED_TEXTURE_IMAGE_UNITS >= 32). A stale render-target binding on a
// sampled unit while that texture is the FBO color attachment is a WebGL
// feedback loop: INVALID_OPERATION, whole draw dropped.
const renderTargetTextureSyncUnit = 17;

/**
 * Row length (in channels) from which packing a rectangular texture region
 * switches from a plain element loop to `set(subarray(...))`.
 *
 * `set` copies natively but needs a view per row, and below roughly this length
 * the call overhead outweighs the copy: measured per pack, 8x8 rows 74 ns
 * (loop) vs 421 ns (set) and 32x32 rows 1.20 us vs 1.66 us, flipping at 48-64
 * to 4.5 us vs 3.9 us at 64x64 and 10.5 us vs 6.0 us at 96x96. Glyph-atlas
 * updates - the only rectangular region the engine itself produces - sit on the
 * small side, where the loop is both faster AND allocation-free (a 32x32 pack
 * allocated 3.3 KB of row views).
 */
const nativeRowCopyThreshold = 48;

/**
 * WebGL 2.0 implementation of {@link RenderBackend}. Manages the GL
 * context, texture and framebuffer caches keyed by user-side
 * {@link Texture}/{@link RenderTexture} identity, the active VAO, shader
 * program, blend mode, and scissor stack. Dispatches to per-drawable
 * renderers ({@link WebGl2SpriteRenderer}, {@link WebGl2MeshRenderer},
 * {@link WebGl2ParticleRenderer}) registered in the {@link RendererRegistry}.
 *
 * Emits {@link WebGl2Backend.onContextLost} / {@link WebGl2Backend.onContextRestored}
 * Signals when the browser loses or regains the GL context. On loss the
 * `webglcontextlost` default is cancelled (`preventDefault`) so the browser
 * schedules a `webglcontextrestored` event; on restore every device-bound GL
 * object (texture / framebuffer / renderbuffer handles, renderer buffers, VAOs
 * and shader programs, the shared transform texture, compositors and retained
 * bundles) is evicted and rebuilt against the fresh context - mirroring the
 * WebGPU backend's `_teardownDeviceState`. See {@link _reinitializeDeviceState}.
 */
/* eslint-enable no-console */

export class WebGl2Backend implements RenderBackend {
  public readonly backendType = RenderBackendType.WebGl2;
  public readonly rendererRegistry: RendererRegistry<WebGl2Backend> = new RendererRegistry<WebGl2Backend>();
  public readonly onContextLost = new Signal();
  public readonly onContextRestored = new Signal();
  /**
   * See {@link RenderBackend.onRenderError}. WebGL2 currently dispatches
   * nothing here - its shader compile/link failures surface as synchronous
   * {@link RenderError} throws from `flush()` - but the signal satisfies the
   * backend interface and gives custom passes a stable reporting surface.
   */
  public readonly onRenderError = new Signal<[RenderError]>();

  private readonly _context: WebGL2RenderingContext;
  /** Non-null only while GPU timing is enabled; queries live on the current context. */
  private _gpuTimer: GpuTimer | null = null;
  /** Kept separately from `_gpuTimer` so a context restore can re-arm timing that was asked for. */
  private _gpuTimingRequested = false;
  private readonly _rootRenderTarget: RenderTarget;
  private readonly _onContextLostHandler: (event: Event) => void;
  private readonly _onContextRestoredHandler: () => void;
  private readonly _textureStates: Map<Texture | RenderTexture, ManagedTextureState> = new Map<
    Texture | RenderTexture,
    ManagedTextureState
  >();
  private readonly _sharedBitmaps = new WeakMap<ImageBitmap, Set<SharedWebGlBitmap>>();
  private readonly _renderTargetStates: Map<RenderTarget, ManagedRenderTargetState> = new Map<RenderTarget, ManagedRenderTargetState>();
  /**
   * Bind state for depth attachments sampled as textures. Separate from
   * `_textureStates`: the handle belongs to the owning render target, so none of
   * the upload, eviction or accounting machinery in there applies to it.
   */
  private readonly _depthTextureStates: Map<DepthTexture, ManagedTextureState> = new Map<DepthTexture, ManagedTextureState>();
  private _depthWriteEnabled = false;
  private _depthTestEnabled = false;
  private _depthCompare: PipelineState['depthCompare'] = 'always';
  private _cullMode: PipelineState['cullMode'] = 'none';
  private _frontFace: PipelineState['frontFace'] = 'ccw';
  private readonly _textureDestroyHandlers: Map<Texture | RenderTexture, () => void> = new Map<Texture | RenderTexture, () => void>();
  private readonly _textureReleaseHandlers: Map<Texture, () => void> = new Map<Texture, () => void>();
  /** Context-local samplers for shared texture storage and material overrides. */
  private readonly _materialSamplers = new Map<number, WebGLSampler>();
  private readonly _renderTargetDestroyHandlers: Map<RenderTarget, () => void> = new Map<RenderTarget, () => void>();
  private readonly _renderTexturePool: RenderTexturePool = new RenderTexturePool();
  /**
   * Resolved scissor rectangles in target pixels, innermost at
   * `_clipDepth - 1`.
   *
   * Grow-only and reused: the entries are plain mutable records rewritten on
   * push, and {@link _clipDepth} - not `length` - says how many are live. A
   * clip push happens once per clipped or masked barrier per frame, so
   * allocating the record (plus the intersection's) there put four objects per
   * barrier on the steady-state path for a stack that never gets deep.
   */
  private readonly _clipPixelStack: PixelClipBoundsState[] = [];
  private _clipDepth = 0;
  /** Targets whose `_opaqueContent` this frame set - dropped again at the next frame start. */
  private readonly _opaqueClearedTargets: RenderTarget[] = [];
  /** Scratch for the incoming rect before it is intersected into its slot. */
  private readonly _clipPixelScratch: PixelClipBoundsState = { x: 0, y: 0, width: 0, height: 0 };
  private readonly _clipPointA: Vector = new Vector();
  private readonly _clipPointB: Vector = new Vector();
  private readonly _maskCompositor: WebGl2MaskCompositor = new WebGl2MaskCompositor();
  private _maskCompositorConnected = false;
  private readonly _backdropBlendCompositor: WebGl2BackdropBlendCompositor = new WebGl2BackdropBlendCompositor();
  private _backdropBlendCompositorConnected = false;
  private readonly _stencilClipper: WebGl2StencilClipper = new WebGl2StencilClipper();
  private readonly _stencilStates: Map<RenderTarget, StencilTargetState> = new Map<RenderTarget, StencilTargetState>();
  private _stencilClipperConnected = false;
  private _passCoordinatorInstance: WebGl2PassCoordinator | null = null;

  private _canvas: RenderSurface;
  private _contextLost: boolean;
  private _destroyed = false;
  private _pendingRestore: ReturnType<typeof setTimeout> | null = null;
  // Cached BEFORE any context loss: `restoreContext()` only restores the
  // context when invoked on the same extension instance `loseContext()` was
  // triggered on. A fresh `getExtension()` after the loss returns a different
  // object that cannot drive the restore (verified against headless Chromium).
  private readonly _loseContextExtension: WEBGL_lose_context | null;
  /** Final GL context loss is automatic for application-owned canvases only. */
  private readonly _releaseContextOnDestroy: boolean;
  /** Whether `EXT_color_buffer_float` is available (float RenderTexture targets are renderable). */
  private _floatRenderable = false;
  /** Whether float32 textures can use linear sampler state. */
  private _float32Filterable = false;
  /** Whether float32 color attachments can use fixed-function blending. */
  private _float32Blendable = false;
  // This context's `gl.MAX_TEXTURE_SIZE`. Caps both dimensions of the shared
  // transform/tint textures, so the transform store's layout consults it to
  // reject an impossible capacity up front instead of letting `texImage2D` fail
  // with GL_INVALID_VALUE and leave every transform fetch reading an incomplete
  // texture (a black frame). Re-read after a context restore.
  private _maxTextureSize = 0;
  /**
   * Compressed-format table of the live context, rebuilt whenever the context
   * is - a restored context re-enables its extensions from scratch, and a stale
   * table would hand `compressedTexImage2D` an internal format the new context
   * never enabled.
   */
  private _compressedFormats: Webgl2CompressedFormatSupport = { formats: [], internalFormats: new Map() };
  private _maxColorAttachments = 1;
  /** Per-format multisample support this context reported, see `_sampleCountsFor`. */
  private readonly _sampleCountsByFormat = new Map<ColorTextureFormat, readonly number[]>();
  /**
   * `OES_draw_buffers_indexed`, or `null` on a device without it. Re-fetched
   * with the context, whose extension enablement does not survive a loss.
   */
  private _indexedBlendExtension: OES_draw_buffers_indexed | null = null;
  /** Whether the last draw left per-attachment blend state in the context - see {@link setAttachmentBlendModes}. */
  private _attachmentBlendActive = false;
  /** Whether the bound target writes more than one colour attachment - see {@link draw}. */
  private _multiAttachmentTarget = false;
  /** Reused per-bind scratch for the colour-attachment handles and the draw-buffer list. */
  private readonly _attachmentHandleScratch: WebGLTexture[] = [];
  private readonly _drawBufferScratch: number[] = [];
  /** Starts at the application's `canvas.pixelRatio` - see {@link surfacePixelRatio}. */
  private _surfacePixelRatio: number;
  private _renderTarget: RenderTarget;
  // Device-pixel viewport rect last handed to `gl.viewport` (x, y, width,
  // height). Cached at the bind seam so the vertex shaders can map a drawable's
  // clip-space origin into device pixels for GPU-side position snapping.
  private readonly _deviceViewport = { x: 0, y: 0, width: 0, height: 0 };
  private readonly _viewportUniformScratch = new Float32Array(4);
  private _renderer: Renderer | null = null;
  private _renderGroupTransform: Matrix | null = null;
  private _renderGroupTransformId = 0;
  private _shader: WebGl2Shader | null = null;
  private _shaderConnectionRevision = -1;
  private _blendMode: BlendModes | null = null;
  // What GL currently has bound to TEXTURE_2D on each texture unit, indexed by
  // unit. Keyed on the `WebGLTexture` handle rather than the user-side
  // `Texture`, so a releaseGpu / re-upload cycle - which hands the same
  // `Texture` a brand new handle - can never match a stale slot. A hole
  // (`undefined`) means "unit never touched", which reads as a miss and binds.
  private readonly _boundHandles: Array<WebGLTexture | null> = [];
  private readonly _defaultSamplers: Array<WebGLSampler | null> = [];
  private readonly _samplerOverrides: boolean[] = [];
  private _textureUnit = 0;
  /** Discovered only when an extension first requests a native-state scope. */
  private _nativeTextureUnits = 0;
  private _nativeStateActive = false;
  private _vao: WebGl2VertexArrayObject | null = null;
  private _clearColor: Color = new Color();
  /** Whether the GL clear color currently bound was resolved for an sRGB target - see {@link setClearColor}. */
  private _clearColorSrgb = false;
  /** Reused scratch for the linear-decoded clear color on an sRGB target - see {@link setClearColor}. */
  private readonly _clearColorLinearScratch = new Float32Array(4);
  private _boundFramebuffer: WebGLFramebuffer | null = null;
  /**
   * The framebuffer `readPixels` attaches its source to, created on first
   * read. A read borrows its own rather than a render target's: the target
   * states cache which textures are attached to theirs, and attaching for a
   * read would leave that cache describing something else.
   */
  private _readbackFramebuffer: WebGLFramebuffer | null = null;
  /**
   * The upload-time alpha normalization pass, created on the first managed colour
   * upload that needs it. It owns GL objects, so it is dropped with the managed
   * resources - on destruction and on context loss alike.
   */
  private _textureNormalizer: WebGl2TextureNormalizer | null = null;
  /** Live standing readbacks, drained at frame start and invalidated together on context loss. */
  private readonly _pixelReadbacks = new Set<WebGl2PixelReadback>();
  private _pixelReadbackHostInstance: WebGl2PixelReadbackHost | null = null;
  private readonly _stats: RenderStats = createRenderStats();
  private readonly _accountant: GpuResourceAccountant = new GpuResourceAccountant(this._stats);
  private readonly _transformBuffer = new TransformBuffer();
  /**
   * Live persistent slot stores, so a device loss can invalidate every one of
   * them - their textures and buffers belong to the context that just went away.
   */
  private readonly _persistentStores = new Set<WebGl2PersistentSlotStore>();
  private _transformTexture: DataTexture<TextureFormat.Rgba32F> | null = null;
  // Row -> texel mapping for the current buffer capacity, plus the scratch rects
  // the per-flush upload writes its regions into (both paths run every flush, so
  // neither allocates).
  private _transformTextureLayout: TransformTextureLayout | null = null;
  private readonly _transformRectScratch = createTransformTextureRect();
  private readonly _tintRectScratch = createTransformTextureRect();
  private _transformTextureHash = 0;
  private _transformTextureCount = -1;
  // Tint's own rgba8 texture (see TransformBuffer's class doc for why it's
  // split out of the fp32 transform texture): created/uploaded alongside the
  // transform texture in bindTransformBufferTexture (same dirty-range
  // consumption), bound separately by renderers that read tint.
  private _tintTexture: DataTexture<TextureFormat.Rgba8> | null = null;
  private _activeDrawCommand: DrawCommand | null = null;
  private _drawPlanDepth = 0;
  // Nested-plan stacks, indexed by `_drawPlanDepth` rather than push/pop-drained:
  // the depth already IS the stack cursor, and a drained array gives its backing
  // store back only to re-grow it on the next `render()` call.
  private readonly _planBaseStack: number[] = [];
  private readonly _planHashStack: number[] = [];
  private _renderPlanEpoch = 0;
  // Retained instruction-set capture state.
  private readonly _retainedCaptures: RetainedCaptureFrame[] = [];
  private readonly _retainedBundles = new Set<WebGl2RetainedGroupResources>();
  // Reused scratch for the capture-end node-index scan (record frames only).
  private readonly _retainedIndexRange: WebGl2RetainedNodeIndexRange = { min: 0, max: -1 };

  public constructor(app: Application) {
    const canvasOptions = app.options.canvas ?? {};
    const renderingOptions = app.options.rendering ?? {};
    const width = canvasOptions.width ?? 800;
    const height = canvasOptions.height ?? 600;
    const clearColor = app.options.clearColor;
    const webglAttributes = renderingOptions.webglAttributes;
    const alphaMode = renderingOptions.alphaMode ?? 'opaque';
    const debug = renderingOptions.debug ?? false;
    this._surfacePixelRatio = sanitizeSurfacePixelRatio(canvasOptions.pixelRatio);
    this._canvas = app.canvas;
    const ownsCanvas = canvasOptions.element === undefined;
    this._releaseContextOnDestroy = renderingOptions.releaseContext ?? ownsCanvas;

    // `webglAttributes.antialias` reaches the device twice. The attribute below
    // asks the browser to multisample the default framebuffer; the colour-
    // managed pipeline routes the frame through an offscreen working target the
    // browser cannot multisample, so that target negotiates its own storage
    // from the same request (see `Application._workingSampleCount`).

    const gl = this._createContext(webglAttributes, alphaMode);

    if (!gl) {
      throw new Error('This browser or hardware does not support WebGL.');
    }

    this._context = __DEV__ && debug ? makeWebGl2DebugContext(gl) : gl;
    this._contextLost = this._context.isContextLost();

    if (!this._contextLost) {
      Capabilities._observeWebGl2Context(this._canvas);
    }

    // Enable + cache float color-buffer renderability. getExtension() is the
    // enable call; without it, RGBA16F/RGBA32F are not color-renderable in WebGL2.
    this._floatRenderable = this._context.getExtension('EXT_color_buffer_float') !== null;
    this._float32Filterable = this._context.getExtension('OES_texture_float_linear') !== null;
    this._float32Blendable = this._context.getExtension('EXT_float_blend') !== null;
    this._maxTextureSize = this._context.getParameter(this._context.MAX_TEXTURE_SIZE) as number;
    this._compressedFormats = probeWebgl2CompressedFormats(this._context);
    this._maxColorAttachments = readMaxColorAttachments(this._context);
    this._indexedBlendExtension = this._context.getExtension('OES_draw_buffers_indexed');

    // Grab the lose-context extension up front so a later restore can act on the
    // live instance (see the field comment). `null` on backends that don't
    // expose it - the recovery path then simply relies on the browser's own
    // automatic restoration.
    this._loseContextExtension = this._context.getExtension('WEBGL_lose_context');

    if (this._contextLost) {
      this._restoreContext();
    }

    if (clearColor) {
      this.clearColor.copy(clearColor);
    }

    this._rootRenderTarget = new RenderTarget(width, height, true);
    // An alpha-less drawing buffer is fully covered by construction, so the
    // blend equations that are exact only over an opaque destination may keep
    // their fixed-function shortcut here. The compositor reads the same fact
    // for its backdrop coverage, so the two cannot disagree.
    this._rootRenderTarget.opaqueDestination = !(this._context.getContextAttributes()?.alpha ?? false);
    this._renderTarget = this._rootRenderTarget;

    this._onContextLostHandler = this._onContextLost.bind(this);
    this._onContextRestoredHandler = this._onContextRestored.bind(this);

    this._setupContext();
    this._addEvents();

    // Core renderers are bound via buildCoreRendererBindings when the application creates the backend.
    // Connect the registry now so newly bound renderers are immediately connected.
    this.rendererRegistry.connect(this);

    this._bindRenderTarget(this._renderTarget);
    this.setBlendMode(BlendModes.Normal);

    this.resize(width, height);
  }

  public get context(): WebGL2RenderingContext {
    return this._context;
  }

  /**
   * `true` while the WebGL context is lost, including before the browser has
   * delivered its loss event. Draws are skipped until the context is restored.
   */
  public get contextLost(): boolean {
    return this._contextLost || this._context.isContextLost();
  }

  public get renderTarget(): RenderTarget {
    return this._renderTarget;
  }

  public get view(): View {
    return this._renderTarget.view;
  }

  /**
   * Device pixels per logical unit of the canvas root target.
   *
   * Derived rather than stored: the root target carries the LOGICAL size while
   * the canvas backing store carries whatever the active sizing policy committed
   * (`logical x pixelRatio` while the render resolution equals the logical view), so the
   * ratio between them is always current - including after a `resize()` that
   * changes only one of the two.
   */
  public get rootResolution(): number {
    const logicalWidth = this._rootRenderTarget.width;

    return logicalWidth > 0 ? this._canvas.width / logicalWidth : 1;
  }

  /**
   * The raster density a cache keyed on the canvas root uses for content that
   * inherits it - see {@link RenderBackend.surfacePixelRatio}.
   */
  public get surfacePixelRatio(): number {
    return this._surfacePixelRatio;
  }

  public set surfacePixelRatio(ratio: number) {
    this._surfacePixelRatio = sanitizeSurfacePixelRatio(ratio);
  }

  public get maxTextureSize(): number {
    return this._maxTextureSize;
  }

  public get supportedTextureFormats(): readonly CompressedTextureFormat[] {
    return this._compressedFormats.formats;
  }

  public get maxColorAttachments(): number {
    return this._maxColorAttachments;
  }

  public get supportsPerAttachmentBlend(): boolean {
    return this._indexedBlendExtension !== null;
  }

  public get clearColor(): Color {
    return this._clearColor;
  }

  public get stats(): RenderStats {
    return this._stats;
  }

  /**
   * Per-backend GPU resource accountant (VRAM / upload / download bookkeeping).
   * Used by this backend's renderers (e.g. batched vertex/index buffers) to
   * book their own allocations and uploads. Not part of any public surface.
   * @internal
   */
  public get accountant(): GpuResourceAccountant {
    return this._accountant;
  }

  /** Accounting for GPU storage and uploads owned by a custom native renderer. */
  public get resourceAccounting(): GpuResourceAccounting {
    return this._accountant;
  }

  /**
   * The draw command currently being submitted through the render-plan
   * player, or `null` outside of one. Part of the renderer SDK contract for
   * extension renderers.
   */
  public get activeDrawCommand(): DrawCommand | null {
    return this._activeDrawCommand;
  }

  /**
   * Internal render-pass coordinator. Owns target / view / clear orchestration
   * and the scissor / stencil-clip stacks for this backend; not part of the
   * public {@link RenderBackend} surface.
   *
   * Part of the renderer SDK contract for extension renderers.
   */
  public get passCoordinator(): WebGl2PassCoordinator {
    return (this._passCoordinatorInstance ??= new WebGl2PassCoordinator(this));
  }

  // Async to match the RenderBackend contract that the WebGPU backend needs;
  // acquiring a WebGL2 context is synchronous.
  // eslint-disable-next-line @typescript-eslint/require-await
  public async initialize(): Promise<this> {
    return this;
  }

  public resetStats(): this {
    resetRenderStats(this._stats);
    // The transform buffer is frame-scoped: reset it once per frame here (was
    // previously reset per render() call in _beginDrawPlan).
    this._transformBuffer.begin();
    this._gpuTimer?.beginFrame();
    releaseOpaqueContent(this._opaqueClearedTargets);

    // Frame start rather than frame end: a fence never signals in the task
    // that created it, so polling here is what lets a read requested in one
    // frame's update be ready by the next one's.
    for (const readback of this._pixelReadbacks) {
      readback.poll();
    }

    return this;
  }

  public setGpuTimingEnabled(enabled: boolean): boolean {
    this._gpuTimingRequested = enabled;

    if (!enabled) {
      this._gpuTimer?.destroy();
      this._gpuTimer = null;
      this._stats.gpuFrameTimeMs = null;

      return false;
    }

    this._gpuTimer ??= createWebGl2GpuTimer(this._context);

    return this._gpuTimer !== null;
  }

  /** Frame-global slot base the plan builder indexes from. @internal */
  public get transformBufferCount(): number {
    return this._transformBuffer.count;
  }

  /** Monotonic render-plan token for per-material replay deduplication. @internal */
  public get renderPlanEpoch(): number {
    return this._renderPlanEpoch;
  }

  /** @internal */
  public _beginDrawPlan(_nodeCount: number): void {
    this._renderPlanEpoch++;
    // Do NOT reset the transform buffer here - it is frame-scoped (reset in
    // resetStats). The builder already based this plan's node indices at the
    // current buffer count, so writes land in fresh frame-global slots and
    // batches survive across render() calls. Remember this plan's base so a
    // nested plan can free its rows on end.
    const depth = this._drawPlanDepth;

    if (depth < this._planBaseStack.length) {
      this._planBaseStack[depth] = this._transformBuffer.count;
      this._planHashStack[depth] = this._transformBuffer.frameHash;
    } else {
      this._planBaseStack.push(this._transformBuffer.count);
      this._planHashStack.push(this._transformBuffer.frameHash);
    }

    this._activeDrawCommand = null;
    this._drawPlanDepth++;
  }

  /** Pack every direct draw before playback; batch boundaries do not affect its transform row. @internal */
  public _prepareRenderScopeUpload(entries: readonly ScopeEntry[]): void {
    this._prepareRenderGroupUpload(entries, 0, entries.length);
  }

  /** @internal */
  public _prepareRenderGroupUpload(entries: readonly ScopeEntry[], startIndex: number, count: number): void {
    // Pack the whole render group's world transforms (+ tint) into the shared
    // transform buffer at the group's upload boundary, keyed by each draw
    // command's stable nodeIndex. Every draw the player will submit for this
    // group is covered here, before the group's first draw - so the per-draw
    // write previously done in `_prepareDrawCommand` is no longer needed and
    // the buffer is filled one contiguous group slice at a time.
    //
    // The scope writer supplies the full entries range; direct range callers
    // can supply one batch run. Nested scopes prepare their own draws later.
    //
    // Renderers that pack their own per-node data (Text, Particle) never read
    // the shared buffer, so their commands are skipped - no consuming draw ever
    // references their slots (nodeIndex is unique per command).
    const end = startIndex + count;

    for (let i = startIndex; i < end; i++) {
      const entry = entries[i]!;

      // Scope-wide preparation skips the entries owned by nested scopes.
      if (entry.kind !== RenderEntryKind.Draw) {
        continue;
      }

      const command = entry.command;

      if (drawCommandUsesSharedTransform(command, this)) {
        this._writeTransformCommand(command);
      } else {
        this._transformBuffer.recordSkippedWrite();
      }
    }
  }

  /**
   * Allocate a persistent slot store for `source`, or refuse it.
   *
   * The backend's own check is narrow: every item in the source must resolve to
   * ONE renderer, and that renderer must implement the indexed path. Everything
   * beyond that - materials, blend modes, the texture table - is the renderer's
   * rule, so the decision is delegated rather than duplicated here.
   *
   * Called once per built source. A refusal is remembered by the caller, so the
   * walk below never runs per frame.
   * @internal
   */
  public _acquirePersistentSlots(source: RenderRootSource): PersistentSlotBundle | null {
    const owner = this._resolvePersistentSlotOwner(source);

    // Prepack BEFORE allocating anything: a source holding an item that cannot
    // describe itself as a quad is not servable, and finding that out after the
    // store exists would mean tearing it down again.
    if (owner === null || !source.prepack()) {
      return null;
    }

    const store = owner._acquirePersistentSlotStore(source, this);

    if (store !== null) {
      store.owner = owner;
      this._persistentStores.add(store);
      store.onDestroyed = () => this._persistentStores.delete(store);
    }

    return store;
  }

  /**
   * The single renderer that can serve every item in `source`, or `null` when
   * there is none.
   * @internal
   */
  private _resolvePersistentSlotOwner(source: RenderRootSource): PersistentSlotCapableRenderer | null {
    let owner: PersistentSlotCapableRenderer | null = null;

    for (const scope of source.scopes) {
      const drawables = scope.items.drawables;
      const count = scope.items.count;

      for (let i = 0; i < count; i++) {
        let renderer: PersistentSlotCapableRenderer | null;

        try {
          renderer = this.rendererRegistry.resolve(drawables[i]!) as unknown as PersistentSlotCapableRenderer | null;
        } catch {
          return null;
        }

        if (renderer?._supportsPersistentSlots !== true) {
          return null;
        }

        if (owner === null) {
          owner = renderer;
        } else if (owner !== renderer) {
          return null;
        }
      }
    }

    return owner;
  }

  /** @internal */
  public _rekeyPersistentSlots(
    bundle: PersistentSlotBundle,
    source: RenderRootSource,
    carried: Int32Array,
    previousHandleCount: number,
  ): boolean {
    const store = bundle as WebGl2PersistentSlotStore;
    const owner = store.owner;

    if (owner === null || !this._ownerServesArrivals(source, owner, carried, previousHandleCount) || !source.prepack()) {
      return false;
    }

    return owner._rekeyPersistentSlotStore(store, source, carried, previousHandleCount);
  }

  /**
   * Whether `owner` can also serve the items a structure delta did not carry.
   *
   * Only those are resolved: an item the delta carried is the same drawable the
   * store was already serving, so re-resolving it would put the acquisition walk
   * back on a path that runs on every structural frame.
   */
  private _ownerServesArrivals(
    source: RenderRootSource,
    owner: PersistentSlotCapableRenderer,
    carried: Int32Array,
    previousHandleCount: number,
  ): boolean {
    for (const scope of source.scopes) {
      const drawables = scope.items.drawables;
      const count = scope.items.count;
      const handleBase = scope.handleBase;

      for (let i = 0; i < count; i++) {
        const previous = carried[handleBase + i]!;

        if (previous >= 0 && previous < previousHandleCount) {
          continue;
        }

        let renderer: PersistentSlotCapableRenderer | null;

        try {
          renderer = this.rendererRegistry.resolve(drawables[i]!) as unknown as PersistentSlotCapableRenderer | null;
        } catch {
          return false;
        }

        if (renderer !== owner || renderer._supportsPersistentSlots !== true) {
          return false;
        }
      }
    }

    return true;
  }

  /** @internal */
  public _writePersistentSlots(bundle: PersistentSlotBundle, source: RenderRootSource, entered: Int32Array, count: number): void {
    const store = bundle as WebGl2PersistentSlotStore;

    store.owner?._writePersistentSlotRows(store, source, entered, count);
  }

  /** @internal */
  public _drawPersistentOrder(bundle: PersistentSlotBundle, order: Uint32Array, _orderCount: number, offset: number, count: number): void {
    const store = bundle as WebGl2PersistentSlotStore;

    // Whatever renderer still holds a live batch recorded before this draw -
    // a parallax layer played as a mark, a previous render() call kept for
    // cross-call batching - issues it now, or it would land on top of slots
    // recorded after it. The owner's own batcher is not necessarily the active
    // one, so this is the backend's flush, not the owner's.
    this._flushActiveRenderer();
    store.owner?._drawPersistentSlots(store, order, offset, count, this);
  }

  /** @internal */
  public _prepareDrawCommand(command: DrawCommand): void {
    // Transform packing now happens at the render-group upload boundary
    // (`_prepareRenderGroupUpload`); this hook only tracks the active draw so
    // the mesh renderer can read the current command's nodeIndex.
    this._activeDrawCommand = command;
  }

  /**
   * Write a single draw command's world transform (+ tint) into the shared
   * transform buffer at its `nodeIndex` slot. Used for draws that do not arrive
   * through a render-group upload boundary - currently the mesh renderer's
   * synthetic, non-plan instanced path.
   * @internal
   */
  public _writeTransformCommand(command: DrawCommand): void {
    const drawable = command.drawable;

    // Upload the RAW global transform: WebGL2 position snapping now happens in
    // the vertex shaders (the row's snap-mode flag at texel 1's `.z` tells them
    // whether to snap the device origin), so the CPU seam no longer rounds the
    // translation. Geometry-boundary snapping still composes on the CPU.
    this._transformBuffer.write(command.nodeIndex, drawable.getGlobalTransform(), drawable.getRenderTint(), drawable.pixelSnapMode);
  }

  /**
   * Device-pixel viewport rect last applied via `gl.viewport` - origin `(x, y)`
   * and size `(width, height)` in actual framebuffer pixels (GL bottom-left
   * origin). The core vertex shaders read this (as `u_viewport`) to project a
   * drawable's clip-space origin into device pixels for GPU-side position
   * snapping. Because the rect is whole device pixels, grid alignment is
   * independent of the y-flip convention.
   * @internal
   */
  public get _snapViewport(): { readonly x: number; readonly y: number; readonly width: number; readonly height: number } {
    return this._deviceViewport;
  }

  /**
   * Stage the device-pixel viewport rect into `shader`'s `u_viewport` uniform
   * (a no-op when the program doesn't declare it). Staged unconditionally per
   * flush alongside `u_group` - a vec4 uniform set is cheap - so every core
   * vertex shader can snap a drawable's device origin whenever its transform-row
   * flag is set.
   *
   * Part of the renderer SDK contract for extension renderers.
   */
  public stageViewportUniform(shader: WebGl2Shader): void {
    if (!shader.uniforms.has('u_viewport')) {
      return;
    }

    const viewport = this._deviceViewport;
    const scratch = this._viewportUniformScratch;

    scratch[0] = viewport.x;
    scratch[1] = viewport.y;
    scratch[2] = viewport.width;
    scratch[3] = viewport.height;

    shader.getUniform('u_viewport').setValue(scratch);
  }

  /**
   * Append a drawable's world transform (+ tint) to the shared transform buffer
   * and return the slot it was written to. Used by instanced renderers for draws
   * that arrive without a render-group upload boundary - i.e. a direct
   * `backend.draw(drawable)` outside the plan player (`activeDrawCommand === null`),
   * where no stable `nodeIndex` was assigned. Unlike {@link _writeTransformCommand}
   * (fixed slot) this allocates a fresh slot, so a batch of synthetic draws does
   * not collide on a single row.
   *
   * Part of the renderer SDK contract for extension renderers.
   */
  public pushTransform(drawable: Drawable): number {
    // Raw global transform - the vertex shaders snap the origin (see
    // {@link _writeTransformCommand}).
    return this._transformBuffer.push(drawable.getGlobalTransform(), drawable.getRenderTint(), drawable.pixelSnapMode);
  }

  /** @internal */
  public _endDrawPlan(): void {
    this._activeDrawCommand = null;

    const depth = this._drawPlanDepth - 1;
    const planBase = depth >= 0 ? (this._planBaseStack[depth] ?? 0) : 0;
    const planHash = depth >= 0 ? (this._planHashStack[depth] ?? 0) : 0;

    if (this._drawPlanDepth > 0) {
      this._drawPlanDepth--;
    }

    // A nested plan (filter / cacheAsTexture) just ended: flush its draws, then
    // free its transform rows so the frame-scoped buffer only grows with
    // top-level render() calls. Top-level plans (depth back to 0) keep their rows
    // so cross-call batching survives to the frame-end flush.
    if (this._drawPlanDepth > 0) {
      this._flushActiveRenderer();
      this._transformBuffer.rewindTo(planBase, planHash);
    }

    // Only assert balance at the outermost plan.
    if (this._drawPlanDepth === 0) {
      this._assertBalancedStencil();
    }
  }

  private _assertBalancedStencil(): void {
    let unpopped = 0;

    for (const state of this._stencilStates.values()) {
      unpopped += state.stack.length;
    }

    if (unpopped === 0) {
      return;
    }

    // Reset so a leaked clip cannot corrupt subsequent frames, then surface it.
    for (const state of this._stencilStates.values()) {
      state.depth = 0;
      state.stack.length = 0;
    }

    const gl = this._context;

    gl.stencilFunc(gl.ALWAYS, 0, 0xff);
    gl.stencilOp(gl.KEEP, gl.KEEP, gl.KEEP);
    gl.disable(gl.STENCIL_TEST);

    throw new Error(`Unbalanced stencil clip stack at end of frame (${unpopped} unpopped clip(s)).`);
  }

  public draw(drawable: Drawable): this {
    // Manual draws can run before the browser delivers the loss event. Keep the native query off the per-command plan path.
    if (this._contextLost || (this._drawPlanDepth === 0 && this._context.isContextLost())) {
      this._activeDrawCommand = null;

      return this;
    }

    // Only consulted while a multi-attachment target is bound, so an ordinary
    // frame pays one boolean read per drawable.
    if (this._multiAttachmentTarget) {
      const attachments = (this._renderTarget as MultiRenderTarget).attachments.length;

      assertDrawsAllAttachments(drawable, attachments, RenderBackendType.WebGl2);
      assertPerAttachmentBlendSupported(drawable, attachments, this.supportsPerAttachmentBlend, RenderBackendType.WebGl2);
    }

    const renderer = this.rendererRegistry.resolve(drawable);

    // Belt-and-braces for retained recording: the recordability
    // predicate keeps non-capable renderers from ever arming a capture. If
    // one still draws inside an open capture window, poison the recording so
    // the set never validates - entry replay instead of missing draws.
    if (this._retainedCaptures.length > 0 && (renderer as RetainedBatchCapableRenderer).supportsRetainedBatches !== true) {
      this._poisonRetainedCaptures();
    }

    this._setActiveRenderer(renderer);
    renderer.render(drawable);
    this._activeDrawCommand = null;
    this._stats.submittedNodes++;

    return this;
  }

  public drawInstanced(
    mesh: Mesh,
    transforms: readonly Matrix[],
    tints: readonly Color[],
    count: number,
    instances: InstanceDataView | null = null,
  ): this {
    if (count <= 0 || mesh.vertexCount === 0) {
      return this;
    }

    if (this.contextLost) {
      this._activeDrawCommand = null;

      return this;
    }

    if (transforms.length < count || tints.length < count) {
      throw new Error(`drawInstanced requires ${count} transforms and tints (got ${transforms.length}/${tints.length}).`);
    }

    if (this._multiAttachmentTarget) {
      assertBatchSingleAttachment((this._renderTarget as MultiRenderTarget).attachments.length, RenderBackendType.WebGl2);
    }

    const renderer = this.rendererRegistry.resolve(mesh);

    if (!(renderer instanceof WebGl2MeshRenderer)) {
      throw new Error('drawInstanced requires a mesh handled by the WebGL2 mesh renderer.');
    }

    this._setActiveRenderer(renderer);

    // Write each instance's (transform, tint) into a fresh, contiguous transform
    // slot - before the renderer's draw uploads the buffer (write-before-bind) -
    // then draw the geometry once over [startNodeIndex, startNodeIndex + count).
    // In-bounds: `i < count <= transforms.length` and `<= tints.length` (guarded above).
    const startNodeIndex = this._transformBuffer.push(transforms[0]!, tints[0]!);

    for (let i = 1; i < count; i++) {
      this._transformBuffer.push(transforms[i]!, tints[i]!);
    }

    renderer.drawInstancedBatch(mesh, startNodeIndex, count, instances);
    this._activeDrawCommand = null;
    this._stats.submittedNodes += count;

    return this;
  }

  public execute(pass: BackendRenderPass): this {
    this._flushActiveRenderer();
    this._stats.renderPasses++;
    this._stats.backendPassInvocations!++;
    pass.execute(this);

    return this;
  }

  public setRenderTarget(target: RenderTarget | null): this {
    const renderTarget = target || this._rootRenderTarget;

    assertLiveRenderTarget(renderTarget);

    const changed = this._renderTarget !== renderTarget;

    if (changed) {
      this._flushActiveRenderer();
      this._renderTarget = renderTarget;
      this._multiAttachmentTarget = isMultiAttachmentTarget(renderTarget);
      this._stats.renderTargetChanges++;
    }

    this._bindRenderTarget(renderTarget);

    if (changed) {
      // Stencil state is per-target: restore the new target's clip depth so an
      // outer clip on the previous target does not leak onto this one.
      this._applyStencilState(renderTarget);
    }

    return this;
  }

  public pushScissorRect(bounds: Rectangle): this {
    this._flushActiveRenderer();

    const depth = this._clipDepth;
    const slot = (this._clipPixelStack[depth] ??= { x: 0, y: 0, width: 0, height: 0 });
    const scratch = this._toClipPixels(bounds, this._clipPixelScratch);

    if (depth > 0) {
      // In range: depth > 0 means a resolved clip is already on the stack.
      this._intersectClips(this._clipPixelStack[depth - 1]!, scratch, slot);
    } else {
      slot.x = scratch.x;
      slot.y = scratch.y;
      slot.width = scratch.width;
      slot.height = scratch.height;
    }

    this._clipDepth = depth + 1;
    this._applyClipState();

    return this;
  }

  public popScissorRect(): this {
    if (this._clipDepth === 0) {
      return this;
    }

    this._flushActiveRenderer();

    this._clipDepth--;
    this._applyClipState();

    return this;
  }

  public pushStencilClip(shape: Geometry, transform: Matrix): this {
    const target = this._renderTarget;
    const state = this._getStencilState(target);

    if (state.depth >= 255) {
      throw new Error('Stencil clip nesting exceeds the 255-level limit.');
    }

    this._flushActiveRenderer();
    this._setActiveRenderer(null);

    if (!this._stencilClipperConnected) {
      this._stencilClipper.connect(this);
      this._stencilClipperConnected = true;
    }

    const gl = this._context;
    const depth = state.depth;

    if (depth === 0) {
      this._ensureTargetStencil();
      gl.enable(gl.STENCIL_TEST);

      // Clear the whole stencil buffer to 0 regardless of any active scissor,
      // then restore the scissor state for the shape/content draws.
      gl.disable(gl.SCISSOR_TEST);
      gl.clearStencil(0);
      gl.clear(gl.STENCIL_BUFFER_BIT);
      this._applyClipState();
    }

    // Increment the stencil where the shape covers the already-valid region
    // (EQUAL depth). Color/depth writes off so only the stencil is touched.
    gl.colorMask(false, false, false, false);
    gl.stencilFunc(gl.EQUAL, depth, 0xff);
    gl.stencilOp(gl.KEEP, gl.KEEP, gl.INCR);

    this._stencilClipper.draw(this, shape, transform);

    gl.colorMask(true, true, true, true);

    state.depth = depth + 1;
    state.stack.push({ shape, transform: new Matrix().copy(transform) });

    // Content now passes only where the stencil equals the new depth.
    gl.stencilFunc(gl.EQUAL, state.depth, 0xff);
    gl.stencilOp(gl.KEEP, gl.KEEP, gl.KEEP);

    return this;
  }

  public popStencilClip(): this {
    const target = this._renderTarget;
    const state = this._getStencilState(target);
    const entry = state.stack.pop();

    if (entry === undefined) {
      return this;
    }

    this._flushActiveRenderer();
    this._setActiveRenderer(null);

    const gl = this._context;
    const depth = state.depth;

    // Decrement the region this clip incremented, restoring the outer level.
    gl.colorMask(false, false, false, false);
    gl.stencilFunc(gl.EQUAL, depth, 0xff);
    gl.stencilOp(gl.KEEP, gl.KEEP, gl.DECR);

    this._stencilClipper.draw(this, entry.shape, entry.transform);

    gl.colorMask(true, true, true, true);

    state.depth = depth - 1;
    this._applyStencilState(target);

    return this;
  }

  public composeWithAlphaMask(
    content: Texture | RenderTexture,
    mask: Texture | RenderTexture,
    x: number,
    y: number,
    width: number,
    height: number,
    blendMode: BlendModes,
  ): this {
    if (this._multiAttachmentTarget) {
      assertSingleAttachmentCompose(
        'Alpha-mask compositing',
        (this._renderTarget as MultiRenderTarget).attachments.length,
        RenderBackendType.WebGl2,
      );
    }

    if (width <= 0 || height <= 0) {
      return this;
    }

    // Flush any in-progress drawable batch so the compositor draws on
    // top of fully-committed render state, not in the middle of a batch.
    this._flushActiveRenderer();
    this._setActiveRenderer(null);

    if (!this._maskCompositorConnected) {
      this._maskCompositor.connect(this);
      this._maskCompositorConnected = true;
    }

    this._maskCompositor.compose(this, content, mask, x, y, width, height, blendMode);

    return this;
  }

  public composeWithBackdropBlend(source: RenderTexture, x: number, y: number, width: number, height: number, mode: BlendModes): this {
    if (this._multiAttachmentTarget) {
      assertSingleAttachmentCompose(
        'Backdrop-blend compositing',
        (this._renderTarget as MultiRenderTarget).attachments.length,
        RenderBackendType.WebGl2,
      );
    }

    if (width <= 0 || height <= 0) {
      return this;
    }

    this._flushActiveRenderer();
    this._setActiveRenderer(null);

    if (!this._backdropBlendCompositorConnected) {
      this._backdropBlendCompositor.connect(this);
      this._backdropBlendCompositorConnected = true;
    }

    this._backdropBlendCompositor.compose(this, source, x, y, width, height, mode);

    return this;
  }

  /**
   * Return the GL framebuffer for `target`, preparing the render-target state so
   * the texture is attached. Used internally by {@link WebGl2BackdropBlendCompositor}
   * for framebuffer blits. Null for the root (default) framebuffer.
   * @internal
   */
  public _renderTargetFramebuffer(target: RenderTarget): WebGLFramebuffer | null {
    return this._prepareRenderTarget(target).framebuffer;
  }

  /**
   * Re-bind the currently active render target as the GL DRAW framebuffer and
   * restore the viewport. Called by {@link WebGl2BackdropBlendCompositor} after
   * it unbinds the framebuffer for a blit operation.
   * @internal
   */
  public _rebindActiveTarget(): void {
    // The compositor issued raw gl.bindFramebuffer calls for the blit, so the
    // cached binding no longer reflects GL state; force `_bindRenderTarget` to
    // reissue the bind instead of skipping it as a no-op.
    this._boundFramebuffer = null;
    this._bindRenderTarget(this._renderTarget);
  }

  /**
   * Whether a {@link RenderTexture} of this color format can be rendered into
   * on this context. `'rgba8'` is always supported; the float formats require
   * the `EXT_color_buffer_float` WebGL2 extension. Callers should check this
   * before allocating a float target and fall back to `'rgba8'` themselves.
   */
  public getColorFormatCapabilities(format: ColorTextureFormat): ColorFormatCapabilities {
    switch (format) {
      case TextureFormat.Rgba8:
      case TextureFormat.Rgba8Srgb:
        return colorFormatCapabilities(true, true, true, this._sampleCountsFor(format, true));
      case TextureFormat.Rgba16F:
        return colorFormatCapabilities(
          this._floatRenderable,
          true,
          this._floatRenderable,
          this._sampleCountsFor(format, this._floatRenderable),
        );
      case TextureFormat.Rgba32F:
        return colorFormatCapabilities(
          this._floatRenderable,
          this._float32Filterable,
          this._floatRenderable && this._float32Blendable,
          this._sampleCountsFor(format, this._floatRenderable),
        );
    }
  }

  /**
   * Sample counts this context reports for `format` as a multisample colour
   * attachment, ascending and always containing `1`.
   *
   * Asked of the driver once per format through `getInternalformatParameter`,
   * the query the spec defines for sized renderbuffer formats, and cached until
   * the context is lost - a restored context can report a different set. A
   * format this context cannot render into is not queried at all: the query is
   * an error for a non-renderable internal format, and the answer would be
   * `1` regardless.
   */
  private _sampleCountsFor(format: ColorTextureFormat, renderable: boolean): readonly number[] {
    if (!renderable) {
      return singleSampleCount;
    }

    const cached = this._sampleCountsByFormat.get(format);

    if (cached !== undefined) {
      return cached;
    }

    const gl = this._context;

    // A lost context answers nothing worth caching; the restore path drops the
    // cache and the next query re-probes the fresh device.
    if (this._contextLost) {
      return singleSampleCount;
    }

    const counts = normalizeSampleCounts(
      gl.getInternalformatParameter(gl.RENDERBUFFER, webgl2DataTextureFormat(format).internalFormat, gl.SAMPLES),
    );

    this._sampleCountsByFormat.set(format, counts);

    return counts;
  }

  /**
   * Publish a multisample target's current frame into the texture everything
   * samples it through.
   *
   * A no-op for a single-sample target, for one that was never drawn into, and
   * for one already resolved since its last draw. Depth and stencil stay
   * multisample: `blitFramebuffer` cannot resolve them - a depth/stencil blit
   * requires both sides at the same sample count - and nothing downstream of
   * the resolve reads either, so the scene's own clipping is all that depends
   * on them.
   */
  public resolveRenderTarget(target: RenderTarget): void {
    const state = this._renderTargetStates.get(target);

    if (state === null || state === undefined) {
      return;
    }

    if (state.multisampleColor === null || state.resolveFramebuffer === null || state.framebuffer === null || !state.multisampleDirty) {
      return;
    }

    const gl = this._context;

    // Draws into the target are batched against its own framebuffer, so the
    // batch has to reach the renderbuffer before it is read.
    this._flushActiveRenderer();

    const width = state.multisampleWidth;
    const height = state.multisampleHeight;
    const previousFramebuffer = this._boundFramebuffer;

    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, state.framebuffer);
    gl.readBuffer(gl.COLOR_ATTACHMENT0);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, state.resolveFramebuffer);
    gl.blitFramebuffer(0, 0, width, height, 0, 0, width, height, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    gl.bindFramebuffer(gl.FRAMEBUFFER, previousFramebuffer);
    this._boundFramebuffer = previousFramebuffer;
    state.multisampleDirty = false;
  }

  public supportsColorFormat(format: ColorTextureFormat): boolean {
    return this.getColorFormatCapabilities(format).renderable;
  }

  public supportsReadbackFormat(format: ColorTextureFormat): boolean {
    return this.supportsColorFormat(format);
  }

  public readPixels(
    source: RenderTexture,
    x: number,
    y: number,
    width: number,
    height: number,
    dataType?: 'uint8',
  ): Promise<Uint8ClampedArray>;
  public readPixels(source: RenderTexture, x: number, y: number, width: number, height: number, dataType: 'float32'): Promise<Float32Array>;
  public readPixels(
    source: RenderTexture,
    x: number,
    y: number,
    width: number,
    height: number,
    dataType: PixelDataType,
  ): Promise<PixelArray>;
  public readPixels(
    source: RenderTexture,
    x: number,
    y: number,
    width: number,
    height: number,
    dataType: PixelDataType = 'uint8',
  ): Promise<PixelArray> {
    this.flushPending();

    const gl = this._context;
    const rows = createPixelArray(width * height * 4, dataType);

    this._withReadFramebuffer(source, () => {
      // GL addresses pixels from the bottom-left, so the requested top-down
      // rectangle starts this far up, and the rows arrive in reverse order.
      gl.readPixels(x, source.height - (y + height), width, height, gl.RGBA, dataType === 'float32' ? gl.FLOAT : gl.UNSIGNED_BYTE, rows);
    });

    this._accountant.recordDownload(rows.byteLength);

    return Promise.resolve(flipRowsInPlace(rows, width, height));
  }

  public createPixelReadback(
    source: RenderTexture,
    x: number,
    y: number,
    width: number,
    height: number,
    slots: number,
    dataType?: 'uint8',
  ): PixelReadback;
  public createPixelReadback(
    source: RenderTexture,
    x: number,
    y: number,
    width: number,
    height: number,
    slots: number,
    dataType: 'float32',
  ): PixelReadback<Float32Array>;
  public createPixelReadback(
    source: RenderTexture,
    x: number,
    y: number,
    width: number,
    height: number,
    slots: number,
    dataType: PixelDataType,
  ): PixelReadback<PixelArray>;
  public createPixelReadback(
    source: RenderTexture,
    x: number,
    y: number,
    width: number,
    height: number,
    slots: number,
    dataType: PixelDataType = 'uint8',
  ): PixelReadback<PixelArray> {
    const readback = new WebGl2PixelReadback(this._pixelReadbackHost(), source, x, y, width, height, slots, dataType);

    this._pixelReadbacks.add(readback);

    return readback;
  }

  private _pixelReadbackHost(): WebGl2PixelReadbackHost {
    return (this._pixelReadbackHostInstance ??= {
      gl: this._context,
      accountant: this._accountant,
      isContextLost: () => this._contextLost,
      flushDraws: () => this._flushActiveRenderer(),
      withReadFramebuffer: (source, body) => this._withReadFramebuffer(source, body),
      forgetPixelReadback: readback => {
        this._pixelReadbacks.delete(readback);
      },
    });
  }

  /**
   * Run `body` with `source` attached to the read framebuffer, then restore
   * the previous binding. A read borrows its own framebuffer rather than a
   * render target's: the target states cache which textures are attached to
   * theirs, and attaching for a read would leave that cache describing
   * something else. A multisample target is resolved first - the texture a
   * read attaches to is its resolve destination, not what was drawn into.
   */
  private _withReadFramebuffer(source: RenderTexture, body: () => void): void {
    const gl = this._context;
    // A multisample target's texture only holds the last resolve, so a read
    // that skipped an un-resolved frame would answer with the previous one.
    this.resolveRenderTarget(source);
    const handle = this._syncTexture(source).handle;
    const framebuffer = (this._readbackFramebuffer ??= gl.createFramebuffer());
    const previousFramebuffer = this._boundFramebuffer;

    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, handle, 0);

    try {
      body();
    } finally {
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, null, 0);
      gl.bindFramebuffer(gl.FRAMEBUFFER, previousFramebuffer);
      this._boundFramebuffer = previousFramebuffer;
    }
  }

  public acquireRenderTexture(width: number, height: number, format?: ColorTextureFormat): RenderTexture {
    return this._renderTexturePool.acquire(width, height, format);
  }

  public releaseRenderTexture(texture: RenderTexture): this {
    this._renderTexturePool.release(texture);

    return this;
  }

  public trimRenderTexturePool(): this {
    this._renderTexturePool.destroy();

    return this;
  }

  public setView(view: View | null): this {
    // Only flush the open batch when the view actually changes. The unconditional
    // flush forced one draw call per render() call (each render() re-applies the
    // same camera view), defeating cross-call batching.
    if (this._renderTarget.view !== view) {
      this._flushActiveRenderer();
    }

    this._renderTarget.setView(view);
    this._bindRenderTarget(this._renderTarget);

    return this;
  }

  public bindVertexArrayObject(vao: WebGl2VertexArrayObject | null): this {
    if (this._vao !== vao) {
      if (vao) {
        // Binding a VAO implicitly replaces the previous binding. Only when
        // switching to "no VAO" do we explicitly unbind - unbinding the old VAO
        // *after* binding the new one would leave the GL default (null) VAO
        // bound and silently break the next draw (a renderer/clip VAO switch).
        vao.bind();
      } else {
        this._vao?.unbind();
      }

      this._vao = vao;
    }

    return this;
  }

  public bindShader(shader: WebGl2Shader | null): this {
    const revision = shader?._connectionRevision ?? -1;

    if (this._shader !== shader || this._shaderConnectionRevision !== revision) {
      if (this._shader) {
        this._shader.unbind();
        this._shader = null;
      }

      this._shaderConnectionRevision = -1;

      if (shader) {
        shader.bind();
      }

      this._shader = shader;
      this._shaderConnectionRevision = revision;
    }

    return this;
  }

  public bindTexture(texture: Texture | RenderTexture | null, unit?: number): this {
    if (unit !== undefined) {
      this._setTextureUnit(unit);
    }

    if (texture === null) {
      this._bindTextureHandle(null);
      this._setDefaultSampler(null);

      return this;
    }

    // `_syncTexture` performs the bind itself (through the same per-unit cache)
    // because its parameter and upload calls act on whatever is bound to the
    // active unit - binding a second time here would only duplicate GL work.
    const state = this._syncTexture(texture);

    this._setDefaultSampler(state.sampler ?? null);

    return this;
  }

  /**
   * Whether the draw shader must associate straight samples with alpha.
   * Managed pixel uploads and browser sources are associated during upload.
   * Compressed straight samples retain their declared association until drawing.
   * Part of the renderer SDK contract for extension renderers.
   */
  public shouldPremultiplyTextureSample(texture: Texture | RenderTexture): boolean {
    if (texture instanceof RenderTexture || texture.alphaMode === 'premultiplied') {
      return false;
    }

    // Compressed bytes cannot be normalized at upload; their DFD association governs the sample instead.
    if (texture.compressed !== null) {
      return texture.colorSpace !== 'none';
    }

    if (!texture.premultiplyAlpha) {
      return false;
    }

    return !this._needsColorNormalization(texture) && texture.source === null;
  }

  /**
   * Whether the native storage emulates an opaque source using alpha-bearing
   * storage. WebGL2 has native RGB block formats, so its sampled alpha already
   * has the correct value. Part of the renderer SDK color-sampling contract.
   */
  public shouldForceOpaqueTextureSample(_texture: Texture | RenderTexture): boolean {
    return false;
  }

  /** Bind a material's base-texture sampler override to one texture unit. Part of the renderer SDK contract for extension renderers. */
  public bindMaterialSampler(options: SamplerOptions, unit: number): this {
    this._context.bindSampler(unit, this._getSampler(options));
    this._samplerOverrides[unit] = true;

    return this;
  }

  private _getSampler(options: SamplerOptions): WebGLSampler {
    const key = samplerStateKey(options.scaleMode, options.wrapMode);
    let sampler = this._materialSamplers.get(key);

    if (sampler === undefined) {
      const gl = this._context;
      const created = gl.createSampler();

      if (created === null) {
        throw new Error('WebGl2Backend: could not create a material sampler.');
      }

      gl.samplerParameteri(created, gl.TEXTURE_MAG_FILTER, baseScaleFilter(options.scaleMode));
      gl.samplerParameteri(created, gl.TEXTURE_MIN_FILTER, options.scaleMode);
      gl.samplerParameteri(created, gl.TEXTURE_WRAP_S, options.wrapMode);
      gl.samplerParameteri(created, gl.TEXTURE_WRAP_T, options.wrapMode);
      this._materialSamplers.set(key, created);
      sampler = created;
    }

    return sampler;
  }

  /** Restore a texture unit to its texture-owned sampler state. Part of the renderer SDK contract for extension renderers. */
  public unbindMaterialSampler(unit: number): this {
    this._context.bindSampler(unit, this._defaultSamplers[unit] ?? null);
    this._samplerOverrides[unit] = false;

    return this;
  }

  /**
   * Make `unit` the active texture unit through the backend's unit cache.
   *
   * Renderers that bind a *raw* `WebGLTexture` to a unit (e.g. the text
   * renderer's private node-data texture) must route the unit switch through
   * here instead of calling `gl.activeTexture` directly - otherwise the cache
   * goes stale and a later {@link bindTexture} can skip its own `activeTexture`
   * call, binding to the wrong unit. Bind the handle itself with
   * {@link bindRawTexture} rather than `gl.bindTexture`, so the per-unit bind
   * cache keeps mirroring GL.
   * @internal
   */
  public setActiveTextureUnit(unit: number): this {
    this._setTextureUnit(unit);

    return this;
  }

  /**
   * Bind a raw `WebGLTexture` (or `null`) to the active texture unit through
   * the backend's per-unit bind cache.
   *
   * For renderer-private handles that have no user-side {@link Texture} - the
   * text renderer's node-data texture is the only one today. Going through here
   * instead of `gl.bindTexture` keeps the cache coherent: the backend both
   * skips a redundant re-bind of this handle and still re-binds when a managed
   * texture has to take the unit back.
   *
   * A raw handle deleted behind the cache's back needs no notification: GL
   * unbinds it everywhere, and a deleted `WebGLTexture` can never be handed out
   * again, so a slot still naming it can only ever cost one redundant bind -
   * never suppress a needed one.
   * @internal
   */
  public bindRawTexture(handle: WebGLTexture | null): this {
    this._bindTextureHandle(handle);
    this._setDefaultSampler(null);

    return this;
  }

  /** Part of the renderer SDK contract for extension renderers. */
  public bindTransformBufferTexture(unit: number, minCount: number): this {
    const requiredCount = Math.max(1, minCount);
    const transformTexture = this._transformTexture;
    // Rows are packed several per texture line, so a row index is not the y
    // coordinate: the store scales to `rowsPerLine * MAX_TEXTURE_SIZE` rows
    // instead of stopping dead at MAX_TEXTURE_SIZE. Throws (rather than
    // rendering black off an incomplete texture) if even that is exceeded.
    // Rebuilt only when the buffer's capacity changes - this runs per flush.
    let layout = this._transformTextureLayout;

    if (layout?.rowCapacity !== this._transformBuffer.capacity) {
      layout = createTransformTextureLayout(this._transformBuffer.capacity, this._maxTextureSize);
      this._transformTextureLayout = layout;
    }

    if (
      transformTexture?.height !== layout.transformHeight ||
      transformTexture.width !== layout.transformWidth ||
      transformTexture.buffer !== this._transformBuffer.data
    ) {
      transformTexture?.destroy();

      this._transformTexture = new DataTexture({
        width: layout.transformWidth,
        height: layout.transformHeight,
        format: TextureFormat.Rgba32F,
        data: this._transformBuffer.data,
      });
      this._transformTextureHash = 0;
      this._transformTextureCount = -1;
    }

    // Tint's capacity always grows in lockstep with the transform buffer (see
    // TransformBuffer._ensureCapacity), so the same capacity check catches
    // both a first bind and a growth - no separate dirty-hash tracking needed;
    // both textures upload from the one dirty-range consumption below.
    const tintTexture = this._tintTexture;

    if (
      tintTexture?.height !== layout.tintHeight ||
      tintTexture.width !== layout.tintWidth ||
      tintTexture.buffer !== this._transformBuffer.tintData
    ) {
      tintTexture?.destroy();

      this._tintTexture = new DataTexture({
        width: layout.tintWidth,
        height: layout.tintHeight,
        format: TextureFormat.Rgba8,
        data: this._transformBuffer.tintData,
      });
    }

    const snapshot = this._transformBuffer.commitSnapshot(requiredCount);
    const nextTransformTexture = this._transformTexture;
    const nextTintTexture = this._tintTexture;

    if (nextTransformTexture === null || nextTintTexture === null) {
      throw new Error('Transform texture must be initialized before binding.');
    }

    // A skipped flush (all three guards false) leaves the dirty range uncleared
    // until the next begin(). Safe: every write() mixes its slot into _frameHash,
    // so a non-empty dirty range always coincides with snapshot.changed = true -
    // the upload branch is always taken before any dirty rows could be stale.
    if (snapshot.changed || snapshot.count !== this._transformTextureCount || snapshot.hash !== this._transformTextureHash) {
      // Upload only the rows actually written since the last upload (delta), so
      // barrier-heavy frames don't re-upload the whole growing buffer. A reused
      // slot below the high-water mark is in the dirty range, so it re-uploads.
      // Single consumption feeds BOTH textures - consumeDirtyRange clears the
      // range as a side effect, so it must only be called once per flush.
      const { firstRow, rowCount } = this._transformBuffer.consumeDirtyRange(snapshot.count);

      if (rowCount > 0) {
        // A logical row range maps to a texel rect, not a band of texture rows:
        // a range inside one texture line uploads exactly its texels, and one
        // that spans lines widens to whole lines so the upload keeps the
        // contiguous full-width fast path.
        const transformRect = transformTextureRect(layout, firstRow, rowCount, this._transformRectScratch);
        const tintRect = tintTextureRect(layout, firstRow, rowCount, this._tintRectScratch);

        nextTransformTexture.commitRect(transformRect.x, transformRect.y, transformRect.width, transformRect.height);
        nextTintTexture.commitRect(tintRect.x, tintRect.y, tintRect.width, tintRect.height);
        this._transformBuffer.recordUpload(rowCount);
      }

      this._transformTextureCount = snapshot.count;
      this._transformTextureHash = snapshot.hash;
    }

    return this.bindTexture(nextTransformTexture, unit);
  }

  /**
   * Bind the tint texture (uploaded as part of {@link bindTransformBufferTexture},
   * which must be called first this flush) to `unit`. Only renderers that read
   * per-node tint from the shared buffer (sprite, mesh) call this.
   * @internal
   */
  public bindTintBufferTexture(unit: number): this {
    const tintTexture = this._tintTexture;

    if (tintTexture === null) {
      throw new Error('Tint texture must be initialized (via bindTransformBufferTexture) before binding.');
    }

    return this.bindTexture(tintTexture, unit);
  }

  public setBlendMode(blendMode: BlendModes | null): this {
    if (blendMode !== null) {
      this._assertTargetBlendable(this._renderTarget);
    }

    if (blendMode !== this._blendMode) {
      this._blendMode = blendMode;
      this._applyBlendMode(blendMode, null, 0);
    }

    return this;
  }

  /**
   * Give each colour attachment of the bound target its own blend state for the
   * draws that follow, from `modes` read in attachment order. An attachment
   * past the end of `modes` blends with `fallback`, which is what the draw
   * would have used anyway; entries past the target's attachment count are
   * ignored.
   *
   * Pass `null` for `modes` to return to one blend state for the whole draw.
   * Callers own that restore: indexed blend state outlives the draw that set it
   * and {@link setBlendMode} would not notice, so everything drawn afterwards
   * keeps blending per attachment.
   *
   * Throws a {@link RenderError} when the modes in force differ from one
   * another and the context has no `OES_draw_buffers_indexed` - check
   * {@link supportsPerAttachmentBlend} first. Modes that all agree are applied
   * as one whole-draw blend state and need no extension.
   *
   * Part of the renderer SDK contract for extension renderers.
   */
  public setAttachmentBlendModes(modes: readonly BlendModes[] | null, fallback: BlendModes): this {
    this._assertTargetBlendable(this._renderTarget);

    if (modes === null) {
      // `fallback` and not only the cached mode: a renderer that set indexed
      // state without a whole-draw `setBlendMode` first leaves the cache at
      // `null`, which the setter would answer with no GL call at all.
      return this._clearAttachmentBlendModes(this._blendMode ?? fallback);
    }

    const attachments = this._multiAttachmentTarget ? (this._renderTarget as MultiRenderTarget).attachments.length : 1;

    if (!attachmentBlendModesDiffer(modes, attachments, fallback)) {
      // Nothing to distinguish, so this is an ordinary blend state - and a
      // device without the extension can still draw it.
      const single = modes[0] ?? fallback;

      this._clearAttachmentBlendModes(single);

      return this.setBlendMode(single);
    }

    const extension = this._indexedBlendExtension;

    if (extension === null) {
      // Reached only by a caller that skipped the drawable-level guard: the
      // backend entry points refuse such a draw before any state moves.
      throw new RenderError({
        code: 'unsupported-format',
        backendType: RenderBackendType.WebGl2,
        message:
          `Blending the ${attachments} colour attachments of a draw differently needs the WebGL2 extension 'OES_draw_buffers_indexed', which this context does not support. ` +
          'Check backend.supportsPerAttachmentBlend, and give every attachment the same blend mode where it is false.',
      });
    }

    for (let index = 0; index < attachments; index++) {
      this._applyBlendMode(modes[index] ?? fallback, extension, index);
    }

    this._attachmentBlendActive = true;

    return this;
  }

  /** Put `restore` back in force as one whole-draw blend state after an indexed draw. */
  private _clearAttachmentBlendModes(restore: BlendModes | null): this {
    if (!this._attachmentBlendActive) {
      return this;
    }

    this._attachmentBlendActive = false;
    // Uncached first: `_blendMode` still names the mode in force before the
    // indexed calls, so the setter would skip the very call that resets them.
    this._blendMode = null;

    return this.setBlendMode(restore);
  }

  /**
   * Apply one blend mode's fixed-function state, to a single draw buffer when
   * `extension` is given and to all of them at once when it is `null`.
   */
  private _applyBlendMode(blendMode: BlendModes | null, extension: OES_draw_buffers_indexed | null, attachment: number): void {
    const gl = this._context;
    let srcRgb: GLenum;
    let dstRgb: GLenum;
    let srcAlpha: GLenum;
    let dstAlpha: GLenum;

    // RGB and alpha need independent factors - fixed-function source-over
    // coverage (as + ad*(1-as)) is not the same expression as most of these
    // modes' RGB equations - so every case is `blendFuncSeparate`, never the
    // single-pair `blendFunc` that applies one factor pair to both.
    switch (blendMode) {
      case BlendModes.Additive:
        srcRgb = gl.ONE;
        dstRgb = gl.ONE;
        srcAlpha = gl.ONE;
        dstAlpha = gl.ONE_MINUS_SRC_ALPHA;
        break;
      case BlendModes.Subtract:
        srcRgb = gl.ZERO;
        dstRgb = gl.ONE_MINUS_SRC_COLOR;
        // Destination alpha is preserved exactly: this mode only attenuates
        // RGB (Cd*(1-Cs), not arithmetic subtraction), and has no coverage of
        // its own to composite over the destination with.
        srcAlpha = gl.ZERO;
        dstAlpha = gl.ONE;
        break;
      case BlendModes.Multiply:
        srcRgb = gl.DST_COLOR;
        dstRgb = gl.ONE_MINUS_SRC_ALPHA;
        // Source-over coverage. This RGB shortcut (Cs*Cd + Cd*(1-as)) is exact
        // only against an opaque destination; a translucent destination needs
        // the backdrop-aware compositor's full W3C formula.
        srcAlpha = gl.ONE;
        dstAlpha = gl.ONE_MINUS_SRC_ALPHA;
        break;
      case BlendModes.Screen:
        srcRgb = gl.ONE;
        dstRgb = gl.ONE_MINUS_SRC_COLOR;
        srcAlpha = gl.ONE;
        dstAlpha = gl.ONE_MINUS_SRC_ALPHA;
        break;
      default:
        srcRgb = gl.ONE;
        dstRgb = gl.ONE_MINUS_SRC_ALPHA;
        srcAlpha = gl.ONE;
        dstAlpha = gl.ONE_MINUS_SRC_ALPHA;
        break;
    }

    if (extension === null) {
      gl.blendEquation(gl.FUNC_ADD);
      gl.blendFuncSeparate(srcRgb, dstRgb, srcAlpha, dstAlpha);

      return;
    }

    extension.blendEquationSeparateiOES(attachment, gl.FUNC_ADD, gl.FUNC_ADD);
    extension.blendFuncSeparateiOES(attachment, srcRgb, dstRgb, srcAlpha, dstAlpha);
  }

  private _setTextureUnit(unit: number): void {
    if (this._textureUnit !== unit) {
      const gl = this._context;

      this._textureUnit = unit;

      gl.activeTexture(gl.TEXTURE0 + unit);
    }
  }

  private _setDefaultSampler(sampler: WebGLSampler | null): void {
    const unit = this._textureUnit;

    if ((this._defaultSamplers[unit] ?? null) !== sampler) {
      this._defaultSamplers[unit] = sampler;

      if (this._samplerOverrides[unit] !== true) {
        this._context.bindSampler(unit, sampler);
      }
    }
  }

  /**
   * Bind `handle` to the active texture unit, skipping the call when GL already
   * has it there. Per-unit rather than global: the same handle legitimately
   * occupies several units at once (batched sprite slots), so a single
   * last-bound slot would either miss those binds or suppress needed ones.
   */
  private _bindTextureHandle(handle: WebGLTexture | null): void {
    const unit = this._textureUnit;

    if (this._boundHandles[unit] === handle) {
      return;
    }

    this._context.bindTexture(this._context.TEXTURE_2D, handle);
    this._boundHandles[unit] = handle;
  }

  /**
   * Unbind this target's color and depth textures from any sampler unit still holding
   * them.
   *
   * A texture bound to a sampled unit while it is the framebuffer's colour
   * attachment is a feedback loop: GL raises `INVALID_OPERATION` and drops the
   * whole draw, silently as far as the caller is concerned. The binding does
   * not have to come from the draw being made - a filter that sampled this
   * target earlier leaves its unit bound, and the next frame's render INTO the
   * target is the one that disappears. Nothing that renders can know which
   * units some earlier pass left behind, so the release belongs here, where
   * the target becomes a destination.
   *
   * Costs a loop over the units and one GL call per unit that actually held
   * the texture, which is none in the ordinary case.
   */
  private _releaseSampledAttachments(state: ManagedRenderTargetState): void {
    const attached = state.attachedTextures;
    const boundHandles = this._boundHandles;
    const activeUnit = this._textureUnit;

    const attachmentCount = attached.length + (state.depthStencilTexture === null ? 0 : 1);

    for (let index = 0; index < attachmentCount; index++) {
      const handle = index === attached.length ? state.depthStencilTexture : attached[index];

      if (handle === null || handle === undefined) {
        continue;
      }

      for (let unit = 0; unit < boundHandles.length; unit++) {
        if (boundHandles[unit] !== handle) {
          continue;
        }

        // Through the unit cache rather than around it: the binding that is
        // gone from GL has to be gone from the cache as well, or the next
        // sampler set up on this unit would skip a bind GL still needs.
        this._setTextureUnit(unit);
        this._bindTextureHandle(null);
      }
    }

    // Whoever called this was pointed at a unit of their own; sweeping is not
    // a reason to leave them pointed somewhere else.
    this._setTextureUnit(activeUnit);
  }

  /**
   * Drop every cached binding of `handle`. Deleting a texture unbinds it from
   * every unit of the current context (GL spec), so the cache has to follow
   * without issuing any GL call of its own.
   */
  private _forgetTextureHandle(handle: WebGLTexture): void {
    const boundHandles = this._boundHandles;

    for (let unit = 0; unit < boundHandles.length; unit++) {
      if (boundHandles[unit] === handle) {
        boundHandles[unit] = null;
      }
    }
  }

  /**
   * A render-target write into an `Rgba8Srgb` attachment - including a clear -
   * hardware-encodes its input, exactly as a fragment shader output does (see
   * `colorShaderSourcesGlsl`'s `linearToSrgb`). `Color`'s RGB fields are
   * sRGB-authored bytes, so an unconverted `gl.clearColor` call would be
   * hardware-encoded a SECOND time - decode first so a clear and an authored
   * draw of the same nominal color agree.
   */
  private _isSrgbTarget(target: RenderTarget): boolean {
    return target instanceof RenderTexture && target.format === TextureFormat.Rgba8Srgb;
  }

  private _applyClearColor(color: Color, isSrgb: boolean): void {
    const gl = this._context;

    this._clearColor.copy(color);
    this._clearColorSrgb = isSrgb;

    if (isSrgb) {
      const linear = this._clearColorLinearScratch;

      color.writeLinear(linear);
      gl.clearColor(linear[0]!, linear[1]!, linear[2]!, linear[3]!);

      return;
    }

    gl.clearColor(color.r / 255, color.g / 255, color.b / 255, color.a);
  }

  public setClearColor(color: Color): this {
    const isSrgb = this._isSrgbTarget(this._renderTarget);

    if (!this._clearColor.equals(color) || isSrgb !== this._clearColorSrgb) {
      this._applyClearColor(color, isSrgb);
    }

    return this;
  }

  public clear(color?: Color): this {
    const gl = this._context;

    if (color) {
      this.setClearColor(color);
    } else {
      // No new color, but the active target's sRGB-ness may have changed
      // since the last resolved `gl.clearColor` (e.g. a `setRenderTarget`
      // with no accompanying `clear(color)`) - re-resolve against it.
      const isSrgb = this._isSrgbTarget(this._renderTarget);

      if (isSrgb !== this._clearColorSrgb) {
        this._applyClearColor(this._clearColor, isSrgb);
      }
    }

    this._bindRenderTarget(this._renderTarget);
    // A scissored clear leaves the pixels outside the clip as they were.
    markClearCoverage(this._renderTarget, this._clearColor.a >= 1 && this._clipDepth === 0, this._opaqueClearedTargets);

    let colorBit: number = gl.COLOR_BUFFER_BIT;

    if (this._renderTarget instanceof MultiRenderTarget) {
      this._clearAttachments(this._renderTarget);
      colorBit = 0;
    }

    if (!this._renderTarget.hasDepth) {
      if (colorBit !== 0) {
        gl.clear(colorBit);
      }

      return this;
    }

    // A depth attachment that is read back has to start each frame at the far
    // plane, and `clear` ignores DEPTH_TEST but obeys the depth mask - so the
    // mask goes up for the call whatever the current draw state is.
    if (!this._depthWriteEnabled) {
      gl.depthMask(true);
    }

    gl.clear(colorBit | gl.DEPTH_BUFFER_BIT);

    if (!this._depthWriteEnabled) {
      gl.depthMask(false);
    }

    return this;
  }

  /**
   * `gl.clear` writes one clear color into every draw buffer, but the
   * attachments of one multi-attachment target may mix formats, and only the
   * `Rgba8Srgb` ones need the linear-decoded value - so each slot is cleared on
   * its own.
   */
  private _clearAttachments(target: MultiRenderTarget): void {
    const gl = this._context;
    const value = this._clearColorLinearScratch;
    const color = this._clearColor;

    for (let index = 0; index < target.attachments.length; index++) {
      if (this._isSrgbTarget(target.attachments[index]!)) {
        color.writeLinear(value);
      } else {
        value[0] = color.r / 255;
        value[1] = color.g / 255;
        value[2] = color.b / 255;
        value[3] = color.a;
      }

      gl.clearBufferfv(gl.COLOR, index, value);
    }
  }

  /**
   * Turn depth writes on or off for the draws that follow.
   *
   * The comparison stays "always pass", so this never changes what is visible -
   * it only decides whether a draw's depth reaches the target's depth
   * attachment. On a target without one the writes go nowhere.
   *
   * Callers own the restore: turn it back off after the draws that need it, or
   * everything drawn afterwards writes depth too.
   *
   * Part of the renderer SDK contract for extension renderers.
   */
  public setDepthWrite(enabled: boolean): this {
    const active = enabled && this._renderTarget.hasDepth;

    this._setDepthState(active, active, 'always');

    return this;
  }

  /** Apply material depth/culling state; null restores ordinary 2D painter state. */
  public setPipelineState(state: PipelineState | null): this {
    const resolved = state ?? defaultPipelineState;
    const hasDepth = this._renderTarget.hasDepth;
    const write = hasDepth && resolved.depthWrite;
    const test = hasDepth && (resolved.depthTest || write);
    const compare = resolved.depthTest ? resolved.depthCompare : 'always';
    const gl = this._context;

    this._setDepthState(write, test, compare);

    if (resolved.cullMode !== this._cullMode) {
      this._cullMode = resolved.cullMode;

      if (resolved.cullMode === 'none') {
        gl.disable(gl.CULL_FACE);
      } else {
        gl.enable(gl.CULL_FACE);
        gl.cullFace(resolved.cullMode === 'back' ? gl.BACK : gl.FRONT);
      }
    }

    if (resolved.frontFace !== this._frontFace) {
      this._frontFace = resolved.frontFace;
      gl.frontFace(resolved.frontFace === 'ccw' ? gl.CCW : gl.CW);
    }

    return this;
  }

  private _setDepthState(write: boolean, enabled: boolean, compare: PipelineState['depthCompare']): void {
    const gl = this._context;

    if (this._depthWriteEnabled !== write) {
      this._depthWriteEnabled = write;
      gl.depthMask(write);
    }

    if (this._depthTestEnabled !== enabled) {
      this._depthTestEnabled = enabled;

      if (enabled) {
        gl.enable(gl.DEPTH_TEST);
        // Context defaults use LESS; initialize the engine's first enabled test explicitly.
        this._depthCompare = compare;
        gl.depthFunc(this._depthComparison(compare));
      } else {
        gl.disable(gl.DEPTH_TEST);
      }
    } else if (enabled && this._depthCompare !== compare) {
      this._depthCompare = compare;
      gl.depthFunc(this._depthComparison(compare));
    }
  }

  private _depthComparison(compare: PipelineState['depthCompare']): number {
    const gl = this._context;

    switch (compare) {
      case 'never':
        return gl.NEVER;
      case 'less':
        return gl.LESS;
      case 'equal':
        return gl.EQUAL;
      case 'less-equal':
        return gl.LEQUAL;
      case 'greater':
        return gl.GREATER;
      case 'not-equal':
        return gl.NOTEQUAL;
      case 'greater-equal':
        return gl.GEQUAL;
      case 'always':
        return gl.ALWAYS;
    }
  }

  public resize(width: number, height: number): this {
    this._rootRenderTarget.resize(width, height);
    this._rootRenderTarget.updateViewport();
    this._bindRenderTarget(this._renderTarget);

    return this;
  }

  /**
   * Submit queued draws without ending the frame's GPU timing window.
   * Part of the renderer SDK contract. This submits work without waiting for GPU completion.
   */
  public flushPending(): this {
    this._flushActiveRenderer();

    return this;
  }

  /**
   * Execute synchronous native draws on this backend's existing context.
   *
   * Pending engine draws are submitted first. On return or throw, the current
   * engine target, viewport and clips are rebound, the painter pipeline is
   * restored, and shader/vertex bindings are invalidated. Native code must not
   * mutate or delete engine-owned objects, or change framebuffer attachment lists.
   *
   * `textureUnitCount` declares the units native code may touch, starting at zero.
   * Those units are unbound on exit to prevent framebuffer feedback. Omit it to
   * clear all units; a known count bounds the cost of a per-frame extension pass.
   * Nested scopes are rejected because their restoration would interrupt the
   * outer native pipeline. This submits work without waiting for the GPU.
   * @advanced
   */
  public withNativeState<T>(body: (context: WebGL2RenderingContext) => T, textureUnitCount?: number): T {
    if (this._nativeStateActive) {
      throw new Error('WebGl2Backend.withNativeState: native scopes cannot be nested.');
    }

    const gl = this._context;

    if (this._nativeTextureUnits === 0) {
      this._nativeTextureUnits = gl.getParameter(gl.MAX_COMBINED_TEXTURE_IMAGE_UNITS) as number;
    }

    const units = textureUnitCount ?? this._nativeTextureUnits;

    if (!Number.isInteger(units) || units < 0 || units > this._nativeTextureUnits) {
      throw new RangeError('WebGl2Backend.withNativeState: textureUnitCount exceeds the context texture-unit range.');
    }

    this.flushPending();
    const blendMode = this._blendMode;

    this._nativeStateActive = true;

    try {
      return body(gl);
    } finally {
      this._nativeStateActive = false;
      this._restoreNativeState(units, blendMode);
    }
  }

  private _restoreNativeState(textureUnits: number, blendMode: BlendModes | null): void {
    const gl = this._context;

    gl.bindVertexArray(null);
    gl.useProgram(null);
    this._vao = null;
    this._shader = null;
    this._shaderConnectionRevision = -1;

    for (let unit = 0; unit < textureUnits; unit++) {
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, null);
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, null);
      gl.bindTexture(gl.TEXTURE_3D, null);
      gl.bindTexture(gl.TEXTURE_CUBE_MAP, null);
      gl.bindSampler(unit, null);
      this._boundHandles[unit] = null;
      this._defaultSamplers[unit] = null;
      this._samplerOverrides[unit] = false;
    }

    gl.activeTexture(gl.TEXTURE0);
    this._textureUnit = 0;
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    gl.bindBuffer(gl.PIXEL_UNPACK_BUFFER, null);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    gl.pixelStorei(gl.UNPACK_ROW_LENGTH, 0);
    gl.pixelStorei(gl.UNPACK_IMAGE_HEIGHT, 0);
    gl.pixelStorei(gl.UNPACK_SKIP_PIXELS, 0);
    gl.pixelStorei(gl.UNPACK_SKIP_ROWS, 0);
    gl.pixelStorei(gl.UNPACK_SKIP_IMAGES, 0);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.BROWSER_DEFAULT_WEBGL);
    gl.pixelStorei(gl.PACK_ALIGNMENT, 4);
    gl.pixelStorei(gl.PACK_ROW_LENGTH, 0);
    gl.pixelStorei(gl.PACK_SKIP_PIXELS, 0);
    gl.pixelStorei(gl.PACK_SKIP_ROWS, 0);
    gl.colorMask(true, true, true, true);
    gl.stencilMask(0xff);
    gl.depthRange(0, 1);
    gl.clearDepth(1);
    gl.clearStencil(0);
    gl.frontFace(gl.CCW);
    gl.disable(gl.POLYGON_OFFSET_FILL);
    gl.disable(gl.RASTERIZER_DISCARD);
    gl.disable(gl.SAMPLE_ALPHA_TO_COVERAGE);
    gl.disable(gl.SAMPLE_COVERAGE);
    this._setupContext();
    this._attachmentBlendActive = false;
    this._blendMode = blendMode;
    this._applyBlendMode(blendMode, null, 0);

    // A native bind can leave the default framebuffer active while our cache
    // still names the target; invalidate the version too for the root/null case.
    const state = this._renderTargetStates.get(this._renderTarget);

    if (state !== undefined) {
      state.version = -1;
    }

    this._boundFramebuffer = null;
    this._bindRenderTarget(this._renderTarget);
    this._applyClipState();
    this._applyStencilState(this._renderTarget);
  }

  public flush(): this {
    this.flushPending();

    if (this._gpuTimer !== null) {
      this._gpuTimer.endFrame();
      this._stats.gpuFrameTimeMs = this._gpuTimer.lastFrameMs;
    }

    return this;
  }

  /**
   * Active per-group transform for the draws submitted until the next call.
   * `null` means identity (no retained group).
   * Renderers fold it into their vertex stage as `u_group`.
   *
   * Part of the renderer SDK contract for extension renderers.
   */
  public get renderGroupTransform(): Matrix | null {
    return this._renderGroupTransform;
  }

  /**
   * Monotonic stamp bumped on every {@link _setRenderGroupTransform} call.
   * Renderers compare it to skip redundant `u_group` re-staging within an
   * unchanged group scope.
   * @internal
   */
  public get renderGroupTransformId(): number {
    return this._renderGroupTransformId;
  }

  /**
   * Playback hook (RenderPlanPlayer): enter/leave a retained transform group.
   * A group is a flush boundary by design - the pending batch must
   * drain under the OLD group matrix before the new one takes effect.
   * @internal
   */
  public _setRenderGroupTransform(transform: Matrix | null): void {
    this._flushActiveRenderer();
    this._renderGroupTransform = transform;
    this._renderGroupTransformId++;
  }

  // ── Retained instruction-set hooks ────────────────────────────────────────

  /**
   * Whether at least one retained-capture window is open. Read by capable
   * renderers at flush time to hand their packed batch to
   * {@link recordRetainedBatch}, and at render time for the belt-and-braces
   * poison checks.
   *
   * Part of the renderer SDK contract for extension renderers.
   */
  public get _isRetainedCapturing(): boolean {
    return this._retainedCaptures.length > 0;
  }

  /**
   * The innermost open capture's group bundle, or `null` when no capture is
   * open. A renderer that stores its own per-bundle replay state (Text) keys a
   * "already recorded a batch into this window" guard on it, so a second flush
   * into the same window poisons instead of overwriting the first batch's
   * group-owned resources.
   * @internal
   */
  public get _currentRetainedCaptureBundle(): WebGl2RetainedGroupResources | null {
    const captures = this._retainedCaptures;

    return captures.length > 0 ? captures[captures.length - 1]!.bundle : null;
  }

  /**
   * Playback hook (RenderPlanPlayer): a retained group scope starts
   * recording. The pending live batch is flushed first (contract: no batch
   * spans into the capture window), the set's group bundle is (re)used or
   * created, and its contents are rewritten - which bumps the generation, so
   * instructions recorded by any previous capture stop validating.
   * @internal
   */
  public _beginRetainedCapture(set: RetainedInstructionSet): void {
    this._flushActiveRenderer();

    const owned = set.ownedBundle;
    let bundle: WebGl2RetainedGroupResources;

    if (owned instanceof WebGl2RetainedGroupResources && this._retainedBundles.has(owned)) {
      bundle = owned;
    } else {
      // No bundle yet, or one owned by a different backend instance (backend
      // switch): start fresh. The stale bundle stays owned by its backend and
      // is released by that backend's destroy().
      bundle = new WebGl2RetainedGroupResources(destroyed => this._retainedBundles.delete(destroyed));
      this._retainedBundles.add(bundle);
      set.ownedBundle = bundle;
    }

    bundle._beginCapture();
    this._retainedCaptures.push({ set, bundle, payloads: [], instructions: [], poisoned: false });
  }

  /**
   * Playback hook (RenderPlanPlayer): the recording scope's playback ended.
   * The pending batch flushes INTO the still-open captures (the group's
   * trailing draws belong to the set), then this frame finalizes: node
   * indices in the recorded bytes are rebased group-local, the
   * group's shared-buffer transform rows are copied into the group-owned
   * store, the instance bytes upload into the persistent buffer, and each
   * batch gets its offset-based VAO.
   * @internal
   */
  public _endRetainedCapture(set: RetainedInstructionSet): void {
    this._flushActiveRenderer();

    let index = this._retainedCaptures.length - 1;

    while (index >= 0 && this._retainedCaptures[index]!.set !== set) {
      index--;
    }

    if (index === -1) {
      return;
    }

    // In-bounds: found above.
    const frame = this._retainedCaptures.splice(index, 1)[0]!;

    // A lost context can suppress every draw. An empty recording has no batch
    // generation to invalidate on restore and would otherwise replay forever.
    if (this.contextLost) {
      frame.set.append(this._createPoisonInstruction(frame.bundle));

      return;
    }

    if (frame.payloads.length === 0 || frame.poisoned) {
      return;
    }

    const range = this._retainedIndexRange;

    range.min = Number.MAX_SAFE_INTEGER;
    range.max = -1;

    for (const payload of frame.payloads) {
      payload.replayer.scanRetainedNodeIndexRange(payload, range);
    }

    // A group whose every recorded batch opts out of the shared transform
    // buffer (Text bakes world positions into its own instance bytes and reads
    // its style from a private per-node texture - `consumesSharedTransform ===
    // false`) leaves the range empty: there is nothing to rebase or store, but
    // the instance bytes and per-batch VAOs still need finalizing below.
    // Connect first: the group's transform store sizes its textures against the
    // context's MAX_TEXTURE_SIZE, which it can only read once attached.
    frame.bundle._connectDevice(this._context, this._accountant);

    if (range.max >= range.min) {
      for (const payload of frame.payloads) {
        payload.replayer.rebaseRetainedNodeIndices(payload, range.min);
      }

      frame.bundle._storeTransformRows(this._transformBuffer.data, this._transformBuffer.tintData, range.min, range.max - range.min + 1);
    }

    frame.bundle._uploadInstances();

    for (let i = 0; i < frame.payloads.length; i++) {
      // In-bounds: i < length.
      const payload = frame.payloads[i]!;

      payload.vao = frame.bundle._acquireVao(i);
      payload.replayer.configureRetainedVao(payload);
    }

    // Resources are final: stamp this frame's instructions with the bundle's
    // generation (official plan-layer seam). Skipped by the early returns
    // above (context loss, empty range) - unstamped instructions keep the
    // set invalid, which is exactly the wanted failure mode there.
    for (const instruction of frame.instructions) {
      stampRetainedBatchGeneration(instruction);
    }
  }

  /**
   * Record one just-drawn renderer flush into the open capture windows: the
   * instance words are copied once into the INNERMOST frame's bundle, and one
   * batch instruction referencing that bundle is appended to EVERY open
   * frame's set (outer sets hold inner bundles' batches verbatim).
   * Called by capable renderers from `flush()` while a capture is open.
   *
   * `nodeCount` is the batch's `stats.submittedNodes` contribution and defaults
   * to `instanceCount` (one instance is one node). A renderer whose node expands
   * into several instances must pass its own count - see
   * {@link RetainedBatchInstruction.nodeCount}. It is the LAST parameter on
   * purpose: inserting it next to `instanceCount` would silently shift the
   * existing optional trailing arguments at every cross-package call site.
   *
   * Part of the renderer SDK contract for extension renderers.
   */
  public recordRetainedBatch(
    replayer: WebGl2RetainedBatchReplayer,
    words: Uint32Array,
    instanceCount: number,
    blendMode: BlendModes,
    textures: ReadonlyArray<Texture | RenderTexture | null>,
    textureCount: number,
    geometry: WebGl2RetainedGeometryRef | null = null,
    rendererData: unknown = null,
    nodeCount: number = instanceCount,
  ): void {
    const captures = this._retainedCaptures;

    if (captures.length === 0) {
      return;
    }

    // In-bounds: length > 0.
    const innermost = captures[captures.length - 1]!;
    const byteOffset = innermost.bundle._appendInstanceWords(words);
    const boundTextures: Array<Texture | RenderTexture> = [];
    const recordedTextureState: WebGl2RecordedTextureState[] = [];

    for (let i = 0; i < textureCount; i++) {
      // Non-null: slots `0..textureCount-1` are the renderer's bound textures.
      const texture = textures[i]!;

      boundTextures.push(texture);
      // Record-time size/flipY: the packed UV words are normalized against
      // these, so collect-time validation must reject the batch when they
      // move (see _validateRetainedInstructionSet).
      recordedTextureState.push({ width: texture.width, height: texture.height, flipY: texture.flipY });
    }

    const payload: WebGl2RetainedBatchPayload = {
      bundle: innermost.bundle,
      replayer,
      blendMode,
      textures: boundTextures,
      recordedTextureState,
      instanceCount,
      byteOffset,
      geometry,
      rendererData,
      vao: null,
    };

    innermost.payloads.push(payload);

    // Generation is stamped at capture end (official plan-layer seam). On
    // WebGL2 the generation is stable for the whole capture (_beginCapture
    // bumps once, growth is CPU-staged), so end-stamping yields the same
    // value - but a capture that never finalizes (context loss) now leaves
    // the sentinel behind and the set can never validate.
    const instruction: RetainedBatchInstruction = {
      kind: RetainedInstructionKind.Batch,
      bundle: innermost.bundle,
      generation: retainedGenerationUnstamped,
      instanceCount,
      nodeCount,
      drawCalls: 1,
      payload,
    };

    innermost.instructions.push(instruction);

    for (const frameEntry of captures) {
      frameEntry.set.append(instruction);
    }
  }

  /**
   * Invalidate every open capture window by appending an instruction whose
   * recorded generation can never match its bundle - the resulting sets fail
   * collect-time validation forever and the group stays on the (correct)
   * entry-replay tier.
   *
   * Most callers are belt-and-braces for draws the collect-time recordability
   * predicate already excluded, and those never fire on a healthy frame - a
   * renderer whose non-recordable draws are decidable PER DRAWABLE states that
   * through `admitsRetainedRecording` so the capture is never opened at all
   * (mesh geometry storage, the repeating sprite's shader path).
   *
   * One caller is not defensive and DOES fire on healthy frames: the Text
   * renderer poisons when a flush is not a single recordable batch, or when a
   * SECOND Text flush lands in the same window. Neither is a property of any
   * one drawable - both depend on how the frame's draws compose into flushes -
   * so no per-drawable predicate can pre-empt them, and a perfectly ordinary
   * scene reaches this (two overlapping Text nodes split by a sprite in between
   * force two Text flushes into one window, on every frame). Such a group
   * re-records and re-poisons per frame; the tier it lands on is correct, the
   * repeated recording is the waste, and a cheaper form (a veto flag on the set
   * instead of one appended instruction per open capture) is the open follow-up.
   * @internal
   */
  public _poisonRetainedCaptures(): void {
    for (const frame of this._retainedCaptures) {
      frame.poisoned = true;
      frame.set.append(this._createPoisonInstruction(frame.bundle));
    }
  }

  private _createPoisonInstruction(bundle: WebGl2RetainedGroupResources): RetainedBatchInstruction {
    return {
      kind: RetainedInstructionKind.Batch,
      bundle,
      generation: bundle.generation - 1,
      instanceCount: 0,
      drawCalls: 0,
      payload: null,
    };
  }

  /**
   * Collect-time backend validation on top of the plan-level
   * generation check - the WebGPU view-identity guard's WebGL2 counterpart:
   * every recorded batch's textures must still have their record-time size
   * and flipY orientation. The per-instance UV words baked into the group
   * instance buffer are normalized against the record-time texture size
   * (with the flipY swap applied at pack time). Source updates invalidate
   * consumers, but orientation changes can leave a fragment clean and would
   * replay stale UVs without this check. A failed check also
   * DROPS the recording (`set.invalidate()`, the sanctioned drop-&-re-record
   * mode), so the group entry-replays live and re-records on this same
   * frame. Same-size content updates pass: textures are re-bound and
   * re-synced live at replay, only the normalization inputs matter here.
   * @internal
   */
  public _validateRetainedInstructionSet(set: RetainedInstructionSet): boolean {
    if (this._contextLost) {
      return false;
    }

    // Indexed rather than `for...of`: the inner texture-state loop next to it is
    // already indexed for the same reason - every retained set is validated
    // once per frame, and the array iterator's per-step result object is the
    // kind of steady-state garbage a fully retained frame must not produce.
    const instructions = set.instructions;

    for (let index = 0; index < instructions.length; index++) {
      const instruction = instructions[index]!;

      if (instruction.kind !== RetainedInstructionKind.Batch) {
        continue;
      }

      const payload = instruction.payload as WebGl2RetainedBatchPayload | null;

      if (payload === null || typeof payload !== 'object' || !(payload.bundle instanceof WebGl2RetainedGroupResources)) {
        return false;
      }

      if (payload.replayer.validateRetainedBatch?.(payload) === false) {
        set.invalidate();

        return false;
      }

      const textures = payload.textures;

      for (let i = 0; i < textures.length; i++) {
        // In-bounds: i < textures.length; recordedTextureState is parallel.
        const texture = textures[i]!;
        const recorded = payload.recordedTextureState[i]!;

        if (texture.width !== recorded.width || texture.height !== recorded.height || texture.flipY !== recorded.flipY) {
          set.invalidate();

          return false;
        }
      }
    }

    return true;
  }

  /**
   * Playback hook (RenderPlanPlayer): replay one recorded batch for a spliced
   * group scope. The pending live batch drains first (in practice the group
   * boundary's transform switch already flushed it - hook contract), then the
   * owning renderer re-issues the batch from group-owned resources with all
   * state resolved live. Submitted nodes follow the descriptor; a renderer
   * returning false suppresses draw counters when its resources cannot draw.
   * @internal
   */
  public replayRetainedBatch(batch: RetainedBatchInstruction): void {
    this._flushActiveRenderer();

    if (this._contextLost) {
      return;
    }

    const payload = batch.payload as WebGl2RetainedBatchPayload | null;

    if (payload === null) {
      return;
    }

    this._bindRenderTarget(this._renderTarget);
    // Nodes, not instances: a batch whose renderer expands one node into many
    // instances records its own node count (see RetainedBatchInstruction).
    this._stats.submittedNodes += batch.nodeCount ?? batch.instanceCount;

    if (payload.replayer.replayRetainedBatch(payload) !== false) {
      this._stats.batches++;
      this._stats.drawCalls += batch.drawCalls;
    }
  }

  public destroy(): void {
    if (this._destroyed) {
      return;
    }

    this._destroyed = true;

    try {
      this._disposeContextResources();
    } finally {
      // Always request a terminal loss, even when resource cleanup failed.
      // The extension was cached while the context was live.
      if (this._releaseContextOnDestroy && !this._context.isContextLost()) {
        this._loseContextExtension?.loseContext();
      }
    }
  }

  private _disposeContextResources(): void {
    this._gpuTimingRequested = false;
    this._gpuTimer?.destroy();
    this._gpuTimer = null;

    if (this._pendingRestore !== null) {
      clearTimeout(this._pendingRestore);
      this._pendingRestore = null;
    }

    this._removeEvents();
    this.onContextLost.destroy();
    this.onContextRestored.destroy();
    this.onRenderError.destroy();

    this.setRenderTarget(null);
    this._setActiveRenderer(null);
    this.bindVertexArrayObject(null);
    this.bindShader(null);
    this.bindTexture(null);

    // Release every retained group bundle created against this context.
    // Copy first: bundle.destroy() removes itself from the set.
    for (const bundle of [...this._retainedBundles]) {
      bundle.destroy();
    }

    this._retainedBundles.clear();
    this._retainedCaptures.length = 0;

    this.rendererRegistry.destroy();
    this._clearColor.destroy();
    this._destroyManagedResources();
    this._renderTexturePool.destroy();

    // Copy first: a readback removes itself from the set as it goes.
    for (const readback of [...this._pixelReadbacks]) {
      readback.destroy();
    }

    this._pixelReadbacks.clear();

    this._clipPixelStack.length = 0;
    this._clipDepth = 0;
    this._clipPointA.destroy();
    this._clipPointB.destroy();

    if (this._maskCompositorConnected) {
      this._maskCompositor.disconnect();
      this._maskCompositorConnected = false;
    }

    if (this._backdropBlendCompositorConnected) {
      this._backdropBlendCompositor.disconnect();
      this._backdropBlendCompositorConnected = false;
    }

    if (this._stencilClipperConnected) {
      this._stencilClipper.disconnect();
      this._stencilClipperConnected = false;
    }

    this._stencilStates.clear();
    this._drawPlanDepth = 0;
    this._rootRenderTarget.destroy();

    if (this._transformTexture !== null) {
      this._transformTexture.destroy();
      this._transformTexture = null;
    }

    if (this._tintTexture !== null) {
      this._tintTexture.destroy();
      this._tintTexture = null;
    }

    this._vao = null;
    this._renderer = null;
    this._shader = null;
    this._shaderConnectionRevision = -1;
    this._blendMode = null;
    this._attachmentBlendActive = false;
    this._boundHandles.length = 0;
    this._defaultSamplers.length = 0;
    this._samplerOverrides.length = 0;
    this._boundFramebuffer = null;

    if (this._readbackFramebuffer !== null) {
      this._context.deleteFramebuffer(this._readbackFramebuffer);
      this._readbackFramebuffer = null;
    }

    this._activeDrawCommand = null;
    this._transformTextureCount = -1;
    this._transformTextureHash = 0;
    this._sampleCountsByFormat.clear();
  }

  private _createContext(
    options: RenderingApplicationOptions['webglAttributes'],
    alphaMode: CanvasAlphaMode,
  ): WebGL2RenderingContext | null {
    try {
      // Force a stencil buffer on the default framebuffer so geometric stencil
      // clipping (RenderNode.clip with a Geometry clipShape) works on the root
      // target. Inert until a clip is pushed (STENCIL_TEST stays disabled).
      // `stencil` is excluded from the public `webglAttributes` type, so
      // `options` can never smuggle a conflicting value in here.
      //
      // The two composite attributes are derived from `alphaMode`, never taken
      // from the caller's attributes, so the canvas ends up with the same
      // browser-side composite behaviour WebGPU gets from the same option.
      // `premultipliedAlpha` is unconditionally true because the engine always
      // writes premultiplied colour; with `alpha: false` the browser ignores it.
      // Both are likewise excluded from the public type for the same reason.
      return getWebGl2Context(this._canvas, {
        ...options,
        alpha: alphaMode === 'premultiplied',
        premultipliedAlpha: true,
        stencil: true,
      });
    } catch {
      return null;
    }
  }

  private _restoreContext(): void {
    // Schedule the extension-driven restore on a fresh task. A synchronous
    // `restoreContext()` call from inside the `webglcontextlost` handler is
    // silently ignored by Chromium - the browser only honours it once the lost
    // event has finished processing. Deferring is also correct for a real GPU
    // loss: `restoreContext()` only affects extension-triggered losses, so it
    // is a harmless no-op there (the browser auto-restores because we called
    // `preventDefault`). Guarded against a destroy() that lands first.
    if (this._pendingRestore !== null) {
      return;
    }

    this._pendingRestore = setTimeout(() => {
      this._pendingRestore = null;

      if (this._destroyed || !this._contextLost) {
        return;
      }

      this._loseContextExtension?.restoreContext();
    }, 0);
  }

  private _setupContext(): void {
    const gl = this._context;

    gl.disable(gl.DEPTH_TEST);
    gl.depthMask(false);
    this._depthWriteEnabled = false;
    this._depthTestEnabled = false;
    this._depthCompare = 'always';
    this._cullMode = 'none';
    this._frontFace = 'ccw';
    gl.disable(gl.STENCIL_TEST);
    gl.disable(gl.CULL_FACE);

    gl.enable(gl.BLEND);

    gl.blendEquation(gl.FUNC_ADD);
    // Through the same path `clear` uses, so the cached "clear colour already applied for an
    // sRGB target" flag describes what the fresh context holds rather than the lost one.
    this._applyClearColor(this._clearColor, this._isSrgbTarget(this._renderTarget));
  }

  private _addEvents(): void {
    this._canvas.addEventListener('webglcontextlost', this._onContextLostHandler, false);
    this._canvas.addEventListener('webglcontextrestored', this._onContextRestoredHandler, false);
  }

  private _removeEvents(): void {
    this._canvas.removeEventListener('webglcontextlost', this._onContextLostHandler, false);
    this._canvas.removeEventListener('webglcontextrestored', this._onContextRestoredHandler, false);
  }

  private _onContextLost(event: Event): void {
    // WebGL only fires `webglcontextrestored` if the `webglcontextlost`
    // default action is cancelled - without this the context stays dead
    // forever after a real GPU reset (mobile tab-switch, driver TDR) and the
    // canvas goes permanently blank. This is separate from the synthetic
    // `WEBGL_lose_context.restoreContext()` call below, which only drives the
    // extension-based lose/restore cycle used in tests.
    event.preventDefault();

    this._contextLost = true;
    // The extension object belongs to the dead context, so the capability it
    // answers for is gone with it until `_reinitializeDeviceState` probes the
    // restored one - a caller that asked in between would be told yes.
    this._indexedBlendExtension = null;
    // The queries belong to the dead context; `_reinitializeDeviceState` mints a
    // fresh timer against the restored one if timing is still wanted.
    this._gpuTimer?.destroy();
    this._gpuTimer = null;
    this._stats.gpuFrameTimeMs = null;
    this.onContextLost.dispatch();
    this._restoreContext();
  }

  private _onContextRestored(): void {
    this._contextLost = false;

    // Every GL object created against the lost context is dead. Evict and
    // rebuild all device-bound state before drawing resumes; otherwise the
    // caches keep dangling handles and the next frame is a blank canvas or an
    // INVALID_OPERATION storm.
    this._reinitializeDeviceState();

    this.onContextRestored.dispatch();
  }

  /**
   * Drop every device-bound GL object cached against the lost context and
   * rebuild the pieces needed to draw against the fresh one. User-facing
   * handles ({@link Texture}, {@link RenderTexture}, {@link RenderTarget})
   * keep their identity - their GPU-side state is recreated lazily on next
   * use. Mirrors the WebGPU backend's `_teardownDeviceState`.
   */
  private _reinitializeDeviceState(): void {
    const gl = this._context;

    // Re-enable the float color-buffer extension: extension enablement does
    // not survive a context loss, so RGBA16F/RGBA32F render targets would stop
    // being color-renderable until this is re-fetched on the fresh context.
    this._floatRenderable = gl.getExtension('EXT_color_buffer_float') !== null;
    this._float32Filterable = gl.getExtension('OES_texture_float_linear') !== null;
    this._float32Blendable = gl.getExtension('EXT_float_blend') !== null;

    // Same reason: the timer's extension and its queries died with the context.
    if (this._gpuTimingRequested) {
      this._gpuTimer = createWebGl2GpuTimer(gl);
    }

    this._maxTextureSize = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number;
    this._nativeTextureUnits = 0;
    this._compressedFormats = probeWebgl2CompressedFormats(gl);
    this._maxColorAttachments = readMaxColorAttachments(gl);
    this._indexedBlendExtension = gl.getExtension('OES_draw_buffers_indexed');
    // Drop the cached per-format multisample support too: it was this device's
    // answer, and the restored one may support a different set.
    this._sampleCountsByFormat.clear();
    // Drop the cached transform layout: it was derived from the LOST context's
    // limit, and the restored one may report a different one.
    this._transformTextureLayout = null;

    // Evict all managed texture / render-target state (deletes the now-dead
    // handles - harmless on the fresh context - frees the resource accountant,
    // and detaches destroy listeners). The maps are repopulated lazily with
    // fresh handles on next access. Clears `_stencilStates` too (each entry is
    // dropped when its render target is evicted).
    this._destroyManagedResources();

    // The shared transform (+ tint) texture handles died with the context. Drop
    // the wrappers (their GL handles were just evicted above) and reset the
    // upload bookkeeping so fresh DataTextures + a full re-upload happen on the
    // next bind.
    this._transformTexture = null;
    this._transformTextureCount = -1;
    this._transformTextureHash = 0;
    this._tintTexture = null;

    // Disconnect renderers so they release their (dead) buffers / VAOs / shader
    // programs, then reconnect to rebuild them against the fresh context. This
    // also resets each batched renderer's `appliedVersion` VAO cache.
    this.rendererRegistry.disconnect();

    // Compositors and the stencil clipper connect lazily on first use; drop
    // their dead GPU state and clear the connected flags so the next use
    // reconnects against the fresh context.
    if (this._maskCompositorConnected) {
      this._maskCompositor.disconnect();
      this._maskCompositorConnected = false;
    }

    if (this._backdropBlendCompositorConnected) {
      this._backdropBlendCompositor.disconnect();
      this._backdropBlendCompositorConnected = false;
    }

    if (this._stencilClipperConnected) {
      this._stencilClipper.disconnect();
      this._stencilClipperConnected = false;
    }

    this._stencilStates.clear();

    // Every retained group bundle's GL objects died with the lost context:
    // drop them and bump the generations so all recorded instruction sets
    // fail collect-time validation and re-record against the restored
    // context. Any capture in flight is
    // abandoned - its instructions keep the sentinel generation.
    for (const bundle of this._retainedBundles) {
      bundle._invalidateDeviceResources();
    }

    this._retainedCaptures.length = 0;

    // Same argument for the persistent slot stores: their textures and order
    // buffers died with the context, and the generation bump is what tells the
    // plan to treat every visible item as entering again.
    for (const store of this._persistentStores) {
      store.invalidateDeviceResources();
    }

    // Standing readbacks lose their pack buffers and fences the same way;
    // finished reads keep their bytes, pending ones fail.
    for (const readback of this._pixelReadbacks) {
      readback.invalidateDeviceResources();
    }

    // Reset the cached GL bind state - every handle these tracked is dead, so
    // the next bind must run unconditionally rather than short-circuiting on a
    // stale identity match.
    this._boundFramebuffer = null;
    this._readbackFramebuffer = null;
    this._boundHandles.length = 0;
    this._defaultSamplers.length = 0;
    this._samplerOverrides.length = 0;
    this._textureUnit = 0;
    this._vao = null;
    this._shader = null;
    this._shaderConnectionRevision = -1;
    this._blendMode = null;
    this._attachmentBlendActive = false;
    this._renderer = null;
    this._renderTarget = this._rootRenderTarget;
    this._activeDrawCommand = null;

    this.rendererRegistry.connect(this);

    // Re-apply the GL global state the constructor establishes (blend enable,
    // clear color, disabled depth / stencil / cull) and re-bind the root
    // target + default blend mode so the next frame draws correctly.
    this._setupContext();
    this._bindRenderTarget(this._renderTarget);
    this.setBlendMode(BlendModes.Normal);

    // Deleting GL objects that belonged to the lost context raises a benign
    // INVALID_OPERATION on some drivers (the handles no longer belong to the
    // live context). Drain the error queue so the rebuilt context starts clean
    // and the application's own `getError()` checks aren't tripped by teardown
    // artifacts. Bounded so a genuinely wedged context can't spin here.
    for (let drained = 0; drained < 64 && gl.getError() !== gl.NO_ERROR; drained++) {
      // Intentionally empty: each getError() call pops one queued error.
    }
  }

  private _createFramebuffer(): WebGLFramebuffer {
    const framebuffer = this._context.createFramebuffer();

    if (framebuffer === null) {
      throw new Error('Could not create framebuffer.');
    }

    return framebuffer;
  }

  private _createTextureHandle(): WebGLTexture {
    const texture = this._context.createTexture();

    if (texture === null) {
      throw new Error('Could not create texture.');
    }

    return texture;
  }

  /**
   * Re-book a managed texture's GPU storage with the resource accountant after a
   * full `texImage2D` (re)allocation: frees the previously booked size (if any -
   * e.g. on resize) and allocates the new `width * height * bytesPerPixel`
   * footprint, including the mip chain when the texture generates mips.
   */
  private _bookTextureStorage(state: ManagedTextureState, texture: Texture | RenderTexture, bytesPerPixel: number): void {
    const nextBytes = estimateTextureBytes(texture.width, texture.height, bytesPerPixel, this._textureMipLevelCount(texture));

    state.accountedBytes = this._accountant.reallocate(state.accountedBytes, nextBytes);
  }

  private _textureMipLevelCount(texture: Texture | RenderTexture): number {
    if (!texture.generateMipMap) {
      return 1;
    }

    const maxSize = Math.max(texture.width, texture.height);

    if (maxSize <= 1) {
      return 1;
    }

    return Math.floor(Math.log2(maxSize)) + 1;
  }

  /**
   * The number of mip levels actually present on `texture`'s GL object after
   * upload: an authored compressed/raw chain's own level count, the full
   * pyramid `gl.generateMipmap` produces for an auto-mipped browser source, or
   * 1 for everything else. Drives TEXTURE_MAX_LEVEL so a partial or absent
   * chain does not silently fail mip completeness.
   */
  private _uploadedMipLevelCount(texture: Texture | RenderTexture): number {
    if (texture instanceof RenderTexture) {
      return texture.generateMipMap ? this._textureMipLevelCount(texture) : 1;
    }

    if (texture.mipLevelCount > 1) {
      return texture.mipLevelCount;
    }

    if (texture.generateMipMap && texture.pixels === null && texture.source !== null) {
      return this._textureMipLevelCount(texture);
    }

    return 1;
  }

  private _destroyManagedResources(): void {
    for (const renderTarget of [...this._renderTargetStates.keys()]) {
      this._evictRenderTarget(renderTarget, false);
    }

    for (const texture of [...this._textureStates.keys()]) {
      this._evictTexture(texture);
    }

    for (const sampler of this._materialSamplers.values()) {
      this._context.deleteSampler(sampler);
    }

    this._materialSamplers.clear();

    // The pass holds a program, a framebuffer, a quad VAO and a staging texture
    // on THIS context, so it has to go with the managed resources: on context
    // loss those handles belong to a dead context, and a new one is built lazily
    // against the restored one.
    this._textureNormalizer?.destroy();
    this._textureNormalizer = null;
  }

  /** Same hit/miss split as {@link _getTextureState}, and for the same reason. */
  private _getRenderTargetState(target: RenderTarget): ManagedRenderTargetState {
    return this._renderTargetStates.get(target) ?? this._createRenderTargetState(target);
  }

  private _createRenderTargetState(target: RenderTarget): ManagedRenderTargetState {
    this._subscribeToDestroy(target, this._renderTargetDestroyHandlers, () => {
      this._evictRenderTarget(target, true);
    });

    const state: ManagedRenderTargetState = {
      framebuffer: target.root ? null : this._createFramebuffer(),
      version: -1,
      attachedTextures: [],
      stencilRenderbuffer: null,
      depthStencilTexture: null,
      stencilWidth: 0,
      stencilHeight: 0,
      stencilSamples: 0,
      stencilAccountedBytes: 0,
      multisampleColor: null,
      multisampleWidth: 0,
      multisampleHeight: 0,
      multisampleSamples: 0,
      multisampleAccountedBytes: 0,
      resolveFramebuffer: null,
      resolveTexture: null,
      multisampleDirty: false,
    };

    this._renderTargetStates.set(target, state);

    return state;
  }

  /**
   * The backend-side state for `texture`, created on first sight.
   *
   * The creation half lives in {@link _createTextureState} for one reason: its
   * eviction handlers are closures over `texture`, and V8 allocates the scope
   * that backs them when the function is ENTERED, not when the branch that
   * builds them is taken. Keeping them here cost every cache hit ~45 bytes -
   * and this runs once per bound texture per draw, so a 762-draw blend-churn
   * scene paid 107 KB/frame (3.5 MB/frame at 25 000 draws) for closures it
   * never created.
   */
  private _getTextureState(texture: Texture | RenderTexture): ManagedTextureState {
    return this._textureStates.get(texture) ?? this._createTextureState(texture);
  }

  private _createTextureState(texture: Texture | RenderTexture): ManagedTextureState {
    this._subscribeToDestroy(texture, this._textureDestroyHandlers, () => {
      this._evictTexture(texture);
    });

    if (texture instanceof Texture) {
      this._subscribeToRelease(texture, this._textureReleaseHandlers, () => {
        this._evictTexture(texture);
      });
    }

    const state = this._newTextureState(texture);
    this._textureStates.set(texture, state);

    return state;
  }

  private _newTextureState(texture: Texture | RenderTexture): ManagedTextureState {
    if (texture instanceof Texture) {
      const bitmap = texture._decodedAssetBitmap;

      if (bitmap !== null && bitmap.width > 0 && bitmap.width === texture.width && bitmap.height === texture.height) {
        let variants = this._sharedBitmaps.get(bitmap);
        let shared: SharedWebGlBitmap | undefined;

        if (variants === undefined) {
          variants = new Set();
          this._sharedBitmaps.set(bitmap, variants);
        } else {
          for (const entry of variants) {
            if (this._matchesBitmapStorage(entry, texture)) {
              shared = entry;

              break;
            }
          }
        }

        if (shared === undefined) {
          shared = {
            bitmap,
            format: this._managedColorInternalFormat(texture),
            generateMipMap: texture.generateMipMap,
            premultiply: texture.premultiplyAlpha,
            normalize: this._needsColorNormalization(texture),
            storage: this._newTextureStorage(this._createTextureHandle()),
            owners: 0,
          };
          variants.add(shared);
        }

        shared.owners++;

        return { ...this._newTextureStorage(shared.storage.handle), sharedBitmap: shared };
      }
    }

    return this._newTextureStorage(this._createTextureHandle());
  }

  private _newTextureStorage(handle: WebGLTexture): ManagedTextureState {
    return {
      handle,
      samplerKey: -1,
      version: -1,
      width: 0,
      height: 0,
      accountedBytes: 0,
      partialUploadScratch: null,
    };
  }

  private _matchesBitmapStorage(shared: SharedWebGlBitmap, texture: Texture): boolean {
    return (
      shared.bitmap === texture._decodedAssetBitmap &&
      shared.bitmap.width === texture.width &&
      shared.bitmap.height === texture.height &&
      shared.generateMipMap === texture.generateMipMap &&
      shared.premultiply === texture.premultiplyAlpha &&
      shared.format === this._managedColorInternalFormat(texture) &&
      shared.normalize === this._needsColorNormalization(texture)
    );
  }

  private _subscribeToDestroy<T extends DestroyListenable>(descriptor: T, handlers: Map<T, () => void>, handler: () => void): void {
    if (!handlers.has(descriptor)) {
      descriptor.addDestroyListener(handler);
      handlers.set(descriptor, handler);
    }
  }

  private _subscribeToRelease<T extends ReleaseListenable>(descriptor: T, handlers: Map<T, () => void>, handler: () => void): void {
    if (!handlers.has(descriptor)) {
      descriptor.addReleaseListener(handler);
      handlers.set(descriptor, handler);
    }
  }

  private _unsubscribeFromRelease<T extends ReleaseListenable>(descriptor: T, handlers: Map<T, () => void>): void {
    const handler = handlers.get(descriptor);

    if (handler) {
      descriptor.removeReleaseListener(handler);
      handlers.delete(descriptor);
    }
  }

  private _unsubscribeFromDestroy<T extends DestroyListenable>(descriptor: T, handlers: Map<T, () => void>): void {
    const handler = handlers.get(descriptor);

    if (handler) {
      descriptor.removeDestroyListener(handler);
      handlers.delete(descriptor);
    }
  }

  private _evictRenderTarget(target: RenderTarget, rebind: boolean): void {
    const state = this._renderTargetStates.get(target);

    this._unsubscribeFromDestroy(target, this._renderTargetDestroyHandlers);

    if (target instanceof RenderTexture) {
      this._evictTexture(target);
    }

    if (state) {
      if (this._boundFramebuffer === state.framebuffer) {
        this._context.bindFramebuffer(this._context.FRAMEBUFFER, null);
        this._boundFramebuffer = null;
      }

      if (state.framebuffer !== null) {
        this._context.deleteFramebuffer(state.framebuffer);
      }

      if (state.resolveFramebuffer !== null) {
        this._context.deleteFramebuffer(state.resolveFramebuffer);
        state.resolveFramebuffer = null;
      }

      if (state.multisampleColor !== null) {
        this._context.deleteRenderbuffer(state.multisampleColor);
        state.multisampleColor = null;
        this._accountant.free(state.multisampleAccountedBytes);
        state.multisampleAccountedBytes = 0;
      }

      if (state.stencilRenderbuffer !== null) {
        this._context.deleteRenderbuffer(state.stencilRenderbuffer);
        state.stencilRenderbuffer = null;
      }

      if (state.depthStencilTexture !== null) {
        this._forgetTextureHandle(state.depthStencilTexture);
        this._context.deleteTexture(state.depthStencilTexture);
        state.depthStencilTexture = null;
      }

      this._accountant.free(state.stencilAccountedBytes);
      state.stencilAccountedBytes = 0;

      this._renderTargetStates.delete(target);
    }

    this._stencilStates.delete(target);

    if (target.depthTexture !== null) {
      this._depthTextureStates.delete(target.depthTexture);
    }

    if (this._renderTarget === target) {
      this._renderTarget = this._rootRenderTarget;

      if (rebind) {
        this._bindRenderTarget(this._rootRenderTarget);
      }
    }
  }

  /**
   * Free GPU state and both subscriptions so an unloaded handle cannot retain
   * this backend or be retained by it. A later bind re-subscribes both through
   * `_getTextureState` before the handle owns GPU state again.
   */
  private _evictTexture(texture: Texture | RenderTexture): void {
    const state = this._textureStates.get(texture);

    this._unsubscribeFromDestroy(texture, this._textureDestroyHandlers);

    if (texture instanceof Texture) {
      this._unsubscribeFromRelease(texture, this._textureReleaseHandlers);
    }

    if (state) {
      this._freeTextureStorage(state);
      this._textureStates.delete(texture);
    }
  }

  private _freeTextureStorage(state: ManagedTextureState): void {
    const shared = state.sharedBitmap;
    let storage = state;

    if (shared !== undefined) {
      if (--shared.owners !== 0) {
        return;
      }

      this._sharedBitmaps.get(shared.bitmap)?.delete(shared);
      storage = shared.storage;
    }

    this._context.deleteTexture(storage.handle);
    this._forgetTextureHandle(storage.handle);
    this._accountant.free(storage.accountedBytes);
  }

  private _bindRenderTarget(target: RenderTarget): void {
    const state = this._prepareRenderTarget(target);

    if (this._boundFramebuffer !== state.framebuffer || state.version !== target.version) {
      // Only where the target changes: a pass that keeps drawing into the
      // framebuffer it already has cannot have picked up a sampler binding of
      // its own attachments in between, and sweeping per draw would cost every
      // draw in a pass the rebind of whatever it samples.
      this._releaseSampledAttachments(state);

      const gl = this._context;
      const viewport = target.getViewport();
      const scaleX = target.root && target.width > 0 ? this._canvas.width / target.width : 1;
      const scaleY = target.root && target.height > 0 ? this._canvas.height / target.height : 1;
      const x = Math.floor(viewport.x * scaleX);
      const width = Math.max(0, Math.round(viewport.width * scaleX));
      const height = Math.max(0, Math.round(viewport.height * scaleY));
      // `viewport.y` is top-left (the View / RenderTarget convention); GL's viewport
      // origin is bottom-left, so flip it. A full viewport (y = 0, height = full) maps
      // to y = 0 unchanged - only partial viewports (split-screen / pip / minimap) were
      // affected, landing at the wrong edge before this flip.
      const backingHeight = target.root ? this._canvas.height : target.height;
      const y = backingHeight - (Math.floor(viewport.y * scaleY) + height);

      gl.bindFramebuffer(gl.FRAMEBUFFER, state.framebuffer);
      gl.viewport(x, y, width, height);

      // Cache exactly the rect handed to GL so the vertex shaders can map a
      // drawable's clip-space origin into device pixels for position snapping.
      this._deviceViewport.x = x;
      this._deviceViewport.y = y;
      this._deviceViewport.width = width;
      this._deviceViewport.height = height;

      this._boundFramebuffer = state.framebuffer;
      state.version = target.version;
    }

    if (this._clipDepth > 0) {
      this._applyClipState();
    }
  }

  private _setActiveRenderer(renderer: Renderer | null): void {
    if (this._renderer !== renderer) {
      this._flushActiveRenderer();
      this._renderer = renderer;
    }
  }

  private _flushActiveRenderer(): void {
    if (this._renderer && !this.contextLost) {
      this._bindRenderTarget(this._renderTarget);
      this._renderer.flush();
    }
  }

  /** Reject a colour format this context cannot render into. */
  private _assertColorFormatRenderable(format: ColorTextureFormat): void {
    if (format !== TextureFormat.Rgba8 && format !== TextureFormat.Rgba8Srgb && !this._floatRenderable) {
      throw new Error(
        `Render target: format '${format}' requires the WebGL2 extension 'EXT_color_buffer_float', which this context does not support. Check backend.supportsColorFormat() and fall back to TextureFormat.Rgba8.`,
      );
    }
  }

  /**
   * Attach `handles` to the framebuffer's colour slots and declare them as the
   * draw buffers.
   *
   * The multi-attachment path only: a single attachment is handled inline in
   * {@link _prepareRenderTarget}, which is the case that runs every frame.
   *
   * `drawBuffers` is framebuffer state, so it is re-issued only when the
   * attachment set actually changes rather than on every bind. Without the call a
   * multi-attachment framebuffer would write slot 0 only, which is GL's default
   * draw-buffer list.
   */
  private _syncColorAttachments(state: ManagedRenderTargetState, handles: readonly WebGLTexture[]): void {
    const attached = state.attachedTextures;
    let changed = attached.length !== handles.length;

    for (let i = 0; i < handles.length && !changed; i++) {
      changed = attached[i] !== handles[i];
    }

    if (!changed) {
      return;
    }

    const gl = this._context;
    const previousFramebuffer = this._boundFramebuffer;

    gl.bindFramebuffer(gl.FRAMEBUFFER, state.framebuffer);

    // Detach the slots this target no longer uses: a stale attachment keeps its
    // texture alive, and once the counts differ it makes the framebuffer
    // incomplete for the shorter draw-buffer list.
    for (let i = handles.length; i < attached.length; i++) {
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.TEXTURE_2D, null, 0);
    }

    const buffers = this._drawBufferScratch;

    buffers.length = 0;

    for (let i = 0; i < handles.length; i++) {
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.TEXTURE_2D, handles[i]!, 0);
      buffers.push(gl.COLOR_ATTACHMENT0 + i);
    }

    // Left alone for the single-attachment case, which is GL's default anyway -
    // the call is only needed to widen the list, and to narrow it back.
    if (handles.length > 1 || attached.length > 1) {
      gl.drawBuffers(buffers);
    }

    this._assertFramebufferComplete();

    gl.bindFramebuffer(gl.FRAMEBUFFER, previousFramebuffer);

    attached.length = handles.length;

    for (let i = 0; i < handles.length; i++) {
      attached[i] = handles[i]!;
    }
  }

  private _prepareRenderTarget(target: RenderTarget): ManagedRenderTargetState {
    // Both branches are written out rather than resolved through one array of
    // attachments: this runs on every render-target bind, and a filter-heavy
    // frame binds hundreds, so materializing a one-element list per bind would
    // be pure per-frame garbage for the single-attachment case that is every
    // frame in practice.
    const multi = target instanceof MultiRenderTarget ? target : null;
    const single = multi === null && target instanceof RenderTexture ? target : null;

    if (multi !== null) {
      for (const attachment of multi.attachments) {
        this._assertColorFormatRenderable(attachment.format);
      }
    } else if (single !== null) {
      this._assertColorFormatRenderable(single.format);
    }

    const state = this._getRenderTargetState(target);
    const attachmentCount = multi?.attachments.length ?? (single === null ? 0 : 1);

    if (attachmentCount > 0 && state.framebuffer) {
      if (attachmentCount > this._maxColorAttachments) {
        throw new RenderError({
          code: 'unsupported-format',
          backendType: RenderBackendType.WebGl2,
          message: `This context accepts ${this._maxColorAttachments} colour attachment(s), but the target declares ${attachmentCount}. Check backend.maxColorAttachments.`,
        });
      }

      const previousUnit = this._textureUnit;

      this._setTextureUnit(renderTargetTextureSyncUnit);

      if (multi === null) {
        // Single attachment inline, and deliberately not routed through the
        // general path below. This runs on every render-target bind, and a
        // filter-heavy frame binds hundreds; measured against the allocation
        // gate, staging one handle through a scratch list and comparing lists
        // costs about 100 KB per frame on `filtered/100` alone. The one case
        // that is every frame in practice pays for nothing it does not need.
        const textureState = this._syncTexture(single!);

        this._setTextureUnit(previousUnit);

        if (this._effectiveSampleCount(single!) > 1) {
          this._syncMultisampleColorAttachment(single!, state, textureState.handle);
        } else if (state.attachedTextures[0] !== textureState.handle || state.multisampleColor !== null) {
          const gl = this._context;
          const previousFramebuffer = this._boundFramebuffer;

          gl.bindFramebuffer(gl.FRAMEBUFFER, state.framebuffer);

          if (state.multisampleColor !== null) {
            // Back to one sample: the renderbuffer's storage is released here
            // rather than parked, and the target's own texture takes the slot
            // back so the framebuffer and the cached slot list agree again.
            gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, null);
            gl.deleteRenderbuffer(state.multisampleColor);
            state.multisampleColor = null;
            state.multisampleWidth = 0;
            state.multisampleHeight = 0;
            state.multisampleSamples = 0;
            state.multisampleDirty = false;
            this._accountant.free(state.multisampleAccountedBytes);
            state.multisampleAccountedBytes = 0;
          }

          gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, textureState.handle, 0);

          // A previous multisample depth/stencil buffer is resized below.
          // Validate once both attachments agree, as on the 1x -> MSAA path.
          if (
            state.stencilRenderbuffer === null ||
            (state.stencilSamples === 1 && state.stencilWidth === target.width && state.stencilHeight === target.height)
          ) {
            this._assertFramebufferComplete();
          }

          gl.bindFramebuffer(gl.FRAMEBUFFER, previousFramebuffer);

          state.attachedTextures.length = 1;
          state.attachedTextures[0] = textureState.handle;
        }
      } else {
        const handles = this._attachmentHandleScratch;

        handles.length = 0;

        for (const attachment of multi.attachments) {
          handles.push(this._syncTexture(attachment).handle);
        }

        this._setTextureUnit(previousUnit);
        this._syncColorAttachments(state, handles);
      }

      // Keep an existing depth/stencil attachment sized to the (possibly
      // resized) texture so the framebuffer stays complete during non-clip
      // rendering. A target that opted into a sampleable depth attachment
      // always carries one, clip or no clip.
      if (target.hasDepth || target.needsStencil || state.stencilRenderbuffer !== null) {
        this._syncDepthStencilAttachment(target, state);
      }
    }

    return state;
  }

  /** Attach a depth/stencil buffer to the active target if it lacks one. */
  private _ensureTargetStencil(): void {
    const target = this._renderTarget;

    if (target.root) {
      // The default framebuffer's stencil comes from the context attributes.
      return;
    }

    target.needsStencil = true;
    this._syncDepthStencilAttachment(target, this._getRenderTargetState(target));
  }

  /**
   * The sample count this target's attachments are actually allocated at.
   *
   * A target that opted into a sampleable depth attachment cannot be
   * multisampled at all - multisample `DEPTH24_STENCIL8` storage is a
   * renderbuffer, and a renderbuffer cannot be sampled. Framebuffer
   * completeness is a whole-framebuffer property, so a target that asked for
   * both is served single-sample rather than a half-multisampled framebuffer
   * that no driver would accept. The root target is the browser's to
   * multisample. Multi-attachment color storage is single-sample, so its
   * depth/stencil storage must be too; WebGPU applies the same rule.
   * @internal
   */
  public _effectiveSampleCount(target: RenderTarget): number {
    if (target.root || target.depthTexture !== null || isMultiAttachmentTarget(target)) {
      return 1;
    }

    return target.sampleCount > 1 ? target.sampleCount : 1;
  }

  /** Reject a sample count this context never reported for `format`. */
  private _assertSupportedSampleCount(format: ColorTextureFormat, samples: number): void {
    if (this._sampleCountsFor(format, true).includes(samples)) {
      return;
    }

    throw new RenderError({
      code: 'unsupported-format',
      backendType: RenderBackendType.WebGl2,
      message: `This context does not support ${samples}x multisampling for color format '${format}'. Check backend.getColorFormatCapabilities('${format}').sampleCounts.`,
    });
  }

  /**
   * Colour storage for a target rendered at more than one sample per pixel.
   *
   * The samples live in a renderbuffer attached where the target's texture
   * would be, and resolve into that texture - which stays out of the target's
   * own framebuffer while multisampling, so a pass that samples the target is
   * not reading its own colour attachment. Storage is (re)allocated only when
   * the count or the extent changes; a resize reuses the handle, as does every
   * frame in between.
   */
  private _syncMultisampleColorAttachment(target: RenderTarget, state: ManagedRenderTargetState, resolveTexture: WebGLTexture): void {
    if (state.framebuffer === null || !(target instanceof RenderTexture)) {
      return;
    }

    const gl = this._context;
    const format = target.format;
    const width = Math.max(1, target.width);
    const height = Math.max(1, target.height);
    const samples = this._effectiveSampleCount(target);
    const descriptor = webgl2DataTextureFormat(format);

    this._assertSupportedSampleCount(format, samples);

    if (
      state.multisampleColor !== null &&
      state.resolveFramebuffer !== null &&
      state.multisampleSamples === samples &&
      state.multisampleWidth === width &&
      state.multisampleHeight === height &&
      state.resolveTexture === resolveTexture
    ) {
      state.multisampleDirty = true;

      return;
    }

    if (state.multisampleColor === null) {
      state.multisampleColor = gl.createRenderbuffer();
    }

    if (state.resolveFramebuffer === null) {
      state.resolveFramebuffer = this._createFramebuffer();
    }

    gl.bindRenderbuffer(gl.RENDERBUFFER, state.multisampleColor);
    gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, descriptor.internalFormat, width, height);
    gl.bindRenderbuffer(gl.RENDERBUFFER, null);

    const previousFramebuffer = this._boundFramebuffer;

    gl.bindFramebuffer(gl.FRAMEBUFFER, state.framebuffer);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, state.multisampleColor);

    // Skipped while an allocated depth/stencil attachment is still at the
    // previous size/count: the framebuffer is legitimately incomplete between
    // the two re-allocations, and `_syncDepthStencilAttachment`'s own check - which
    // runs next, once the counts agree - is the authoritative one.
    if (
      state.stencilRenderbuffer === null ||
      (state.stencilSamples === samples && state.stencilWidth === width && state.stencilHeight === height)
    ) {
      this._assertFramebufferComplete();
    }

    gl.bindFramebuffer(gl.FRAMEBUFFER, state.resolveFramebuffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, resolveTexture, 0);
    this._assertFramebufferComplete();
    gl.bindFramebuffer(gl.FRAMEBUFFER, previousFramebuffer);

    // The texture is not this framebuffer's colour attachment while
    // multisampling, so the cached slot list must not claim that it is - it
    // drives the feedback-loop sweep in `_releaseSampledAttachments`.
    state.attachedTextures.length = 0;
    state.resolveTexture = resolveTexture;
    state.multisampleWidth = width;
    state.multisampleHeight = height;
    state.multisampleSamples = samples;
    state.multisampleDirty = true;
    state.multisampleAccountedBytes = this._accountant.reallocate(
      state.multisampleAccountedBytes,
      width * height * samples * descriptor.bytesPerPixel,
    );
  }

  private _syncDepthStencilAttachment(target: RenderTarget, state: ManagedRenderTargetState): void {
    if (state.framebuffer === null) {
      return;
    }

    const gl = this._context;
    const width = Math.max(1, target.width);
    const height = Math.max(1, target.height);
    // A target that wants to read its depth back needs a texture in the slot; a
    // renderbuffer is cheaper but cannot be sampled. Both are DEPTH24_STENCIL8,
    // so the stencil clip path works either way and a clipped target pays
    // nothing extra for opting in.
    const sampleable = target.depthTexture !== null;
    const allocated = sampleable ? state.depthStencilTexture !== null : state.stencilRenderbuffer !== null;
    // Depth and stencil travel with the colour attachment's sample count: GL
    // completeness requires every attachment of a framebuffer to agree, and a
    // stencil clip has to cover the same pixels the colour samples do.
    const samples = this._effectiveSampleCount(target);

    if (allocated && state.stencilWidth === width && state.stencilHeight === height && state.stencilSamples === samples) {
      return;
    }

    const previousFramebuffer = this._boundFramebuffer;

    if (sampleable) {
      const previousUnit = this._textureUnit;

      this._setTextureUnit(renderTargetTextureSyncUnit);

      if (state.depthStencilTexture === null) {
        state.depthStencilTexture = this._createTextureHandle();
      }

      this._bindTextureHandle(state.depthStencilTexture);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.DEPTH24_STENCIL8, width, height, 0, gl.DEPTH_STENCIL, gl.UNSIGNED_INT_24_8, null);
      // Depth formats are not filterable, and a depth texture left at the
      // default LINEAR/mipmap filters is incomplete - it samples as zero rather
      // than failing loudly.
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      this._setTextureUnit(previousUnit);

      gl.bindFramebuffer(gl.FRAMEBUFFER, state.framebuffer);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_STENCIL_ATTACHMENT, gl.TEXTURE_2D, state.depthStencilTexture, 0);
      this._assertFramebufferComplete();
      gl.bindFramebuffer(gl.FRAMEBUFFER, previousFramebuffer);
    } else {
      if (state.stencilRenderbuffer === null) {
        state.stencilRenderbuffer = gl.createRenderbuffer();
      }

      gl.bindRenderbuffer(gl.RENDERBUFFER, state.stencilRenderbuffer);

      if (samples > 1) {
        gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, gl.DEPTH24_STENCIL8, width, height);
      } else {
        gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH24_STENCIL8, width, height);
      }

      gl.bindRenderbuffer(gl.RENDERBUFFER, null);

      gl.bindFramebuffer(gl.FRAMEBUFFER, state.framebuffer);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_STENCIL_ATTACHMENT, gl.RENDERBUFFER, state.stencilRenderbuffer);
      this._assertFramebufferComplete();
      gl.bindFramebuffer(gl.FRAMEBUFFER, previousFramebuffer);
    }

    state.stencilWidth = width;
    state.stencilHeight = height;
    state.stencilSamples = samples;
    state.stencilAccountedBytes = this._accountant.reallocate(
      state.stencilAccountedBytes,
      width * height * DEPTH_STENCIL8_BYTES_PER_PIXEL * samples,
    );
  }

  private _getStencilState(target: RenderTarget): StencilTargetState {
    let state = this._stencilStates.get(target);

    if (state === undefined) {
      state = { depth: 0, stack: [] };
      this._stencilStates.set(target, state);
    }

    return state;
  }

  /** Re-apply the GL stencil test to match `target`'s current clip depth. */
  private _applyStencilState(target: RenderTarget): void {
    const gl = this._context;
    const depth = this._getStencilState(target).depth;

    if (depth === 0) {
      gl.stencilFunc(gl.ALWAYS, 0, 0xff);
      gl.stencilOp(gl.KEEP, gl.KEEP, gl.KEEP);
      gl.disable(gl.STENCIL_TEST);

      return;
    }

    gl.enable(gl.STENCIL_TEST);
    gl.stencilFunc(gl.EQUAL, depth, 0xff);
    gl.stencilOp(gl.KEEP, gl.KEEP, gl.KEEP);
  }

  /**
   * Return the packing scratch for `state`, at least `length` elements long
   * (grown on demand, never shrunk, kind-matched to `format`). It is NOT
   * narrowed to `length`: the caller passes it to the `(..., srcData, srcOffset)`
   * overload, which reads exactly the rectangle's worth of elements from the
   * offset - so a longer buffer uploads the same bytes as an exact-length view
   * would, without allocating one per pack. Reusing this buffer across every
   * `DataTexture` upload that
   * has to be packed at all - instead of allocating a fresh temporary array
   * per sync - is what keeps a barrier-heavy scene's per-frame CPU garbage
   * flat instead of scaling with flush count: each flush's transform (and now
   * separate tint) sync would otherwise allocate its own throwaway packing
   * buffer. Full-width regions never reach here: their rows are already
   * contiguous, so `_syncTexture` hands GL an offset into the texture buffer
   * itself.
   */
  private _acquirePartialUploadScratch(state: ManagedTextureState, format: DataTextureFormat, length: number): Float32Array | Uint8Array {
    const isFloat = format === TextureFormat.R32F || format === TextureFormat.Rgba32F;
    let scratch = state.partialUploadScratch;

    if (scratch === null || scratch.length < length || isFloat !== scratch instanceof Float32Array) {
      scratch = isFloat ? new Float32Array(length) : new Uint8Array(length);
      state.partialUploadScratch = scratch;
    }

    return scratch;
  }

  /**
   * Bind `texture` to the active unit, uploading first if its contents moved on
   * since the last bind.
   *
   * Split into this binding-only fast path and {@link _syncTextureUpload}
   * because a frame calls it once per bound texture per draw and almost never
   * needs the upload: at a few thousand calls per frame, running them through
   * the upload function's frame cost ~45 B each even when every branch in it
   * was skipped (measured: 107 KB/frame on a 762-draw blend-churn scene, 3.5
   * MB/frame at 25 000 draws, with a matching 19x difference in scavenge count
   * - the bytes are real, not a profiler artefact). Keeping the hot path in a
   * small function of its own removes that entirely.
   */
  private _syncTexture(texture: Texture | RenderTexture): ManagedTextureState {
    assertLiveTexture(texture);

    if (texture instanceof DepthTexture) {
      return this._syncDepthTexture(texture);
    }

    let state = this._getTextureState(texture);
    const version = texture instanceof RenderTexture ? texture.textureVersion : texture.version;

    if (
      state.sharedBitmap !== undefined &&
      state.version !== version &&
      texture instanceof Texture &&
      !this._matchesBitmapStorage(state.sharedBitmap, texture)
    ) {
      const previous = state;
      state = this._newTextureState(texture);
      this._textureStates.set(texture, state);
      this._freeTextureStorage(previous);
    }

    this._bindTextureHandle(state.handle);

    const samplerKey = samplerStateKey(texture.scaleMode, texture.wrapMode);
    const shared = state.sharedBitmap;

    if (shared !== undefined) {
      if (state.samplerKey !== samplerKey) {
        state.sampler = this._getSampler(texture);
        state.samplerKey = samplerKey;
      }

      if (shared.storage.version === -1) {
        this._syncTextureUpload(texture, shared.storage, version);
      }

      state.version = version;

      return state;
    }

    if (state.samplerKey !== samplerKey) {
      this._applySamplerParameters(texture, state, samplerKey);
    }

    if (state.version === version) {
      return state;
    }

    return this._syncTextureUpload(texture, state, version);
  }

  /**
   * Bind a target's depth attachment for sampling.
   *
   * There is nothing to upload or re-parameterize: the GL texture is the
   * framebuffer's depth attachment, created and sized by
   * {@link _syncDepthStencilAttachment} with its sampler parameters already set.
   */
  private _syncDepthTexture(texture: DepthTexture): ManagedTextureState {
    if (texture.target === this._renderTarget) {
      throw new RenderError({
        code: 'validation',
        backendType: RenderBackendType.WebGl2,
        message: 'Depth framebuffer feedback is forbidden. Sample the depth texture while another render target is bound.',
      });
    }

    const handle = this._renderTargetStates.get(texture.target)?.depthStencilTexture ?? null;

    if (handle === null) {
      throw new RenderError({
        code: 'validation',
        backendType: RenderBackendType.WebGl2,
        message: 'This render target has no depth attachment yet. Render into the target once before sampling its `depthTexture`.',
      });
    }

    // Cached whole: a depth texture's sampling state is fixed at construction
    // (see DepthTexture) and its filter/wrap parameters were set on the handle
    // when the attachment was allocated, so nothing here is ever re-resolved.
    let state = this._depthTextureStates.get(texture);

    if (state?.handle !== handle) {
      state = {
        handle,
        samplerKey: samplerStateKey(texture.scaleMode, texture.wrapMode),
        version: texture.version,
        width: texture.width,
        height: texture.height,
        accountedBytes: 0,
        partialUploadScratch: null,
      };
      this._depthTextureStates.set(texture, state);
    }

    this._bindTextureHandle(handle);

    return state;
  }

  /**
   * Push `texture`'s filter and wrap state onto its already-bound GL texture
   * object. Only reached when the state actually changed, so the four calls
   * never land on a steady-state frame.
   */
  private _applySamplerParameters(texture: Texture | RenderTexture, state: ManagedTextureState, samplerKey: number): void {
    this._assertTextureFilterable(texture);
    const gl = this._context;

    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, baseScaleFilter(texture.scaleMode));
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, texture.scaleMode);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, texture.wrapMode);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, texture.wrapMode);

    state.samplerKey = samplerKey;
  }

  private _assertTextureFilterable(texture: Texture | RenderTexture): void {
    if (!scaleModeRequiresLinearFiltering(texture.scaleMode) || !isFloat32Texture(texture) || this._float32Filterable) {
      return;
    }

    const format = floatTextureFormat(texture);

    throw new RenderError({
      code: 'unsupported-format',
      backendType: RenderBackendType.WebGl2,
      message: `Texture format '${format}' requires 'OES_texture_float_linear' for linear sampling on this context. Use nearest sampling or check backend.getColorFormatCapabilities(TextureFormat.Rgba32F).filterable.`,
    });
  }

  private _assertTargetBlendable(target: RenderTarget): void {
    if (target.root) {
      return;
    }

    const attachments = target instanceof MultiRenderTarget ? target.attachments : [target as RenderTexture];

    for (const attachment of attachments) {
      if (!this.getColorFormatCapabilities(attachment.format).blendable) {
        throw new RenderError({
          code: 'unsupported-format',
          backendType: RenderBackendType.WebGl2,
          message: `Render target format '${attachment.format}' does not support fixed-function blending on this context. Check backend.getColorFormatCapabilities(format).blendable.`,
        });
      }
    }
  }

  /**
   * Upload `texture`'s current contents into its already-bound GL texture and
   * re-stamp `state`. Split out of {@link _syncTexture}; never called for a
   * texture whose version the state already carries.
   */
  private _syncTextureUpload(texture: Texture | RenderTexture, state: ManagedTextureState, version: number): ManagedTextureState {
    const gl = this._context;
    const compressedPayload = compressedPayloadOf(texture);

    if (texture instanceof DataTexture) {
      // `instanceof DataTexture` narrows to `DataTexture<any>` (the generic is
      // erased), so `texture.format` widens to `any`; the class invariant
      // guarantees it is a `DataTextureFormat`, so restore that type here.
      const format: DataTextureFormat = texture.format;
      const formatInfo = webgl2DataTextureFormat(format);
      const region = texture._consumeDirtyRegion();
      const needsAlloc = state.version === -1 || state.width !== texture.width || state.height !== texture.height;

      // Our DataTexture buffers are tightly packed (no per-row padding), but
      // WebGL defaults UNPACK_ALIGNMENT to 4. For single-byte (r8) data a
      // sub-region upload whose width isn't a multiple of 4 would be misread
      // - or rejected with INVALID_OPERATION for height > 1 - leaving the
      // region un-uploaded. That is exactly what corrupts a partial glyph-
      // atlas upload when new glyphs first appear after the initial full
      // upload (e.g. switching to a scene with new characters). Force tight
      // packing for the upload, then restore the GL default.
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);

      const bytesPerPixel = dataTextureBytesPerPixel(format);

      if (needsAlloc || region === null || region.full) {
        gl.texImage2D(
          gl.TEXTURE_2D,
          0,
          formatInfo.internalFormat,
          texture.width,
          texture.height,
          0,
          formatInfo.format,
          formatInfo.type,
          texture.buffer,
        );
        this._bookTextureStorage(state, texture, bytesPerPixel);
        this._accountant.recordTextureUpload(texture.width * texture.height * bytesPerPixel);
      } else {
        const channels = formatInfo.channels;
        const rowChannels = texture.width * channels;

        // A region is already contiguous and tightly packed in the row-major
        // buffer when it spans full rows, and equally when it is a single row
        // (however narrow - one row never straddles a gap). Both let the
        // `(..., srcData, srcOffset)` overload read straight out of the texture
        // buffer at an element offset, with nothing to pack. Between them they
        // cover every shape the engine's own uploads take: full-width bands
        // (ring-buffer style writes, a whole transform store) and single-row
        // spans (a patched transform row, a dirty range inside one texture
        // line), so the packing path below is left to genuinely rectangular
        // sub-regions like a partial glyph-atlas update.
        if ((region.x === 0 && region.width === texture.width) || region.height === 1) {
          gl.texSubImage2D(
            gl.TEXTURE_2D,
            0,
            region.x,
            region.y,
            region.width,
            region.height,
            formatInfo.format,
            formatInfo.type,
            texture.buffer,
            region.y * rowChannels + region.x * channels,
          );
        } else {
          // The rows are no longer contiguous, so lift the sub-region out of
          // the row-major buffer into a reusable scratch view (grown once,
          // never reallocated per call - see `_acquirePartialUploadScratch`)
          // that gl.texSubImage2D can read as one tightly packed block.
          const subRowChannels = region.width * channels;
          const subView = this._acquirePartialUploadScratch(state, format, region.width * region.height * channels);
          const source = texture.buffer;

          if (subRowChannels <= nativeRowCopyThreshold) {
            for (let row = 0; row < region.height; row++) {
              const sourceStart = (region.y + row) * rowChannels + region.x * channels;
              const targetStart = row * subRowChannels;

              for (let i = 0; i < subRowChannels; i++) {
                // In-bounds: the scratch is sized `region.width * region.height
                // * channels` and the region lies inside the texture buffer.
                subView[targetStart + i] = source[sourceStart + i]!;
              }
            }
          } else {
            for (let row = 0; row < region.height; row++) {
              const sourceStart = (region.y + row) * rowChannels + region.x * channels;

              subView.set(source.subarray(sourceStart, sourceStart + subRowChannels), row * subRowChannels);
            }
          }

          gl.texSubImage2D(
            gl.TEXTURE_2D,
            0,
            region.x,
            region.y,
            region.width,
            region.height,
            formatInfo.format,
            formatInfo.type,
            subView,
            0,
          );
        }

        this._accountant.recordTextureUpload(region.width * region.height * bytesPerPixel);
      }

      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    } else if (texture instanceof RenderTexture) {
      const info = webgl2DataTextureFormat(texture.format);
      const source = texture.source;
      let upload: Uint8Array | Uint16Array | Float32Array | null = null;

      if (source !== null) {
        const bytes = texture.width * texture.height * info.bytesPerPixel;
        const elementBytes = info.bytesPerPixel / 4;

        if (source.byteLength < bytes) {
          throw new RangeError(`RenderTexture source requires at least ${bytes} bytes (got ${source.byteLength}).`);
        }

        // WebGL requires a typed view compatible with `type`; a DataView is
        // not an uploadable pixel view. Keep aligned sources zero-copy and
        // copy only an explicitly unaligned multibyte DataView.
        const aligned = source.byteOffset % elementBytes === 0;
        const buffer = aligned ? source.buffer : source.buffer.slice(source.byteOffset, source.byteOffset + bytes);
        const offset = aligned ? source.byteOffset : 0;

        if (texture.format === TextureFormat.Rgba32F) {
          upload = new Float32Array(buffer, offset, bytes / 4);
        } else if (texture.format === TextureFormat.Rgba16F) {
          upload = new Uint16Array(buffer, offset, bytes / 2);
        } else {
          upload = new Uint8Array(buffer, offset, bytes);
        }
      }

      if (state.version === -1 || state.width !== texture.width || state.height !== texture.height || upload === null) {
        gl.texImage2D(gl.TEXTURE_2D, 0, info.internalFormat, texture.width, texture.height, 0, info.format, info.type, upload);
        this._bookTextureStorage(state, texture, info.bytesPerPixel);

        if (upload !== null) {
          this._accountant.recordTextureUpload(texture.width * texture.height * info.bytesPerPixel);
        }
      } else {
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, texture.width, texture.height, info.format, info.type, upload);
        this._accountant.recordTextureUpload(texture.width * texture.height * info.bytesPerPixel);
      }
    } else if (texture.pixels !== null) {
      const levels = texture.pixels.levels;
      const internalFormat = this._managedColorInternalFormat(texture);
      const needsNormalization = this._needsColorNormalization(texture);
      const allocateChain = needsNormalization && levels.length > 1 && levels.some(({ data }) => !isFullyOpaqueLevel(data));

      if (allocateChain) {
        // A non-base mip cannot be a framebuffer attachment until its texture is mip-complete.
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAX_LEVEL, levels.length - 1);

        for (const [level, { width, height }] of levels.entries()) {
          gl.texImage2D(gl.TEXTURE_2D, level, internalFormat, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
        }
      }

      let uploadedBytes = 0;

      for (const [level, { data, width, height }] of levels.entries()) {
        if (needsNormalization && !isFullyOpaqueLevel(data)) {
          // Allocated uninitialized and filled by the pass, so the write path
          // stays identical to the plain upload below: same destination, same
          // storage format, same accounting.
          if (!allocateChain) {
            gl.texImage2D(gl.TEXTURE_2D, level, internalFormat, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
          }

          this._getTextureNormalizer().normalizePixels({ destination: state.handle, level, width, height, internalFormat }, data);
        } else if (allocateChain) {
          gl.texSubImage2D(gl.TEXTURE_2D, level, 0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, data);
        } else {
          gl.texImage2D(gl.TEXTURE_2D, level, internalFormat, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, data);
        }

        uploadedBytes += data.byteLength;
      }

      state.accountedBytes = this._accountant.reallocate(state.accountedBytes, uploadedBytes);
      this._accountant.recordTextureUpload(uploadedBytes);
    } else if (compressedPayload !== null) {
      const { format, levels } = compressedPayload;
      const internalFormat = this._compressedFormats.internalFormats.get(format);

      if (internalFormat === undefined) {
        throw new RenderError({
          code: 'unsupported-format',
          backendType: RenderBackendType.WebGl2,
          message: `This context cannot sample the compressed texture format "${format}". Declare an asset variant this device supports, or check backend.supportedTextureFormats before constructing the texture.`,
        });
      }

      let uploadedBytes = 0;

      for (const [level, { data, width, height }] of levels.entries()) {
        gl.compressedTexImage2D(gl.TEXTURE_2D, level, internalFormat, width, height, 0, data);
        uploadedBytes += data.byteLength;
      }

      // Booked from the payload rather than through `_bookTextureStorage`: that
      // helper derives its size from a bytes-per-pixel figure and a synthesized
      // mip count, and a compressed chain knows both exactly.
      state.accountedBytes = this._accountant.reallocate(state.accountedBytes, uploadedBytes);
      this._accountant.recordTextureUpload(uploadedBytes);
    } else if (texture.source) {
      const internalFormat = this._managedColorInternalFormat(texture);
      const needsNormalization = this._needsColorNormalization(texture);
      const needsAlloc = state.version === -1 || state.width !== texture.width || state.height !== texture.height;

      if (needsNormalization) {
        if (needsAlloc) {
          gl.texImage2D(gl.TEXTURE_2D, 0, internalFormat, texture.width, texture.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
          this._bookTextureStorage(state, texture, RGBA8_BYTES_PER_PIXEL);
        }

        this._getTextureNormalizer().normalizeImageSource(
          { destination: state.handle, level: 0, width: texture.width, height: texture.height, internalFormat },
          texture.source,
        );
        this._accountant.recordTextureUpload(texture.width * texture.height * RGBA8_BYTES_PER_PIXEL);
      } else {
        gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, texture.premultiplyAlpha);

        try {
          if (needsAlloc) {
            gl.texImage2D(gl.TEXTURE_2D, 0, internalFormat, gl.RGBA, gl.UNSIGNED_BYTE, texture.source);
            this._bookTextureStorage(state, texture, RGBA8_BYTES_PER_PIXEL);
          } else {
            gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, texture.width, texture.height, gl.RGBA, gl.UNSIGNED_BYTE, texture.source);
          }

          this._accountant.recordTextureUpload(texture.width * texture.height * RGBA8_BYTES_PER_PIXEL);
        } finally {
          gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
          gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.BROWSER_DEFAULT_WEBGL);
        }
      }
    }

    if (texture.generateMipMap && (texture instanceof RenderTexture || (texture.pixels === null && texture.source !== null))) {
      gl.generateMipmap(gl.TEXTURE_2D);
    }

    // Mip completeness requires every level from 0 to TEXTURE_MAX_LEVEL to be
    // present, or the texture samples as incomplete (undefined/black) under a
    // mip-aware MIN filter. Clamp it to what was actually uploaded instead of
    // leaving the GL default (1000), which only an auto-generated full pyramid
    // satisfies.
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_BASE_LEVEL, 0);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAX_LEVEL, this._uploadedMipLevelCount(texture) - 1);

    state.version = version;
    state.width = texture.width;
    state.height = texture.height;

    return state;
  }

  /**
   * Whether `texture`'s colour content has to be premultiplied by a GPU pass.
   *
   * All three guards are load-bearing, and each one on its own rules the pass out:
   *  - `premultiplyAlpha` is the upload-normalization request. False means the
   *    caller wants straight storage, which is not the same thing as straight
   *    *blending* downstream.
   *  - `colorSpace === 'none'` is numeric data. Multiplying a normal map or an
   *    SDF channel by alpha would corrupt it, which is also why
   *    `setPremultiplyAlpha` rejects the combination outright.
   *  - `alphaMode === 'premultiplied'` means the source is ALREADY associated. A
   *    second multiply would darken every translucent texel by its own alpha.
   *
   * A browser source then needs the pass only for sRGB storage, because only an
   * sRGB destination encodes on write: the pass exists to premultiply DECODED
   * values, and `UNPACK_PREMULTIPLY_ALPHA_WEBGL` multiplies the same bytes by the
   * same alpha into the same linear destination for free. Raw bytes have no such
   * flag, so a straight colour payload always takes the pass.
   */
  private _needsColorNormalization(texture: Texture): boolean {
    if (!texture.premultiplyAlpha || texture.colorSpace === 'none' || texture.alphaMode !== 'straight') {
      return false;
    }

    return texture.source === null || texture.colorSpace === 'srgb';
  }

  /**
   * Storage format for a managed colour texture, given its resolved interpretation.
   *
   * The staging texture of a normalization pass takes the same format, which is
   * what puts the hardware sRGB decode on the read and the encode back on the
   * write; the two must never disagree, or the pass would premultiply encoded
   * values and store a differently-encoded result.
   */
  private _managedColorInternalFormat(texture: Texture): number {
    return texture.colorSpace === 'srgb' ? this._context.SRGB8_ALPHA8 : this._context.RGBA8;
  }

  /**
   * Part of {@link WebGl2ColorNormalizationHost}: hand the pass a destination
   * that is safe to attach, and stop this backend from trusting its caches.
   */
  public releaseForColorNormalization(destination: WebGLTexture): void {
    const boundHandles = this._boundHandles;
    const activeUnit = this._textureUnit;

    for (let unit = 0; unit < boundHandles.length; unit++) {
      if (boundHandles[unit] === destination) {
        this._setTextureUnit(unit);
        this._bindTextureHandle(null);
      }
    }

    this._setTextureUnit(activeUnit);

    // The pass binds its own framebuffer, program and VAO, so the caches below
    // describe state GL no longer holds. Forgetting them costs one re-bind per
    // upload; trusting them would cost a draw that samples the previous frame's
    // texture. The texture-unit cache is not among them: the pass hands back the
    // two units it borrowed, and `restoreAfterColorNormalization` records them.
    this._boundFramebuffer = null;
    this._shader = null;
    this._shaderConnectionRevision = -1;
    this._vao = null;
  }

  /**
   * Part of {@link WebGl2ColorNormalizationHost}: re-apply what this backend
   * owns, and record the texture bindings the pass put back so the unit cache
   * keeps describing what GL holds - a render target the pass restored onto a
   * unit has to stay releasable from it.
   */
  public restoreAfterColorNormalization(
    unitZeroBinding: WebGLTexture | null,
    activeUnit: number,
    activeBinding: WebGLTexture | null,
  ): void {
    this._boundHandles[0] = unitZeroBinding;
    this._boundHandles[activeUnit] = activeBinding;
    this._bindRenderTarget(this._renderTarget);
  }

  private _getTextureNormalizer(): WebGl2TextureNormalizer {
    return (this._textureNormalizer ??= new WebGl2TextureNormalizer(
      this._context,
      {
        releaseForColorNormalization: destination => this.releaseForColorNormalization(destination),
        restoreAfterColorNormalization: (unitZeroBinding, activeUnit, activeBinding) =>
          this.restoreAfterColorNormalization(unitZeroBinding, activeUnit, activeBinding),
      },
      this._accountant,
    ));
  }

  private _assertFramebufferComplete(): void {
    const gl = this._context;

    // A lost context reports FRAMEBUFFER_UNSUPPORTED for every framebuffer, also before its loss event
    // arrives; nothing reaches the device and the restore path rebuilds every attachment.
    if (this.contextLost) {
      return;
    }

    const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);

    if (status !== gl.FRAMEBUFFER_COMPLETE) {
      throw new RenderError({
        code: 'unsupported-format',
        backendType: RenderBackendType.WebGl2,
        message: `WebGL framebuffer is incomplete (status ${status}).`,
      });
    }
  }

  /** Writes into `out` and returns it - see {@link _clipPixelStack} for why nothing here allocates. */
  private _toClipPixels(bounds: Rectangle, out: PixelClipBoundsState): PixelClipBoundsState {
    const topLeft = this._renderTarget._mapCoordsToPixelInPlace(this._clipPointA.set(bounds.left, bounds.top));
    const bottomRight = this._renderTarget._mapCoordsToPixelInPlace(this._clipPointB.set(bounds.right, bounds.bottom));
    const minX = Math.min(topLeft.x, bottomRight.x);
    const maxX = Math.max(topLeft.x, bottomRight.x);
    const minY = Math.min(topLeft.y, bottomRight.y);
    const maxY = Math.max(topLeft.y, bottomRight.y);
    const targetWidth = this._renderTarget.width;
    const targetHeight = this._renderTarget.height;
    const x = Math.max(0, Math.min(targetWidth, Math.floor(minX)));
    const right = Math.max(0, Math.min(targetWidth, Math.ceil(maxX)));
    const yTop = Math.max(0, Math.min(targetHeight, Math.floor(minY)));
    const bottom = Math.max(0, Math.min(targetHeight, Math.ceil(maxY)));
    const width = Math.max(0, right - x);
    const height = Math.max(0, bottom - yTop);
    const y = Math.max(0, targetHeight - bottom);

    out.x = x;
    out.y = y;
    out.width = width;
    out.height = height;

    return out;
  }

  /** Writes the intersection into `out`, which may alias neither input. */
  private _intersectClips(first: PixelClipBoundsState, second: PixelClipBoundsState, out: PixelClipBoundsState): void {
    const left = Math.max(first.x, second.x);
    const bottom = Math.max(first.y, second.y);
    const right = Math.min(first.x + first.width, second.x + second.width);
    const top = Math.min(first.y + first.height, second.y + second.height);

    out.x = left;
    out.y = bottom;
    out.width = Math.max(0, right - left);
    out.height = Math.max(0, top - bottom);
  }

  private _applyClipState(): void {
    const gl = this._context;

    if (this._clipDepth === 0) {
      gl.disable(gl.SCISSOR_TEST);

      return;
    }

    // In-bounds: the empty-stack case returned above, so the top entry exists.
    const clip = this._clipPixelStack[this._clipDepth - 1]!;
    const scaleX = this._renderTarget.root && this._renderTarget.width > 0 ? this._canvas.width / this._renderTarget.width : 1;
    const scaleY = this._renderTarget.root && this._renderTarget.height > 0 ? this._canvas.height / this._renderTarget.height : 1;
    const x = Math.floor(clip.x * scaleX);
    const y = Math.floor(clip.y * scaleY);
    const width = Math.max(0, Math.round(clip.width * scaleX));
    const height = Math.max(0, Math.round(clip.height * scaleY));

    gl.enable(gl.SCISSOR_TEST);
    gl.scissor(x, y, width, height);
  }
}

// Content + render textures upload as gl.RGBA / gl.UNSIGNED_BYTE = 4 bytes/px.
const RGBA8_BYTES_PER_PIXEL = 4;
// DEPTH24_STENCIL8 packs a 24-bit depth value and an 8-bit stencil value into
// one 32-bit texel, for both the sampleable-texture and renderbuffer forms of
// a target's depth/stencil attachment.
const DEPTH_STENCIL8_BYTES_PER_PIXEL = 4;
const colorFormatCapabilities = (
  renderable: boolean,
  filterable: boolean,
  blendable: boolean,
  sampleCounts: readonly number[],
): ColorFormatCapabilities => ({
  renderable,
  filterable,
  blendable,
  sampleCounts,
});

/** The answer every format falls back to: one sample per pixel. */
const singleSampleCount: readonly number[] = [1];

/** Whether a `SAMPLES` answer can be walked as a list of counts. */
const isIndexable = (value: unknown): value is ArrayLike<unknown> =>
  typeof value === 'object' && value !== null && typeof (value as { length?: unknown }).length === 'number';

/**
 * Normalize a `SAMPLES` query answer into an ascending list of usable counts.
 *
 * The spec types the answer as an `Int32Array`, but a driver that reports a
 * bare count still means one supported count and anything unrecognized means
 * none this engine can act on - so both collapse to `1` rather than to a count
 * a `renderbufferStorageMultisample` call would then reject.
 */
const normalizeSampleCounts = (reported: unknown): readonly number[] => {
  const unique = new Set<number>([1]);

  if (typeof reported === 'number') {
    if (Number.isInteger(reported) && reported > 0) {
      unique.add(reported);
    }
  } else if (isIndexable(reported)) {
    for (let index = 0; index < reported.length; index++) {
      const value = reported[index];

      if (typeof value === 'number' && Number.isInteger(value) && value > 0) {
        unique.add(value);
      }
    }
  }

  return unique.size === 1 ? singleSampleCount : [...unique].sort((a, b) => a - b);
};

// TEXTURE_MAG_FILTER only accepts NEAREST/LINEAR; the mip-aware ScaleModes
// variants are valid for TEXTURE_MIN_FILTER alone and raise GL_INVALID_ENUM
// on MAG. ScaleModes reserves its low bit for this: 0 selects the nearest
// family, 1 the linear family, independent of the mip suffix.
const baseScaleFilter = (scaleMode: ScaleModes): ScaleModes => ((scaleMode & 1) === 1 ? ScaleModes.Linear : ScaleModes.Nearest);

const scaleModeRequiresLinearFiltering = (scaleMode: ScaleModes): boolean =>
  scaleMode === ScaleModes.Linear ||
  scaleMode === ScaleModes.LinearMipmapNearest ||
  scaleMode === ScaleModes.NearestMipmapLinear ||
  scaleMode === ScaleModes.LinearMipmapLinear;

const isFloat32Texture = (texture: Texture | RenderTexture): boolean =>
  texture instanceof RenderTexture
    ? texture.format === TextureFormat.Rgba32F
    : texture instanceof DataTexture && (texture.format === TextureFormat.R32F || texture.format === TextureFormat.Rgba32F);

const floatTextureFormat = (texture: Texture | RenderTexture): string => {
  if (texture instanceof RenderTexture || texture instanceof DataTexture) {
    return String(texture.format);
  }

  return 'unknown';
};

interface WebGl2DataTextureFormatInfo {
  readonly internalFormat: number; // gl.R8 / gl.R32F / gl.RGBA8 / gl.RGBA16F / gl.RGBA32F
  readonly format: number; // gl.RED / gl.RGBA
  readonly type: number; // gl.UNSIGNED_BYTE / gl.HALF_FLOAT / gl.FLOAT
  readonly channels: number;
  readonly bytesPerPixel: number;
}

type WebGl2DataTextureFormatTable = Readonly<Record<DataTextureFormat | ColorTextureFormat, WebGl2DataTextureFormatInfo>>;

/**
 * The descriptor table, built once and handed out by reference. `_syncTexture`
 * resolves a format for every dirty texture in every frame, so returning a fresh
 * object literal per call meant one descriptor allocation per texture sync.
 *
 * Built on first use rather than at module scope: the enum values are read off
 * the `WebGL2RenderingContext` global, which a plain Node import of the engine
 * does not have. `formatTableSource` keys the cache on the global's identity, so
 * a scope that installs (or replaces) the class after the first lookup still
 * gets a table built from it.
 */
let formatTableSource: unknown = null;
let formatTable: WebGl2DataTextureFormatTable | null = null;

// Only the descriptors are frozen - they are what leaves this module, so they
// are what a call site could otherwise mutate. The table holding them stays a
// plain object: `Object.freeze` on the container buys nothing here (it never
// escapes) and would only risk pushing the per-call keyed lookup out of V8's
// fast property path.
const buildWebgl2DataTextureFormatTable = (gl: typeof WebGL2RenderingContext): WebGl2DataTextureFormatTable => ({
  [TextureFormat.R8]: Object.freeze({ internalFormat: gl.R8, format: gl.RED, type: gl.UNSIGNED_BYTE, channels: 1, bytesPerPixel: 1 }),
  [TextureFormat.R32F]: Object.freeze({ internalFormat: gl.R32F, format: gl.RED, type: gl.FLOAT, channels: 1, bytesPerPixel: 4 }),
  [TextureFormat.Rgba8]: Object.freeze({
    internalFormat: gl.RGBA8,
    format: gl.RGBA,
    type: gl.UNSIGNED_BYTE,
    channels: 4,
    bytesPerPixel: 4,
  }),
  [TextureFormat.Rgba8Srgb]: Object.freeze({
    internalFormat: gl.SRGB8_ALPHA8,
    format: gl.RGBA,
    type: gl.UNSIGNED_BYTE,
    channels: 4,
    bytesPerPixel: 4,
  }),
  [TextureFormat.Rgba16F]: Object.freeze({
    internalFormat: gl.RGBA16F,
    format: gl.RGBA,
    type: gl.HALF_FLOAT,
    channels: 4,
    bytesPerPixel: 8,
  }),
  [TextureFormat.Rgba32F]: Object.freeze({ internalFormat: gl.RGBA32F, format: gl.RGBA, type: gl.FLOAT, channels: 4, bytesPerPixel: 16 }),
});

// Handles both DataTexture (single- and four-channel) and RenderTexture
// (four-channel color attachment) formats - the four-channel entries overlap.
const webgl2DataTextureFormat = (format: DataTextureFormat | ColorTextureFormat): WebGl2DataTextureFormatInfo => {
  const gl = WebGL2RenderingContext;
  let table = formatTable;

  if (table === null || formatTableSource !== gl) {
    table = buildWebgl2DataTextureFormatTable(gl);
    formatTableSource = gl;
    formatTable = table;
  }

  return table[format];
};
