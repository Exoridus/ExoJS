/// <reference types="@webgpu/types" />

import { Color } from '#core/Color';
import { Matrix } from '#math/Matrix';
import type { Rectangle } from '#math/Rectangle';
import type { Geometry } from '#rendering/geometry/Geometry';
import type { GpuResourceAccountant } from '#rendering/GpuResourceAccountant';
import type { RenderPassCoordinator } from '#rendering/pass/RenderPassCoordinator';
import { type RenderPassDescriptor, type RenderPassLoad, StencilAttachmentMode } from '#rendering/pass/RenderPassDescriptor';
import type { RenderStats } from '#rendering/RenderStats';
import type { RenderTarget } from '#rendering/RenderTarget';
import type { View } from '#rendering/View';

import { WebGpuStencilMode } from './stencilState';
import type { WebGpuTimestampSink } from './WebGpuGpuTimer';
import { stencilAttachmentFormat, WebGpuStencilClipper } from './WebGpuStencilClipper';

/** Pixel-space scissor rectangle, as returned by the backend. @internal */
interface ScissorRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/**
 * The active GPU render pass owned by the coordinator: the command encoder, the
 * open pass encoder, and the target/view/stencil state it was opened for.
 */
export interface WebGpuActiveRenderPass {
  readonly encoder: GPUCommandEncoder;
  readonly pass: GPURenderPassEncoder;
  readonly targetFormat: GPUTextureFormat;
  /** Color and depth/stencil sample count, also required by native render bundles. */
  readonly sampleCount: number;
  readonly view: View;
  /**
   * The view's {@link View.updateId} captured when this pass was opened.
   * Renderers compare it against the live `view.updateId` before rewriting the
   * shared projection uniform into a still-open pass: a bump means the same View
   * object was mutated (e.g. a camera pan with no identity change) between two
   * merged flushes, which would retroactively re-project batches already
   * recorded here - so the renderer ends the pass first.
   */
  readonly viewUpdateId: number;
  readonly stencilEnabled: boolean;
  readonly stencilRef: number;
  /** Whether this pass carries a writable depth aspect. */
  readonly depthWrites: boolean;
}

/**
 * The reused descriptor's `depthStencilAttachment` has to be assignable to
 * `undefined` (a pass without a stencil clip clears it), which the generated
 * WebGPU types do not allow under `exactOptionalPropertyTypes`.
 */
type ReusablePassDescriptor = Omit<GPURenderPassDescriptor, 'depthStencilAttachment' | 'timestampWrites'> & {
  depthStencilAttachment?: GPURenderPassDepthStencilAttachment | undefined;
  timestampWrites?: GPURenderPassTimestampWrites | undefined;
};

/** Hoisted: the encoder descriptor is a constant, and `acquirePass` runs per pass. */
const commandEncoderDescriptor: GPUCommandEncoderDescriptor = { label: 'pass-coordinator:command-encoder' };

interface StencilClipEntry {
  readonly shape: Geometry;
  readonly transform: Matrix;
  readonly scissor: ScissorRect | null;
}

interface StencilAttachmentState {
  readonly width: number;
  readonly height: number;
  readonly sampleCount: number;
}

/**
 * The minimal surface of {@link WebGpuBackend} the coordinator drives. Declared
 * structurally so the coordinator is decoupled from the backend class and is
 * unit-testable with a mock.
 * @internal
 */
export interface WebGpuPassBackend {
  /**
   * The persistent clear colour, read and restored around a child pass -
   * `clear(colour)` writes through to it.
   */
  readonly clearColor: Color;
  /**
   * Set the persistent clear colour. Restoring it after a child pass has to go
   * through this rather than mutating {@link clearColor} in place: on WebGL2 the
   * value is mirrored into GL state here and nowhere else per frame, so an
   * in-place write would leave the object and the context disagreeing.
   */
  setClearColor(color: Color): unknown;
  readonly renderTarget: RenderTarget;
  readonly view: View;
  readonly device: GPUDevice;
  readonly accountant?: GpuResourceAccountant;
  readonly renderTargetFormat: GPUTextureFormat;
  readonly renderTargetSampleCount: number;
  readonly renderTargetFormats: readonly GPUTextureFormat[];
  readonly stats: RenderStats;
  setRenderTarget(target: RenderTarget | null): unknown;
  setView(view: View | null): unknown;
  clear(color?: Color): unknown;
  flush(): unknown;
  /** Submits queued draws and ends the open pass without closing the frame GPU timing window. */
  flushPending(): unknown;
  pushScissorRect(bounds: Rectangle): unknown;
  popScissorRect(): unknown;
  createColorAttachment(index?: number): GPURenderPassColorAttachment;
  /** Colour attachments the bound target contributes to a pass; `1` for every ordinary target. */
  readonly colorAttachmentCount: number;
  getScissorRect(): ScissorRect | null;
  submit(commandBuffer: GPUCommandBuffer): void;
  /** Whether `target` already holds rendered content this frame. */
  _targetHasContent(target: RenderTarget): boolean;
  /** Physical (backing-store) pixel size of `target`'s colour attachment. */
  _getAttachmentPixelSize(target: RenderTarget): { readonly width: number; readonly height: number };
  /** The depth/stencil attachment view of a target that owns a depth texture. */
  _getDepthAttachmentView(target: RenderTarget): GPUTextureView;
}

/**
 * WebGPU implementation of {@link RenderPassCoordinator}.
 *
 * Owns the GPU render-pass mechanics (acquire/end the active
 * `GPURenderPassEncoder`), the clear-vs-load decision, and geometric stencil
 * clipping: a per-target `depth24plus-stencil8` attachment
 * shared across the multiple submits of a clip scope (via `stencilLoadOp:'load'`)
 * plus a position-only stencil-write pipeline. Renderers select stencil-enabled
 * content pipelines while {@link stencilActive} is true.
 */
export class WebGpuPassCoordinator implements RenderPassCoordinator {
  private readonly _backend: WebGpuPassBackend;
  /**
   * Scratch colour used only to restore the clear colour after a child pass.
   * One per coordinator rather than one per pass: child passes nest, but each
   * level holds its own four channel values in locals and restores
   * innermost-first, so a single instance is never read across levels.
   */
  private readonly _clearColorScratch = new Color();
  private readonly _stencil = new WebGpuStencilClipper();
  private readonly _stencilDepths = new Map<RenderTarget, number>();
  private readonly _stencilStacks = new Map<RenderTarget, StencilClipEntry[]>();
  private readonly _stencilAttachments = new Map<RenderTarget, StencilAttachmentState>();
  private _stencilConnected = false;
  private _stencilWriteInProgress = false;
  private _depthWriteScopes = 0;
  private _stencilAttachmentRequested = false;
  /**
   * Targets whose depth aspect must be cleared by the next pass that writes
   * depth, because their colour attachment was cleared since the last one.
   */
  private readonly _depthClearPending = new Set<RenderTarget>();
  private _stencilLoadOp: GPULoadOp = 'load';
  private _stencilRef = 0;
  private _active: WebGpuActiveRenderPass | null = null;
  private _activeTargetVersion = -1;
  private _passHasDraws = false;
  private readonly _retiredResources: Array<{ destroy(): void }> = [];
  /** Reused render-pass descriptor and its colour-attachment list - see {@link acquirePass}. */
  private readonly _colorAttachments: Array<GPURenderPassColorAttachment | null> = [null];
  private readonly _passDescriptor: ReusablePassDescriptor = {
    label: 'pass-coordinator:render-pass',
    colorAttachments: this._colorAttachments,
  };
  private _depthClearDescriptor: ReusablePassDescriptor | null = null;

  /**
   * Set by the backend while GPU timing is on, so each pass this coordinator
   * opens is bracketed by a hardware timestamp pair. `null` costs one null check
   * per pass and nothing else.
   * @internal
   */
  public gpuTimer: WebGpuTimestampSink | null = null;

  /** @internal */
  public constructor(backend: WebGpuPassBackend) {
    this._backend = backend;
  }

  public get activeTarget(): RenderTarget {
    return this._backend.renderTarget;
  }

  public get activeView(): View {
    return this._backend.view;
  }

  public get hasActivePass(): boolean {
    return this._active !== null;
  }

  /** The open GPU pass, or `null` when none is open. */
  public get activePass(): WebGpuActiveRenderPass | null {
    return this._active;
  }

  /**
   * Whether the open pass holds draws recorded by anyone - this renderer or
   * another one. The pass survives a renderer switch, so a renderer's own
   * cursors no longer answer "would mutating a resource now retroactively
   * change a draw already in this pass": the draw may belong to a renderer that
   * flushed earlier into the same pass.
   *
   * The contract deliberately stops at a boolean. Guards against a *shared*
   * resource being mutated under recorded draws (the transform storage buffer,
   * managed texture content) need only "does this pass hold any draw" - never
   * "whose". Every "is it mine" question is answered locally, by comparing
   * against {@link activePass} by identity.
   */
  public get passHasDraws(): boolean {
    return this._passHasDraws;
  }

  /**
   * Record that a draw was encoded into the open pass. Called by every renderer
   * at the site that bumps `stats.drawCalls`. A no-op with no pass open.
   */
  public markPassDraws(): void {
    if (this._active !== null) {
      this._passHasDraws = true;
    }
  }

  /**
   * Whether the passes opened from now on carry a writable depth aspect. False
   * unless a depth-writing draw asked for one AND the bound target owns a depth
   * attachment to write into. Part of the renderer SDK contract.
   */
  public get depthWritesActive(): boolean {
    return this._depthWriteScopes > 0 && this._backend.renderTarget.hasDepth;
  }

  /**
   * Open the depth aspect for the draws that follow.
   *
   * A pass either carries a depth/stencil attachment or it does not, and every
   * pipeline recorded into it has to agree - so the pass in progress is ended
   * rather than extended. Pair with {@link endDepthWrites}; a draw between the
   * two must use a pipeline built with the matching depth/stencil state. Nested
   * calls retain the aspect until the last matching end. Flush
   * queued backend draws before entering; prefer {@link withDepthWrites} for a
   * scope that restores ownership when its callback throws.
   */
  public beginDepthWrites(): void {
    if (this._depthWriteScopes > 0) {
      this._depthWriteScopes++;

      return;
    }

    this.endPass();
    this._depthWriteScopes = 1;
  }

  /** Release one depth scope, ending the pass when the last owner exits. A no-op with no owner. */
  public endDepthWrites(): void {
    if (this._depthWriteScopes === 0) {
      return;
    }

    if (--this._depthWriteScopes === 0) {
      this.endPass();
    }
  }

  /** Run synchronous native draws with the target's depth aspect, preserving an outer depth scope. */
  public withDepthWrites(body: () => void): void {
    this._backend.flushPending();
    this.beginDepthWrites();

    try {
      body();
    } finally {
      try {
        this._backend.flushPending();
      } finally {
        this.endDepthWrites();
      }
    }
  }

  /**
   * Whether a geometric stencil clip is currently in effect on the active
   * target. An explicitly requested attachment alone does not activate a clip.
   */
  public get stencilActive(): boolean {
    return this._stencilWriteInProgress || this._activeTargetDepth() > 0;
  }

  /** Selects a content pipeline compatible with the requested attachment and active geometric clip. */
  public get stencilMode(): WebGpuStencilMode {
    if (this.stencilActive) {
      return WebGpuStencilMode.Clip;
    }

    return this._stencilAttachmentRequested ? WebGpuStencilMode.Attachment : WebGpuStencilMode.None;
  }

  /** Current stencil reference value content pipelines must test against. @internal */
  public get stencilReference(): number {
    return this._stencilWriteInProgress ? this._stencilRef : this._activeTargetDepth();
  }

  /**
   * Open (or return the already-open) GPU render pass for the backend's current
   * target/view. Resolves colour load/clear via {@link createColorAttachment},
   * counts the pass, applies the active scissor, and attaches the per-target
   * depth/stencil buffer when requested or required by a geometric clip.
   */
  public acquirePass(): WebGpuActiveRenderPass {
    const sampleCount = this._backend.renderTargetSampleCount ?? 1;

    if (this._active !== null) {
      if (this._active.sampleCount === sampleCount && this._activeTargetVersion === this._backend.renderTarget.version) {
        return this._active;
      }

      this.endPass();
    }

    const backend = this._backend;
    const stencilEnabled = this.stencilMode !== WebGpuStencilMode.None;

    if (stencilEnabled) {
      this._restoreStencilAttachment(sampleCount);
    }

    const stencilRef = this.stencilReference;
    const depthWrites = this.depthWritesActive;
    // Descriptor and attachment list are reused: `beginRenderPass` and
    // `createCommandEncoder` read their descriptors synchronously, so neither
    // has to survive the call. An effect-heavy frame opens hundreds of passes
    // (501 on `filter/color 100`), where a fresh descriptor plus a fresh
    // one-element array per pass is a measurable per-pass cost. The `_active`
    // record below is deliberately NOT pooled - renderers compare it by
    // identity to decide whether their draws are in the open pass.
    const descriptor = this._passDescriptor;

    const attachmentCount = backend.colorAttachmentCount;

    // Length is set before the slots are filled: the array is reused across
    // passes, so a shorter pass after a multi-attachment one would otherwise
    // leave the previous pass's extra views in place and bind them again.
    this._colorAttachments.length = attachmentCount;

    for (let index = 0; index < attachmentCount; index++) {
      this._colorAttachments[index] = backend.createColorAttachment(index);
    }

    const encoder = backend.device.createCommandEncoder(commandEncoderDescriptor);

    if (!depthWrites && this._depthClearPending.has(backend.renderTarget)) {
      // Ordinary 2D pipelines intentionally carry no depth state. Clear the
      // owned attachment in a separate, draw-free pass so it is immediately
      // sampleable even when every spatial object was culled.
      const clearDescriptor = (this._depthClearDescriptor ??= {
        label: 'pass-coordinator:depth-clear',
        colorAttachments: [],
      });

      clearDescriptor.depthStencilAttachment = this._createDepthStencilAttachment(backend.renderTarget, false, true);
      clearDescriptor.timestampWrites = this.gpuTimer?.acquirePassWrites();
      encoder.beginRenderPass(clearDescriptor as GPURenderPassDescriptor).end();
      backend.stats.renderPasses++;

      if (typeof backend.stats.encoderRenderPasses === 'number') {
        backend.stats.encoderRenderPasses++;
      }
    }

    descriptor.depthStencilAttachment =
      stencilEnabled || depthWrites ? this._createDepthStencilAttachment(backend.renderTarget, stencilEnabled, depthWrites) : undefined;
    // Written unconditionally for the same reason as the attachment above: the
    // descriptor is reused, so a `timestampWrites` left on it by the last timed
    // pass would follow it into untimed passes and overwrite query slots whose
    // values have already been recorded.
    descriptor.timestampWrites = this.gpuTimer?.acquirePassWrites();

    // Cast, not `delete`: an absent optional dictionary member and one set to
    // `undefined` are the same thing to WebIDL, while `delete` would push the
    // reused descriptor into dictionary mode. `exactOptionalPropertyTypes` is
    // what makes the two spellings differ to TypeScript, not to the browser.
    const pass = encoder.beginRenderPass(descriptor as GPURenderPassDescriptor);

    this._passHasDraws = false;
    backend.stats.renderPasses++;

    if (typeof backend.stats.encoderRenderPasses === 'number') {
      backend.stats.encoderRenderPasses++;
    }

    const scissor = backend.getScissorRect();

    if (scissor !== null) {
      this._applyScissor(pass, scissor);
    }

    this._applyViewport(pass);

    if (stencilEnabled) {
      pass.setStencilReference(stencilRef);
    }

    this._active = {
      encoder,
      pass,
      targetFormat: backend.renderTargetFormat,
      sampleCount,
      view: backend.view,
      viewUpdateId: backend.view.updateId,
      stencilEnabled,
      stencilRef,
      depthWrites,
    };
    this._activeTargetVersion = backend.renderTarget.version;

    return this._active;
  }

  /**
   * Drop the open pass WITHOUT ending or submitting it. Used for failed writes and teardown,
   * where the recorded draws must not reach the queue at all: backend destroy,
   * and device-loss teardown, where the encoder belongs to the dead device.
   *
   * Leaving `_active` set is the failure this exists to prevent. The coordinator
   * instance outlives a device-loss recovery, and {@link acquirePass}
   * short-circuits on an already-open pass - so a pass left open across the
   * teardown would be handed back to the RESTORED device, which would then
   * record every later frame into the dead device's encoder, silently and for
   * the rest of the session. Operations on a lost device do not throw, so
   * nothing would surface the breakage.
   * @internal
   */
  public discardPass(): void {
    this._active = null;
    this._passHasDraws = false;
    this._destroyRetiredResources();
  }

  /** Release resources after the open pass stops referring to them. @internal */
  public _retireResource(resource: { destroy(): void }): void {
    if (this._active === null) {
      resource.destroy();
    } else {
      this._retiredResources.push(resource);
    }
  }

  /** End and submit the active GPU pass, if any. Idempotent. */
  public endPass(): void {
    const active = this._active;

    if (active === null) {
      return;
    }

    this._active = null;
    this._passHasDraws = false;

    try {
      active.pass.end();
      this._backend.submit(active.encoder.finish());
    } finally {
      this._destroyRetiredResources();
    }
  }

  private _destroyRetiredResources(): void {
    try {
      for (const resource of this._retiredResources) {
        resource.destroy();
      }
    } finally {
      this._retiredResources.length = 0;
    }
  }

  private _setStencilAttachmentRequested(requested: boolean): void {
    if (this._stencilAttachmentRequested !== requested) {
      // Queued draws must finish with the attachment mode they were recorded for.
      this._backend.flushPending();
      this.endPass();
      this._stencilAttachmentRequested = requested;
    }
  }

  public beginPass(descriptor: RenderPassDescriptor): void {
    this._backend.setRenderTarget(descriptor.target);
    this._backend.setView(descriptor.view);
    this._setStencilAttachmentRequested(descriptor.stencil === StencilAttachmentMode.Enabled);

    if (descriptor.load === 'clear') {
      this._backend.clear(descriptor.clearColor ?? undefined);
    }
  }

  public withChildPass(descriptor: RenderPassDescriptor, body: () => void): void {
    const previousTarget = this._backend.renderTarget;
    const previousView = this._backend.view;
    const previousStencilAttachmentRequested = this._stencilAttachmentRequested;
    // The clear colour is pass state too, and `backend.clear(colour)` writes it
    // through to the persistent one. Without restoring it, a single effect
    // capture -- which clears to transparent black -- silently repaints every
    // later frame's background: the app's `clearColor` is gone for the rest of
    // the session. Saved as four numbers rather than a cloned Color because
    // child passes nest and this is the effect path's hot loop.
    const { r: previousR, g: previousG, b: previousB, a: previousA } = this._backend.clearColor;

    try {
      this.beginPass(descriptor);
      body();
    } finally {
      // Target changes flush before rebinding; a same-target mode change must
      // also finish the child's queued draws before restoring the attachment.
      if (this._backend.renderTarget === previousTarget) {
        this._setStencilAttachmentRequested(previousStencilAttachmentRequested);
      }

      this._backend.setRenderTarget(previousTarget);
      this._backend.setView(previousView);
      this._stencilAttachmentRequested = previousStencilAttachmentRequested;
      this._backend.setClearColor(this._clearColorScratch.set(previousR, previousG, previousB, previousA));
    }
  }

  public updateScissor(): void {
    if (this._active === null) {
      return;
    }

    if (this._activeTargetVersion !== this._backend.renderTarget.version) {
      this.endPass();

      return;
    }

    this._applyScissor(this._active.pass, this._backend.getScissorRect());
  }

  public pushScissorRect(bounds: Rectangle): void {
    this._backend.pushScissorRect(bounds);
  }

  public popScissorRect(): void {
    this._backend.popScissorRect();
  }

  /**
   * Establish a geometric stencil clip on the active target. The shape silhouette
   * is incremented into the stencil buffer where it covers the already-valid
   * region (intersection on nesting); subsequent content draws are restricted to
   * the new depth via the stencil-enabled content pipelines.
   */
  public pushStencilClip(shape: Geometry, transform: Matrix): void {
    const target = this._backend.renderTarget;
    const depth = this._stencilDepths.get(target) ?? 0;

    if (depth >= 255) {
      throw new Error('Stencil clip nesting exceeds the 255-level limit.');
    }

    this._connectStencil();
    this.endPass();

    // The write pass tests stencil == depth and increments to depth+1. At the
    // outermost level the stencil aspect is cleared first so stale values from a
    // previous frame cannot leak in; deeper levels load the existing buffer.
    this._stencilWriteInProgress = true;
    this._stencilRef = depth;
    this._stencilLoadOp = depth === 0 ? 'clear' : 'load';

    try {
      const active = this.acquirePass();

      this._stencil.draw(active.pass, this._backend.renderTargetFormats, true, shape, transform, active.view, active.sampleCount);
      this.markPassDraws();
      this.endPass();
    } catch (error) {
      // A partial stencil write must never reach the queue.
      this.discardPass();

      throw error;
    } finally {
      this._stencilWriteInProgress = false;
      this._stencilRef = depth;
    }

    this._stencilDepths.set(target, depth + 1);
    this._stencilRef = depth + 1;
    const scissor = this._backend.getScissorRect();
    this._getStencilStack(target).push({
      shape,
      transform: new Matrix().copy(transform),
      scissor: scissor === null ? null : { ...scissor },
    });
  }

  /** Pop the most recent stencil clip on the active target, restoring the outer level. */
  public popStencilClip(): void {
    const target = this._backend.renderTarget;
    const stack = this._stencilStacks.get(target);
    const entry = stack?.[stack.length - 1];

    if (entry === undefined) {
      return;
    }

    const depth = this._stencilDepths.get(target) ?? 0;

    this.endPass();

    // The decrement pass tests stencil == depth and decrements the region this
    // clip incremented, restoring the outer level. The stencil aspect is loaded.
    this._stencilWriteInProgress = true;
    this._stencilRef = depth;
    this._stencilLoadOp = 'load';

    try {
      const active = this.acquirePass();

      this._stencil.draw(
        active.pass,
        this._backend.renderTargetFormats,
        false,
        entry.shape,
        entry.transform,
        active.view,
        active.sampleCount,
      );
      this.markPassDraws();
      this.endPass();
    } catch (error) {
      // A partial stencil write must never reach the queue.
      this.discardPass();

      throw error;
    } finally {
      this._stencilWriteInProgress = false;
      this._stencilRef = depth;
    }

    stack!.pop();
    this._stencilDepths.set(target, depth - 1);
    this._stencilRef = depth - 1;
  }

  public resolveLoad(target: RenderTarget, clearRequested: boolean): RenderPassLoad {
    // Clear when explicitly requested or when the target holds no content to
    // preserve; otherwise load, so a render texture keeps its prior contents
    // across multiple passes in the same frame.
    const load: RenderPassLoad = clearRequested || !this._backend._targetHasContent(target) ? 'clear' : 'load';

    // Depth follows the colour attachment. The decision is recorded rather than
    // acted on because this runs while the colour attachments are being built,
    // one step ahead of the depth attachment - and because the pass that clears
    // the colour is very often not the one that writes depth.
    if (load === 'clear' && target.hasDepth) {
      this._depthClearPending.add(target);
    }

    return load;
  }

  /**
   * Drop a target's cached stencil attachment and clip state. Called when the
   * target is destroyed so a pooled render texture never reuses a stale buffer.
   * @internal
   */
  public releaseStencilTarget(target: RenderTarget): void {
    if (this._stencilConnected) {
      this._stencil.releaseAttachment(target);
    }

    this._stencilDepths.delete(target);
    this._stencilStacks.delete(target);
    this._stencilAttachments.delete(target);
    this._depthClearPending.delete(target);
  }

  /**
   * Drop all stencil clip bookkeeping (depths, stacks, write/ref state). Invoked
   * on the unbalanced-clip recovery path at the end of a draw plan (see
   * `WebGpuBackend._endDrawPlan`) so a leaked clip cannot corrupt the next frame;
   * backend destroy / device loss go through `destroyStencil` instead. @internal
   */
  public resetStencil(): void {
    this._depthWriteScopes = 0;
    this._stencilAttachmentRequested = false;
    this._stencilDepths.clear();
    this._stencilStacks.clear();
    this._stencilAttachments.clear();
    this._stencilWriteInProgress = false;
    this._stencilRef = 0;
  }

  /** Tear down all stencil GPU resources (device loss / backend destroy). @internal */
  public destroyStencil(): void {
    if (this._stencilConnected) {
      this._stencil.disconnect();
      this._stencilConnected = false;
    }

    this._depthClearPending.clear();
    this._depthWriteScopes = 0;
    this._stencilAttachmentRequested = false;
    this._stencilDepths.clear();
    this._stencilStacks.clear();
    this._stencilAttachments.clear();
    this._stencilWriteInProgress = false;
    this._stencilRef = 0;
  }

  /** Number of unpopped stencil clips across all targets (balance assertion). @internal */
  public unbalancedStencilClips(): number {
    let total = 0;

    for (const stack of this._stencilStacks.values()) {
      total += stack.length;
    }

    return total;
  }

  private _activeTargetDepth(): number {
    return this._stencilDepths.get(this._backend.renderTarget) ?? 0;
  }

  /**
   * Apply the active view's normalized (0..1) viewport as the GPU viewport, so
   * split-screen / pip / minimap views render into their framebuffer region.
   * WebGPU's framebuffer origin is top-left (y-down), so `viewport.y` maps
   * directly - no flip (unlike WebGL2's bottom-left `gl.viewport`). A full
   * viewport is left at the pass default to avoid a redundant call.
   */
  private _applyViewport(pass: GPURenderPassEncoder): void {
    const vp = this._backend.view.viewport;

    if (vp.x === 0 && vp.y === 0 && vp.width === 1 && vp.height === 1) {
      return;
    }

    const { width, height } = this._backend._getAttachmentPixelSize(this._backend.renderTarget);
    const x = Math.floor(vp.x * width);
    const y = Math.floor(vp.y * height);
    const w = Math.max(0, Math.round(vp.width * width));
    const h = Math.max(0, Math.round(vp.height * height));

    pass.setViewport(x, y, w, h, 0, 1);
  }

  private _applyScissor(pass: GPURenderPassEncoder, scissor: ScissorRect | null): void {
    const { width, height } = this._backend._getAttachmentPixelSize(this._backend.renderTarget);
    const x = Math.min(width, scissor?.x ?? 0);
    const y = Math.min(height, scissor?.y ?? 0);

    pass.setScissorRect(x, y, Math.min(width - x, scissor?.width ?? width), Math.min(height - y, scissor?.height ?? height));
  }

  private _connectStencil(): void {
    if (!this._stencilConnected) {
      this._stencil.connect(this._backend.device, this._backend.accountant ?? null);
      this._stencilConnected = true;
    }
  }

  private _getStencilStack(target: RenderTarget): StencilClipEntry[] {
    let stack = this._stencilStacks.get(target);

    if (stack === undefined) {
      stack = [];
      this._stencilStacks.set(target, stack);
    }

    return stack;
  }

  /** Rebuild active clips when their sample-matched attachment must be replaced. */
  private _restoreStencilAttachment(sampleCount: number): void {
    const target = this._backend.renderTarget;
    const { width, height } = this._backend._getAttachmentPixelSize(target);
    const previous = this._stencilAttachments.get(target);

    if (previous?.width === width && previous.height === height && previous.sampleCount === sampleCount) {
      return;
    }

    // Record before replay: its passes re-enter acquirePass with this layout.
    this._stencilAttachments.set(target, { width, height, sampleCount });
    const stack = this._stencilStacks.get(target);

    if (stack === undefined || stack.length === 0) {
      return;
    }

    const writeInProgress = this._stencilWriteInProgress;
    const reference = this._stencilRef;
    const loadOp = this._stencilLoadOp;
    this._stencilWriteInProgress = true;
    this._stencilLoadOp = 'clear';

    try {
      for (let depth = 0; depth < stack.length; depth++) {
        const entry = stack[depth]!;
        this._stencilRef = depth;
        const active = this.acquirePass();
        // A temporary descendant scissor must not shrink the restored outer
        // clip; each level keeps the scissor under which it was established.
        this._applyScissor(active.pass, entry.scissor);

        this._stencil.draw(
          active.pass,
          this._backend.renderTargetFormats,
          true,
          entry.shape,
          entry.transform,
          active.view,
          active.sampleCount,
        );
        this.markPassDraws();
        // The clipper reuses its matrix and vertex buffers. Submit before the
        // next queue.writeBuffer so each clip reads its own transform/shape.
        this.endPass();
      }
    } catch (error) {
      this.discardPass();
      this._stencilAttachments.delete(target);

      throw error;
    } finally {
      this._stencilWriteInProgress = writeInProgress;
      this._stencilRef = reference;
      this._stencilLoadOp = loadOp;
    }
  }

  private _createDepthStencilAttachment(
    target: RenderTarget,
    stencilEnabled: boolean,
    depthWrites: boolean,
  ): GPURenderPassDepthStencilAttachment {
    // Size the attachment to the colour attachment's physical pixels, not the
    // target's logical size. The root canvas backing store is logical ×
    // pixelRatio, so a logical-sized buffer would mismatch the
    // getCurrentTexture() colour attachment at pixelRatio > 1; RenderTexture
    // targets report the same size for both, so they are unaffected.
    const { width, height } = this._backend._getAttachmentPixelSize(target);
    // A target that owns a depth texture brings its own attachment, so the clip
    // and the depth data share one buffer - and what the clip pass leaves in the
    // depth aspect is what a later sample reads back.
    const view = target.hasDepth
      ? this._backend._getDepthAttachmentView(target)
      : this._connectedStencilAttachmentView(target, width, height);
    const attachment: GPURenderPassDepthStencilAttachment = { view };

    if (depthWrites) {
      // Clear once per colour clear, load afterwards, so the depth passes of one
      // frame accumulate instead of erasing each other while a new frame still
      // starts from the far plane.
      if (this._depthClearPending.delete(target)) {
        attachment.depthLoadOp = 'clear';
        attachment.depthClearValue = 1;
      } else {
        attachment.depthLoadOp = 'load';
      }

      attachment.depthStoreOp = 'store';
    } else {
      attachment.depthReadOnly = true;
    }

    if (stencilEnabled) {
      attachment.stencilLoadOp = this._stencilLoadOp;
      attachment.stencilStoreOp = 'store';
      attachment.stencilClearValue = 0;

      // Consumed once; subsequent passes within the clip scope load the buffer.
      this._stencilLoadOp = 'load';
    } else {
      // The format carries a stencil aspect whether a clip is active or not, and
      // a pass has to say what becomes of it. Load/store rather than
      // `stencilReadOnly`: a combined format whose two aspects disagree about
      // read-only is rejected by implementations predating that allowance, and
      // preserving the aspect costs nothing here.
      attachment.stencilLoadOp = 'load';
      attachment.stencilStoreOp = 'store';
    }

    return attachment;
  }

  private _connectedStencilAttachmentView(target: RenderTarget, width: number, height: number): GPUTextureView {
    this._connectStencil();

    return this._stencil.getAttachmentView(target, width, height, this._backend.renderTargetSampleCount ?? 1);
  }
}

export { stencilAttachmentFormat };
