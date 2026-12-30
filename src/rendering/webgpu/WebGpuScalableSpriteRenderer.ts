/// <reference types="@webgpu/types" />

import { Matrix } from '#math/Matrix';
import { affineMat4FloatCount, packAffineMat4, packedGroupChanged } from '#rendering/affinePacking';
import { tintSampleWgsl } from '#rendering/colorShaderSources';
import type { Drawable } from '#rendering/Drawable';
import { resolveShaderIncludes } from '#rendering/shader/shaderIncludes';
import type { NineSliceSprite } from '#rendering/sprite/NineSliceSprite';
import { computeShaderOffset, computeShaderTiling, type RepeatingSpriteQuad } from '#rendering/sprite/repeatingPlan';
import { RepeatingSprite } from '#rendering/sprite/RepeatingSprite';
import { isSampleableTexture } from '#rendering/texture/deferredTexture';
import type { RenderTexture } from '#rendering/texture/RenderTexture';
import type { RepeatMode } from '#rendering/texture/repeat';
import { Texture } from '#rendering/texture/Texture';
import { BlendModes, ScaleModes } from '#rendering/types';
import type { View } from '#rendering/View';

import { AbstractWebGpuRenderer } from './AbstractWebGpuRenderer';
import { getWebGpuBlendState } from './blendState';
import {
  retainedGroupUniformBytes,
  type WebGpuRetainedBatchPayload,
  type WebGpuRetainedBatchReplayer,
  type WebGpuRetainedNodeIndexRange,
} from './retainedGroupResources';
import commonWgslModule from './shaders/repeating-sprite-common.wgsl';
import geoPathEntriesModule from './shaders/repeating-sprite-geo-path.wgsl';
import shaderPathEntriesModule from './shaders/repeating-sprite-shader-path.wgsl';
import { packSnapViewport } from './snapViewport';
import { stencilContentDepthStencilState, WebGpuStencilMode } from './stencilState';
import type { WebGpuBackend } from './WebGpuBackend';
import { WebGpuPassArena } from './WebGpuPassArena';
import type { WebGpuActiveRenderPass, WebGpuPassCoordinator } from './WebGpuPassCoordinator';
import { pipelineVariantKey, WebGpuPipelineVariantCache } from './WebGpuPipelineVariantCache';

// ---------------------------------------------------------------------------
// Shared WGSL declarations - structs, bindings, and output struct used by
// both the shader path and the geometry path entry points.
// ---------------------------------------------------------------------------

/** Shared WGSL structs/bindings used by both repeating-sprite entry points. @internal */
export const commonWgsl: string = commonWgslModule;

// ---------------------------------------------------------------------------
// WebGl2Shader path WGSL - one quad per sprite, UVs computed in vertex shader.
// ---------------------------------------------------------------------------

/** WGSL entry points for the shader (one-quad-per-sprite) repeating-sprite path. @internal */
export const shaderPathEntries: string = shaderPathEntriesModule;

// ---------------------------------------------------------------------------
// Geometry path WGSL - N quads per sprite, UVs pre-computed in CPU.
// ---------------------------------------------------------------------------

/** WGSL entry points for the geometry (N-quads-per-sprite) repeating-sprite path. @internal */
export const geoPathEntries: string = geoPathEntriesModule;

/**
 * The whole WGSL module {@link WebGpuScalableSpriteRenderer} compiles: the
 * shared colour helpers ahead of {@link commonWgsl}, {@link shaderPathEntries}
 * and {@link geoPathEntries}, in that order.
 * @internal
 */
export const scalableSpriteShaderSource = resolveShaderIncludes(
  'wgsl',
  `${tintSampleWgsl}\n#include "exo/snapBoundary"\n${commonWgsl}${shaderPathEntries}${geoPathEntries}`,
);

// ---------------------------------------------------------------------------
// Layout constants
// ---------------------------------------------------------------------------

const shaderStrideBytes = 40; // float32x4 bounds + float32x4 uvParams + unorm8x4 + uint32
const geoStrideBytes = 32; // float32x4 bounds + unorm16x4 + unorm8x4 + uint32 (NineSlice layout)
// mat4x4 projection + mat4x4 group + vec4 snap viewport (aligned 16, total 144).
const projectionByteLength = 144;
const initialBatchCapacity = 32;
const indicesPerInstance = 6;
const quadIndices = new Uint16Array([0, 1, 2, 0, 2, 3]);

// ---------------------------------------------------------------------------
// Sampler address mode helper
// ---------------------------------------------------------------------------

const repeatModeIndex = (mode: RepeatMode): number => {
  switch (mode) {
    case 'stretch':
      return 0;
    case 'repeat':
      return 1;
    case 'mirror-repeat':
      return 2;
  }
};

const scalablePipelineVariant = (
  kind: 'shader' | 'geo',
  blend: BlendModes,
  stencil: WebGpuStencilMode,
  premultiply: boolean,
  sampleCount = 1,
): number => pipelineVariantKey(blend, stencil, sampleCount) * 4 + (kind === 'geo' ? 2 : 0) + (premultiply ? 1 : 0);

const repeatModeToAddressMode = (mode: RepeatMode): GPUAddressMode => {
  if (mode === 'repeat') {
    return 'repeat';
  }

  if (mode === 'mirror-repeat') {
    return 'mirror-repeat';
  }

  return 'clamp-to-edge';
};

/** Shared geometry batches for scalable sprites, with a separate whole-texture repeating path. @internal */
export class WebGpuScalableSpriteRenderer
  extends AbstractWebGpuRenderer<NineSliceSprite | RepeatingSprite>
  implements WebGpuRetainedBatchReplayer
{
  /**
   * NineSlice and atlas repeating geometry share the retained instance layout.
   * Whole-texture repeating uses a distinct stride and sampler state, so it
   * stays on entry replay. Pixel snapping is resolved in the shader.
   * @internal
   */
  public readonly supportsRetainedBatches = true;

  /**
   * Veto the SHADER path at collect time - `resolvedStrategy` is derived from
   * the source type alone, so it is decidable per drawable, and a shader-path
   * draw would otherwise poison the capture on every frame for a recording the
   * group can never use.
   *
   * The verdict is cached per capture, so it would go stale if this answer could
   * flip under a live capture. It cannot: `resolvedStrategy` reads a private,
   * readonly source assigned once in the constructor, so a sprite's strategy is
   * fixed for its lifetime. The poison in {@link render} is therefore
   * unreachable through the public API and kept only as a structural safety net.
   * @internal
   */
  public admitsRetainedRecording(drawable: Drawable): boolean {
    return !(drawable instanceof RepeatingSprite) || drawable.resolvedStrategy !== 'shader';
  }

  private readonly _projData = new Float32Array(projectionByteLength / Float32Array.BYTES_PER_ELEMENT);
  // Projection-uniform skip state: a matching (view identity, view.updateId,
  // group-matrix content) triple means the shared UBO already holds this
  // flush's projection, so the 128-byte write is skipped - static frames issue
  // zero projection uploads. Mirrors the sprite renderer's redundant-write skip.
  private _writtenView: View | null = null;
  private _writtenViewUpdateId = -1;
  private _hasWrittenProjection = false;
  private readonly _stagedGroupData = new Float32Array(affineMat4FloatCount);

  // Shared GPU objects
  private _device: GPUDevice | null = null;
  private _uniformBindGroupLayout: GPUBindGroupLayout | null = null;
  private _textureBindGroupLayout: GPUBindGroupLayout | null = null;
  private _pipelineLayout: GPUPipelineLayout | null = null;
  private _shaderModule: GPUShaderModule | null = null;
  private _uniformBuffer: GPUBuffer | null = null;
  private _indexBuffer: GPUBuffer | null = null;
  private _transformBindGroup: GPUBindGroup | null = null;
  private _transformStorageBuf: GPUBuffer | null = null;
  private readonly _pipelines = new WebGpuPipelineVariantCache<GPURenderPipeline>();
  private readonly _samplers = new Map<number, GPUSampler>();
  // Single-texture group(1) bind groups cached per texture (WeakMap so a
  // short-lived texture does not pin its GPU bind group). The entry stores the
  // resolved view AND sampler it was built from: the view detects a
  // backend-recreated GPU texture (resize / content rebuild), the sampler
  // detects a sampler-only refresh (setScaleMode / setWrapMode, or the two
  // paths' distinct samplers). Dropped wholesale on disconnect / device loss.
  private _textureBindGroups = new WeakMap<Texture | RenderTexture, { group: GPUBindGroup; view: GPUTextureView; sampler: GPUSampler }>();

  // Frame-scoped append arena shared by both paths: a single flush only ever
  // draws one path (render() flushes on a path change), so consecutive batch
  // flushes accumulate into one open pass at distinct byte offsets - the frame
  // submits once instead of once per flush. CPU staging stays per-path (the two
  // layouts differ in stride).
  private readonly _instanceArena = new WebGpuPassArena('repeating-sprite:instance-buffer', initialBatchCapacity * shaderStrideBytes);

  // WebGl2Shader-path CPU staging
  private _shaderInstCapacity = 0;
  private _shaderInstData: ArrayBuffer = new ArrayBuffer(0);
  private _shaderInstF32 = new Float32Array(this._shaderInstData);
  private _shaderInstU32 = new Uint32Array(this._shaderInstData);
  private _shaderQuadCount = 0;

  // Geometry-path CPU staging
  private _geoInstCapacity = 0;
  private _geoInstData: ArrayBuffer = new ArrayBuffer(0);
  private _geoInstF32 = new Float32Array(this._geoInstData);
  private _geoInstU32 = new Uint32Array(this._geoInstData);
  private _geoQuadCount = 0;
  // Render nodes booked against the PENDING geometry batch. One node expands into
  // a Cartesian product of tile quads, so the recorded batch's `submittedNodes`
  // contribution is this count and not `_geoQuadCount`. WebGl2Shader-path sprites are
  // never recorded (they poison the capture), so they are never booked either.
  private _geoBatchNodeCount = 0;

  // Shared batch state
  private _maxNodeIndex = 0;
  private _currentTexture: Texture | RenderTexture | null = null;
  private _currentBlendMode: BlendModes | null = null;
  private _currentModeX: RepeatMode | null = null;
  private _currentModeY: RepeatMode | null = null;
  private _currentPath: 'shader' | 'geometry' | null = null;

  // Retained-batch record/replay scratch. One-texture list
  // reused for every geometry-path record call; the group matrix scratch and
  // the open pass a replay last drew into mirror WebGpuSpriteRenderer's own
  // (separate from the live-flush projection tracking above, so a replay
  // never marks the live projection "already staged").
  private readonly _recordTextureScratch: Array<Texture | RenderTexture | null> = [null];
  private readonly _stagedReplayGroupData = new Float32Array(16);

  protected onConnect(backend: WebGpuBackend): void {
    if (this._device) {
      return;
    }

    const device = backend.device;
    this._device = device;

    this._shaderModule = device.createShaderModule({
      label: 'repeating-sprite:shader',
      code: scalableSpriteShaderSource,
    });

    this._uniformBindGroupLayout = device.createBindGroupLayout({
      label: 'repeating-sprite:bind-group-layout:uniform',
      entries: [
        { binding: 0, visibility: GPUShaderStage.VERTEX, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
      ],
    });

    this._textureBindGroupLayout = device.createBindGroupLayout({
      label: 'repeating-sprite:bind-group-layout:texture',
      entries: [
        { binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
      ],
    });

    // Both entry points (shader / geometry) share the same group layout, so a
    // single pipeline layout is built once at connect and reused for every
    // pipeline variant (and by prewarm) instead of per pipeline compile.
    this._pipelineLayout = device.createPipelineLayout({
      label: 'repeating-sprite:pipeline-layout',
      bindGroupLayouts: [this._uniformBindGroupLayout, this._textureBindGroupLayout],
    });

    this._uniformBuffer = device.createBuffer({
      label: 'repeating-sprite:uniform-buffer',
      size: projectionByteLength,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });

    this._indexBuffer = device.createBuffer({
      label: 'repeating-sprite:index-buffer',
      size: quadIndices.byteLength,
      usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST,
    });
    device.queue.writeBuffer(this._indexBuffer, 0, quadIndices.buffer, quadIndices.byteOffset, quadIndices.byteLength);
    this._backend!.accountant.recordBufferUpload(quadIndices.byteLength);
  }

  protected onDisconnect(): void {
    this._instanceArena.destroy();
    this._indexBuffer?.destroy();
    this._uniformBuffer?.destroy();
    this._pipelines.clear();
    this._samplers.clear();
    // Bind groups and the projection UBO belong to the (possibly lost) device;
    // drop the caches so reconnect rebuilds them against the fresh device.
    this._textureBindGroups = new WeakMap<Texture | RenderTexture, { group: GPUBindGroup; view: GPUTextureView; sampler: GPUSampler }>();
    this._writtenView = null;
    this._writtenViewUpdateId = -1;
    this._hasWrittenProjection = false;

    this._indexBuffer = null;
    this._uniformBuffer = null;
    this._transformBindGroup = null;
    this._transformStorageBuf = null;
    this._pipelineLayout = null;
    this._textureBindGroupLayout = null;
    this._uniformBindGroupLayout = null;
    this._shaderModule = null;
    this._device = null;
    this._backend = null;

    this._shaderInstCapacity = 0;
    this._shaderInstData = new ArrayBuffer(0);
    this._shaderInstF32 = new Float32Array(this._shaderInstData);
    this._shaderInstU32 = new Uint32Array(this._shaderInstData);
    this._geoInstCapacity = 0;
    this._geoInstData = new ArrayBuffer(0);
    this._geoInstF32 = new Float32Array(this._geoInstData);
    this._geoInstU32 = new Uint32Array(this._geoInstData);

    this._shaderQuadCount = 0;
    this._geoQuadCount = 0;
    this._geoBatchNodeCount = 0;
    this._maxNodeIndex = 0;
    this._currentTexture = null;
    this._currentBlendMode = null;
    this._currentModeX = null;
    this._currentModeY = null;
    this._currentPath = null;
    this._recordTextureScratch[0] = null;
  }

  public render(sprite: NineSliceSprite | RepeatingSprite): void {
    const backend = this._backend;

    if (!backend) {
      return;
    }

    const texture = sprite.texture;

    if (!isSampleableTexture(texture)) {
      return;
    }

    const repeating = sprite instanceof RepeatingSprite ? sprite : null;
    const strategy = repeating?.resolvedStrategy ?? 'geometry';

    if (strategy === 'geometry' && sprite.quads.length === 0) {
      return;
    }

    const blendMode = sprite.blendMode;
    const modeX = repeating?.modeX ?? null;
    const modeY = repeating?.modeY ?? null;

    // Retained recording: only the geometry path is replayable (see
    // supportsRetainedBatches), and admitsRetainedRecording keeps a
    // shader-path sprite from opening a capture at all. A sprite's strategy
    // cannot change after that verdict was cached (readonly source), so this is
    // unreachable through the public API and stays only as a structural safety
    // net: were it to fire, a shader-path draw inside an active capture window
    // cannot be replayed from group-owned resources, so poison the window - the
    // group falls back to entry replay (correct, never stale) instead of a
    // replay missing the wrap-mode sampler. Both pixel-snap modes are resolved
    // in-shader and stay recordable.
    if (strategy === 'shader' && backend._retainedCaptureActive) {
      backend._poisonActiveRetainedCaptures();
    }

    const hasData = this._shaderQuadCount > 0 || this._geoQuadCount > 0;

    if (hasData) {
      const pathChanged = this._currentPath !== strategy;
      const texChanged = this._currentTexture !== texture;
      const blendChanged = this._currentBlendMode !== blendMode;
      const modeChanged = strategy === 'shader' && (this._currentModeX !== modeX || this._currentModeY !== modeY);

      if (pathChanged || texChanged || blendChanged || modeChanged) {
        this.flush();
      }
    }

    this._currentTexture = texture;
    this._currentBlendMode = blendMode;
    this._currentPath = strategy;
    backend.setBlendMode(blendMode);

    const command = backend.activeDrawCommand;
    const nodeIndex = command !== null ? command.nodeIndex : backend.pushTransform(sprite);

    if (nodeIndex > this._maxNodeIndex) {
      this._maxNodeIndex = nodeIndex;
    }

    if (repeating !== null && strategy === 'shader') {
      this._currentModeX = modeX;
      this._currentModeY = modeY;
      this._writeShaderInstance(repeating, nodeIndex);
    } else {
      this._writeGeoQuads(sprite, nodeIndex);
    }
  }

  private _writeShaderInstance(sprite: RepeatingSprite, nodeIndex: number): void {
    const texture = sprite.texture;
    const srcW = sprite.region.width;
    const srcH = sprite.region.height;
    // The destination rectangle is uploaded RAW; PixelSnapMode.Geometry rounds
    // its edges to the device grid in the vertex shader (which also re-derives
    // destW/destH from the snapped corners so the tiling UVs stay aligned).
    const destW = sprite.width;
    const destH = sprite.height;
    const flipY = texture instanceof Texture && texture.flipY;

    const tilingX = computeShaderTiling(srcW, destW, sprite.modeX, sprite.fitX);
    const tilingY = computeShaderTiling(srcH, destH, sprite.modeY, sprite.fitY);
    const offsetU = computeShaderOffset(srcW, sprite.offsetX, sprite.modeX);
    const offsetV = computeShaderOffset(srcH, sprite.offsetY, sprite.modeY);
    const uvParamY = flipY ? -tilingY : tilingY;
    const uvParamW = flipY ? tilingY + offsetV : offsetV;

    this._ensureShaderCapacity(this._shaderQuadCount + 1);

    const words = shaderStrideBytes / 4;
    const offset = this._shaderQuadCount * words;
    const f32 = this._shaderInstF32;
    const u32 = this._shaderInstU32;

    f32[offset + 0] = 0;
    f32[offset + 1] = 0;
    f32[offset + 2] = destW;
    f32[offset + 3] = destH;
    f32[offset + 4] = tilingX;
    f32[offset + 5] = uvParamY;
    f32[offset + 6] = offsetU;
    f32[offset + 7] = uvParamW;
    u32[offset + 8] = sprite.getRenderTint().toRgba8();
    u32[offset + 9] = nodeIndex >>> 0;

    this._shaderQuadCount++;
  }

  private _writeGeoQuads(sprite: NineSliceSprite | RepeatingSprite, nodeIndex: number): void {
    // Quads are uploaded RAW; PixelSnapMode.Geometry snaps each shared segment
    // boundary to the device grid in the vertex shader (gap-free, like NineSlice).
    const quads: readonly RepeatingSpriteQuad[] = sprite.quads;

    if (quads.length === 0) {
      return;
    }

    const flipY = sprite.texture instanceof Texture && sprite.texture.flipY;
    const tint = sprite.getRenderTint().toRgba8();
    const words = geoStrideBytes / 4;

    this._ensureGeoCapacity(this._geoQuadCount + quads.length);

    // render() already flushed if this node cannot join the pending batch, and
    // all of its quads then go into that one batch - the staging array grows
    // instead of chunking - so one increment here is exact.
    this._geoBatchNodeCount++;

    const f32 = this._geoInstF32;
    const u32 = this._geoInstU32;

    for (let i = 0; i < quads.length; i++) {
      // i is bounded by quads.length via the for-loop guard.
      const q = quads[i]!;
      const offset = (this._geoQuadCount + i) * words;

      f32[offset + 0] = q.x0;
      f32[offset + 1] = q.y0;
      f32[offset + 2] = q.x1;
      f32[offset + 3] = q.y1;

      const uMin = (q.u0 * 0xffff) & 0xffff;
      const uMax = (q.u1 * 0xffff) & 0xffff;
      const v0Raw = (q.v0 * 0xffff) & 0xffff;
      const v1Raw = (q.v1 * 0xffff) & 0xffff;
      const vMin = flipY ? v1Raw : v0Raw;
      const vMax = flipY ? v0Raw : v1Raw;

      u32[offset + 4] = uMin | (vMin << 16);
      u32[offset + 5] = uMax | (vMax << 16);
      u32[offset + 6] = tint;
      u32[offset + 7] = nodeIndex >>> 0;
    }

    this._geoQuadCount += quads.length;
  }

  public flush(): void {
    const backend = this._backend;
    const device = this._device;
    const uniform = this._uniformBuffer;

    if (!backend || !device || !uniform) {
      return;
    }

    if (this._shaderQuadCount === 0 && this._geoQuadCount === 0 && !backend.clearRequested) {
      return;
    }

    // Rewriting the shared projection uniform for a still-open pass whose batches
    // were projected with a now-changed view transform (same View object mutated
    // between merged flushes) would retroactively re-project them; end that pass
    // first. Guarded on the arena tracking the current active pass.
    const activePass = backend.passCoordinator.activePass;
    const groupChanged = this._groupContentChanged(backend);

    if (
      activePass !== null &&
      this._instanceArena.cursor > 0 &&
      this._instanceArena.tracksPass(activePass) &&
      (activePass.viewUpdateId !== backend.view.updateId || groupChanged)
    ) {
      backend.passCoordinator.endPass();
      this._instanceArena.resetPass();
    }

    // ProjectionUniforms layout: mat4x4 projection + mat4x4 group + vec4 snap
    // viewport, packed via the shared canonical (non-transposed) column order.
    // The write is skipped when the UBO already holds this exact (view,
    // updateId, group bytes, snap-rect) state - static frames then issue zero
    // projection uploads.
    const view = backend.view;
    const viewportChanged = packSnapViewport(backend, this._projData, 32);

    if (
      !this._hasWrittenProjection ||
      this._writtenView !== view ||
      this._writtenViewUpdateId !== view.updateId ||
      groupChanged ||
      viewportChanged
    ) {
      packAffineMat4(view.getTransform(), this._projData, 0);
      packAffineMat4(backend.renderGroupTransform ?? Matrix.identity, this._projData, 16);

      this._writtenView = view;
      this._writtenViewUpdateId = view.updateId;
      this._hasWrittenProjection = true;

      device.queue.writeBuffer(uniform, 0, this._projData.buffer, this._projData.byteOffset, this._projData.byteLength);
      this._backend!.accountant.recordBufferUpload(this._projData.byteLength);
    }

    const scissor = backend.getScissorRect();
    const maskClipsAll = scissor !== null && (scissor.width <= 0 || scissor.height <= 0);

    // A single flush only ever draws one path (render() flushes on a path
    // change), so exactly one of the two counts is non-zero here.
    const drawShader = this._shaderQuadCount > 0 && !maskClipsAll;
    const drawGeo = this._geoQuadCount > 0 && !maskClipsAll;

    if (drawShader || drawGeo) {
      const batchBytes = drawShader ? this._shaderQuadCount * shaderStrideBytes : this._geoQuadCount * geoStrideBytes;
      const needCount = this._maxNodeIndex + 1;

      const coordinator = backend.passCoordinator;
      let active = coordinator.acquirePass();

      this._instanceArena.syncPass(active);

      // A texture re-upload / resize lands on the queue timeline before the
      // deferred submit, retroactively changing draws already recorded into this
      // open pass. End (submit) the pass first so they capture the pre-mutation
      // content, then reopen and re-upload into the fresh slice. The texture
      // cache is shared and the pass survives a renderer switch, so the guard
      // asks the coordinator whether ANY draw is recorded, not just our arena.
      if (coordinator.passHasDraws && this._currentTexture !== null && backend.textureUploadWouldMutate(this._currentTexture)) {
        active = this._reopenPass(coordinator);
      }

      // Resolving the transform storage may reallocate (and free) its GPU buffer;
      // end the pass first when earlier batches in it still reference the old
      // one - again from any renderer sharing this pass, not only ours.
      if (coordinator.passHasDraws && backend.transformStorageWouldGrow(needCount)) {
        active = this._reopenPass(coordinator);
      }

      // The arena buffer is ours alone, so only our own batches in the pass
      // reference the allocation `grow` is about to free.
      if (!this._instanceArena.fits(batchBytes)) {
        if (this._instanceArena.cursor > 0) {
          active = this._reopenPass(coordinator);
        }

        this._instanceArena.grow(device, batchBytes);
      }

      const offset = this._instanceArena.take(batchBytes);
      const instanceBuffer = this._instanceArena.buffer!;
      const stencil = backend.passCoordinator.stencilMode;

      if (drawShader) {
        this._drawShaderBatch(device, backend, active.pass, stencil, instanceBuffer, offset);
      } else {
        this._drawGeoBatch(device, backend, active.pass, stencil, instanceBuffer, offset);
      }
    } else if (backend.clearRequested) {
      backend.passCoordinator.acquirePass();
    }

    // Retained recording: while a capture window is open,
    // hand the exact packed geometry-path bytes of this flush to the backend -
    // independent of the capture frame's visibility. A single base texture binds to group(1),
    // so the recorded slot list is one entry. Shader-path batches poison the capture.
    if (this._geoQuadCount > 0 && backend._retainedCaptureActive && this._currentTexture !== null && this._currentBlendMode !== null) {
      this._recordTextureScratch[0] = this._currentTexture;
      backend.recordRetainedBatch(
        this,
        this._geoInstData,
        this._geoQuadCount * geoStrideBytes,
        this._geoQuadCount,
        this._currentBlendMode,
        this._recordTextureScratch,
        1,
        null,
        null,
        this._geoBatchNodeCount,
      );
    }

    // Batch flushes no longer submit; the backend ends the pass at boundaries.
    this._shaderQuadCount = 0;
    this._geoQuadCount = 0;
    this._geoBatchNodeCount = 0;
    this._maxNodeIndex = 0;
    this._currentTexture = null;
    this._currentBlendMode = null;
    this._currentModeX = null;
    this._currentModeY = null;
    this._currentPath = null;
  }

  private _drawShaderBatch(
    device: GPUDevice,
    backend: WebGpuBackend,
    pass: GPURenderPassEncoder,
    stencil: WebGpuStencilMode,
    instanceBuffer: GPUBuffer,
    instanceByteOffset: number,
  ): void {
    if (!this._indexBuffer || this._currentBlendMode === null || this._currentTexture === null) {
      return;
    }

    device.queue.writeBuffer(instanceBuffer, instanceByteOffset, this._shaderInstData, 0, this._shaderQuadCount * shaderStrideBytes);
    this._backend!.accountant.recordBufferUpload(this._shaderQuadCount * shaderStrideBytes);

    const storage = backend.getTransformStorageBuffer(this._maxNodeIndex + 1);
    const uniformBindGroup = this._getOrCreateTransformBindGroup(device, this._uniformBuffer!, storage.buffer);

    const modeX = this._currentModeX ?? 'repeat';
    const modeY = this._currentModeY ?? 'repeat';
    const sampler = this._getOrCreateSampler(device, modeX, modeY, this._currentTexture.scaleMode);
    // The shader path pairs the resolved texture view with a wrap-mode sampler
    // (not the backend's default), so the cache is keyed on both identities.
    const texView = backend.getTextureBinding(this._currentTexture).view;
    const textureBindGroup = this._getOrCreateTextureBindGroup(
      device,
      this._currentTexture,
      texView,
      sampler,
      'repeating-sprite:texture-bind-group:shader',
    );

    const pipeline = this._getPipeline(
      'shader',
      this._currentBlendMode,
      backend.renderTargetFormat,
      stencil,
      backend.shouldPremultiplyTextureSample(this._currentTexture),
    );

    pass.setPipeline(pipeline);
    pass.setBindGroup(0, uniformBindGroup);
    pass.setBindGroup(1, textureBindGroup);
    pass.setVertexBuffer(0, instanceBuffer, instanceByteOffset);
    pass.setIndexBuffer(this._indexBuffer, 'uint16');
    pass.drawIndexed(indicesPerInstance, this._shaderQuadCount, 0, 0, 0);

    backend.passCoordinator.markPassDraws();
    backend.stats.batches++;
    backend.stats.drawCalls++;
  }

  private _drawGeoBatch(
    device: GPUDevice,
    backend: WebGpuBackend,
    pass: GPURenderPassEncoder,
    stencil: WebGpuStencilMode,
    instanceBuffer: GPUBuffer,
    instanceByteOffset: number,
  ): void {
    if (!this._indexBuffer || this._currentBlendMode === null || this._currentTexture === null) {
      return;
    }

    device.queue.writeBuffer(instanceBuffer, instanceByteOffset, this._geoInstData, 0, this._geoQuadCount * geoStrideBytes);
    this._backend!.accountant.recordBufferUpload(this._geoQuadCount * geoStrideBytes);

    const storage = backend.getTransformStorageBuffer(this._maxNodeIndex + 1);
    const uniformBindGroup = this._getOrCreateTransformBindGroup(device, this._uniformBuffer!, storage.buffer);

    // Geometry path: use backend's default (clamp) sampler.
    const binding = backend.getTextureBinding(this._currentTexture);
    const textureBindGroup = this._getOrCreateTextureBindGroup(
      device,
      this._currentTexture,
      binding.view,
      binding.sampler,
      'repeating-sprite:texture-bind-group:geo',
    );

    const pipeline = this._getPipeline(
      'geo',
      this._currentBlendMode,
      backend.renderTargetFormat,
      stencil,
      backend.shouldPremultiplyTextureSample(this._currentTexture),
    );

    pass.setPipeline(pipeline);
    pass.setBindGroup(0, uniformBindGroup);
    pass.setBindGroup(1, textureBindGroup);
    pass.setVertexBuffer(0, instanceBuffer, instanceByteOffset);
    pass.setIndexBuffer(this._indexBuffer, 'uint16');
    pass.drawIndexed(indicesPerInstance, this._geoQuadCount, 0, 0, 0);

    backend.passCoordinator.markPassDraws();
    backend.stats.batches++;
    backend.stats.drawCalls++;
  }

  // ── Retained-batch record/replay ──────────────────────────────────────────
  // Only geometry-path batches ever reach here (see supportsRetainedBatches).
  // Their 32-byte (8-word) layout puts the node index at word 7 - the same
  // position WebGpuSpriteRenderer uses - so scan/rebase mirror it exactly.

  /** @internal See {@link WebGpuRetainedBatchReplayer.scanRetainedNodeIndexRange}. */
  public scanRetainedNodeIndexRange(bytes: Uint8Array, range: WebGpuRetainedNodeIndexRange): void {
    const words = new Uint32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / Uint32Array.BYTES_PER_ELEMENT);

    for (let i = 7; i < words.length; i += 8) {
      // In-bounds: i < words.length via the loop guard.
      const nodeIndex = words[i]!;

      if (nodeIndex < range.min) {
        range.min = nodeIndex;
      }

      if (nodeIndex > range.max) {
        range.max = nodeIndex;
      }
    }
  }

  /** @internal See {@link WebGpuRetainedBatchReplayer.rebaseRetainedNodeIndices} (rebases to group-local indices). */
  public rebaseRetainedNodeIndices(bytes: Uint8Array, base: number): void {
    const words = new Uint32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / Uint32Array.BYTES_PER_ELEMENT);

    for (let i = 7; i < words.length; i += 8) {
      // In-bounds: i < words.length via the loop guard.
      words[i] = words[i]! - base;
    }
  }

  /**
   * Replay one recorded geometry-path batch from its group-owned bundle into
   * the OPEN pass. All STATE is resolved live (pipeline via the existing
   * `_getPipeline('geo', ...)` cache, texture bind group(1) via the existing
   * texture-bind-group cache - resolving re-syncs dirty texture content, the
   * group's 144-byte UBO written only when its content changed) and only DATA
   * is cached (instance bytes, group transform storage). Mirrors
   * {@link WebGpuSpriteRenderer._replayRecordedSpriteBatch}.
   * @internal
   */
  public replayRetainedBatch(payload: WebGpuRetainedBatchPayload): void {
    const backend = this._backend;
    const device = this._device;
    const bundle = payload.bundle;

    if (!backend || !device || this._indexBuffer === null || !bundle.isReady) {
      return;
    }

    // Drain any pending live batch into the open pass first (defensive - the
    // group boundary already flushed; flush() never ends the pass on the geo
    // default path and guards its own shared-UBO hazards).
    this.flush();

    // Match the live path's visibility handling: a fully-clipped scissor
    // draws nothing (the batch stays recorded; visibility is live per frame).
    const scissor = backend.getScissorRect();

    if (scissor !== null && (scissor.width <= 0 || scissor.height <= 0)) {
      return;
    }

    const coordinator = backend.passCoordinator;

    // Same-frame texture mutation guard: resolving the bindings below re-
    // uploads mutated content on the queue timeline BEFORE the deferred
    // submit, which would retroactively change draws already recorded into
    // the open pass. End (submit) the pass first so they keep the
    // pre-mutation content. The texture cache is shared and the pass survives
    // a renderer switch, so any recorded draw is at risk, not just one of ours.
    if (coordinator.passHasDraws) {
      for (const texture of payload.textures) {
        if (backend.textureUploadWouldMutate(texture)) {
          coordinator.endPass();
          this._instanceArena.resetPass();
          break;
        }
      }
    }

    // In-bounds: the geometry path records exactly one base texture (slot 0).
    // Geometry path uses the backend's default (clamp) sampler - same as the
    // live flush - so resolving through getTextureBinding reuses the live cache.
    const texture = payload.textures[0]!;
    const binding = backend.getTextureBinding(texture);
    const textureBindGroup = this._getOrCreateTextureBindGroup(
      device,
      texture,
      binding.view,
      binding.sampler,
      'repeating-sprite:texture-bind-group:geo',
    );

    // Group UBO: skip the write while (view, updateId, group bytes) match what
    // the buffer holds; guard the double-replay aliasing case first.
    const view = backend.view;
    const scratch = this._stagedReplayGroupData;

    packAffineMat4(backend.renderGroupTransform ?? Matrix.identity, scratch, 0);

    // Staged unconditionally: an unchanged rect makes this an identity write,
    // while a changed one forces the rewrite the skip state cannot see.
    const viewportChanged = packSnapViewport(backend, bundle.uboData, 32);

    let uboDirty = !bundle.uboWritten || bundle.uboView !== view || bundle.uboViewUpdateId !== view.updateId || viewportChanged;

    if (!uboDirty) {
      for (let i = 0; i < 16; i++) {
        if (scratch[i] !== bundle.uboData[16 + i]) {
          uboDirty = true;
          break;
        }
      }
    }

    if (uboDirty) {
      const activePass = coordinator.activePass;

      if (activePass !== null && bundle.drawsInPass === activePass) {
        // Rewriting the UBO would retroactively re-project this bundle's
        // draws already recorded into the open pass: end it first.
        coordinator.endPass();
        this._instanceArena.resetPass();
      }

      packAffineMat4(view.getTransform(), bundle.uboData, 0);
      bundle.uboData.set(scratch, 16);
      bundle.uboView = view;
      bundle.uboViewUpdateId = view.updateId;
      bundle.uboWritten = true;
      device.queue.writeBuffer(bundle.uniformBuffer!, 0, bundle.uboData.buffer, bundle.uboData.byteOffset, retainedGroupUniformBytes);
      this._backend!.accountant.recordBufferUpload(retainedGroupUniformBytes);
    }

    const active = coordinator.acquirePass();
    const pass = active.pass;

    const nativePipeline = this._getPipeline(
      'geo',
      payload.blendMode,
      backend.renderTargetFormat,
      coordinator.stencilMode,
      backend.shouldPremultiplyTextureSample(texture),
    );
    const nativeFrameBindGroup = bundle.getBindGroup(device, this._uniformBindGroupLayout!, false);

    const nativeCompatible = backend.colorAttachmentCount === 1;

    if (!nativeCompatible) {
      bundle.nativeReplay.skipPass();
    }

    if (
      !nativeCompatible ||
      !bundle.nativeReplay.draw(
        device,
        active,
        payload,
        backend.renderTargetFormat,
        nativePipeline,
        nativeFrameBindGroup,
        textureBindGroup,
        this._indexBuffer,
        'uint16',
        indicesPerInstance,
        payload.instanceCount,
      )
    ) {
      pass.setPipeline(nativePipeline);
      pass.setBindGroup(0, nativeFrameBindGroup);
      pass.setBindGroup(1, textureBindGroup);
      pass.setVertexBuffer(0, bundle.instanceBuffer, payload.byteOffset);
      pass.setIndexBuffer(this._indexBuffer, 'uint16');
      pass.drawIndexed(indicesPerInstance, payload.instanceCount, 0, 0, 0);
    }

    bundle.drawsInPass = active;
    coordinator.markPassDraws();
    backend.stats.batches++;
    backend.stats.drawCalls++;
  }

  private _groupContentChanged(backend: WebGpuBackend): boolean {
    packAffineMat4(backend.renderGroupTransform ?? Matrix.identity, this._stagedGroupData, 0);

    if (!this._hasWrittenProjection) {
      return true;
    }

    return packedGroupChanged(this._stagedGroupData, this._projData, affineMat4FloatCount);
  }

  public destroy(): void {
    this.disconnect();
  }

  /** End (submit) the open pass and reopen a fresh one with an empty arena slice. */
  private _reopenPass(coordinator: WebGpuPassCoordinator): WebGpuActiveRenderPass {
    coordinator.endPass();

    const active = coordinator.acquirePass();

    this._instanceArena.resetPass();
    this._instanceArena.syncPass(active);

    return active;
  }

  // -----------------------------------------------------------------------
  // Private helpers
  // -----------------------------------------------------------------------

  private _getOrCreateSampler(device: GPUDevice, modeX: RepeatMode, modeY: RepeatMode, scaleMode: ScaleModes): GPUSampler {
    const filter =
      scaleMode === ScaleModes.Nearest || scaleMode === ScaleModes.NearestMipmapNearest || scaleMode === ScaleModes.NearestMipmapLinear
        ? 'nearest'
        : 'linear';
    const mipmapFilter = scaleMode === ScaleModes.NearestMipmapLinear || scaleMode === ScaleModes.LinearMipmapLinear ? 'linear' : 'nearest';
    const key = (repeatModeIndex(modeX) * 3 + repeatModeIndex(modeY)) * 0x1000 + (scaleMode - ScaleModes.Nearest);
    const existing = this._samplers.get(key);

    if (existing) {
      return existing;
    }

    const sampler = device.createSampler({
      label: 'repeating-sprite:sampler',
      addressModeU: repeatModeToAddressMode(modeX),
      addressModeV: repeatModeToAddressMode(modeY),
      magFilter: filter,
      minFilter: filter,
      mipmapFilter,
    });
    this._samplers.set(key, sampler);

    return sampler;
  }

  private _getOrCreateTransformBindGroup(device: GPUDevice, uniformBuf: GPUBuffer, storageBuf: GPUBuffer): GPUBindGroup {
    if (this._transformBindGroup !== null && this._transformStorageBuf === storageBuf) {
      return this._transformBindGroup;
    }

    this._transformStorageBuf = storageBuf;
    this._transformBindGroup = device.createBindGroup({
      label: 'repeating-sprite:transform-bind-group',
      layout: this._uniformBindGroupLayout!,
      entries: [
        { binding: 0, resource: { buffer: uniformBuf } },
        { binding: 1, resource: { buffer: storageBuf } },
      ],
    });

    return this._transformBindGroup;
  }

  /**
   * Build (or reuse) the group(1) texture bind group pairing `view` with
   * `sampler`. Cached per texture; the caller resolves the binding (syncing
   * dirty content) before this runs. The entry is reused while both the view
   * AND sampler identities match, and rebuilt in place otherwise (resize → new
   * view; setScaleMode/setWrapMode or a path switch → new sampler).
   */
  private _getOrCreateTextureBindGroup(
    device: GPUDevice,
    texture: Texture | RenderTexture,
    view: GPUTextureView,
    sampler: GPUSampler,
    label: string,
  ): GPUBindGroup {
    const cached = this._textureBindGroups.get(texture);

    if (cached?.view === view && cached.sampler === sampler) {
      return cached.group;
    }

    const group = device.createBindGroup({
      label,
      layout: this._textureBindGroupLayout!,
      entries: [
        { binding: 0, resource: view },
        { binding: 1, resource: sampler },
      ],
    });

    this._textureBindGroups.set(texture, { group, view, sampler });

    return group;
  }

  private _getPipeline(
    kind: 'shader' | 'geo',
    blend: BlendModes,
    format: GPUTextureFormat,
    stencil: WebGpuStencilMode,
    premultiply = false,
  ): GPURenderPipeline {
    const sampleCount = this._backend?.renderTargetSampleCount ?? 1;
    const variant = scalablePipelineVariant(kind, blend, stencil, premultiply, sampleCount);
    const existing = this._pipelines.get(format, variant);

    if (existing) {
      return existing;
    }

    if (!this._device || !this._shaderModule || !this._pipelineLayout) {
      throw new Error('WebGpuScalableSpriteRenderer: not connected.');
    }

    const pipeline = this._device.createRenderPipeline(
      this._buildPipelineDescriptor(kind, blend, format, stencil, premultiply, sampleCount),
    );
    this._pipelines.set(format, variant, pipeline);

    return pipeline;
  }

  private _buildPipelineDescriptor(
    kind: 'shader' | 'geo',
    blend: BlendModes,
    format: GPUTextureFormat,
    stencil = WebGpuStencilMode.None,
    premultiply = false,
    sampleCount = 1,
  ): GPURenderPipelineDescriptor {
    if (!this._shaderModule || !this._pipelineLayout) {
      throw new Error('WebGpuScalableSpriteRenderer: not connected.');
    }

    const isShader = kind === 'shader';
    const strideBytes = isShader ? shaderStrideBytes : geoStrideBytes;

    const buffers: GPUVertexBufferLayout[] = isShader
      ? [
          {
            arrayStride: strideBytes,
            stepMode: 'instance',
            attributes: [
              { shaderLocation: 0, offset: 0, format: 'float32x4' },
              { shaderLocation: 1, offset: 16, format: 'float32x4' },
              { shaderLocation: 2, offset: 32, format: 'unorm8x4' },
              { shaderLocation: 3, offset: 36, format: 'uint32' },
            ],
          },
        ]
      : [
          {
            arrayStride: strideBytes,
            stepMode: 'instance',
            attributes: [
              { shaderLocation: 0, offset: 0, format: 'float32x4' },
              { shaderLocation: 1, offset: 16, format: 'unorm16x4' },
              { shaderLocation: 2, offset: 24, format: 'unorm8x4' },
              { shaderLocation: 3, offset: 28, format: 'uint32' },
            ],
          },
        ];

    const desc: GPURenderPipelineDescriptor = {
      label: 'repeating-sprite:render-pipeline',
      multisample: { count: sampleCount },
      layout: this._pipelineLayout,
      vertex: {
        module: this._shaderModule,
        entryPoint: isShader ? 'shaderVert' : 'geoVert',
        buffers,
      },
      fragment: {
        module: this._shaderModule,
        entryPoint: isShader ? 'shaderFrag' : 'geoFrag',
        constants: { premultiplySample: premultiply ? 1 : 0 },
        targets: [{ format, blend: getWebGpuBlendState(blend), writeMask: GPUColorWrite.ALL }],
      },
      primitive: { topology: 'triangle-list' },
    };

    if (stencil !== WebGpuStencilMode.None) {
      desc.depthStencil = stencilContentDepthStencilState(stencil === WebGpuStencilMode.Clip);
    }

    return desc;
  }

  /**
   * Pre-create render pipelines for every entry point (shader / geometry) ×
   * blend-mode × target-format combination this renderer can produce,
   * asynchronously and in parallel. Called from the backend init path so
   * first-frame draws do not block on synchronous WGSL compilation. Only the
   * no-attachment variants are prewarmed; stencil pipelines compile lazily on
   * the first clipped draw (mirrors the sprite, mesh and text renderers).
   */
  public async prewarmPipelines(formats: readonly GPUTextureFormat[]): Promise<void> {
    const device = this._device;
    const pipelineLayout = this._pipelineLayout;

    if (!device || !this._shaderModule || !pipelineLayout) {
      return;
    }

    if (typeof device.createRenderPipelineAsync !== 'function') {
      return;
    }

    const kinds: ReadonlyArray<'shader' | 'geo'> = ['shader', 'geo'];
    const blendModes: readonly BlendModes[] = [
      BlendModes.Normal,
      BlendModes.Additive,
      BlendModes.Subtract,
      BlendModes.Multiply,
      BlendModes.Screen,
      BlendModes.Darken,
      BlendModes.Lighten,
    ];

    const promises: Array<Promise<void>> = [];

    for (const kind of kinds) {
      for (const blendMode of blendModes) {
        for (const format of formats) {
          const variant = scalablePipelineVariant(kind, blendMode, WebGpuStencilMode.None, false);

          if (this._pipelines.has(format, variant)) {
            continue;
          }

          promises.push(
            device.createRenderPipelineAsync(this._buildPipelineDescriptor(kind, blendMode, format)).then(pipeline => {
              if (this._device === device && this._pipelineLayout === pipelineLayout) {
                this._pipelines.set(format, variant, pipeline);
              }
            }),
          );
        }
      }
    }

    await Promise.all(promises);
  }

  // Grow the CPU staging arrays for the batch being packed. The GPU instance
  // buffer is a separate frame-scoped arena managed in flush().
  private _ensureShaderCapacity(needed: number): void {
    if (needed <= this._shaderInstCapacity) {
      return;
    }

    this._shaderInstCapacity = this._growCapacity(this._shaderInstCapacity, needed);
    const oldData = this._shaderInstData;
    const carry = this._shaderQuadCount * shaderStrideBytes;
    this._shaderInstData = new ArrayBuffer(this._shaderInstCapacity * shaderStrideBytes);

    if (carry > 0) {
      new Uint8Array(this._shaderInstData).set(new Uint8Array(oldData, 0, carry));
    }

    this._shaderInstF32 = new Float32Array(this._shaderInstData);
    this._shaderInstU32 = new Uint32Array(this._shaderInstData);
  }

  private _ensureGeoCapacity(needed: number): void {
    if (needed <= this._geoInstCapacity) {
      return;
    }

    this._geoInstCapacity = this._growCapacity(this._geoInstCapacity, needed);
    const oldData = this._geoInstData;
    const carry = this._geoQuadCount * geoStrideBytes;
    this._geoInstData = new ArrayBuffer(this._geoInstCapacity * geoStrideBytes);

    if (carry > 0) {
      new Uint8Array(this._geoInstData).set(new Uint8Array(oldData, 0, carry));
    }

    this._geoInstF32 = new Float32Array(this._geoInstData);
    this._geoInstU32 = new Uint32Array(this._geoInstData);
  }

  private _growCapacity(current: number, needed: number): number {
    let cap = Math.max(current, initialBatchCapacity);

    while (cap < needed) {
      cap *= 2;
    }

    return cap;
  }
}
