/// <reference types="@webgpu/types" />

import { Matrix } from '#math/Matrix';
import type { ReadonlyRectangle } from '#math/Rectangle';
import { affineMat4FloatCount, packAffineMat4, packedGroupChanged } from '#rendering/affinePacking';
import { tintSampleWgsl } from '#rendering/colorShaderSources';
import type { Drawable } from '#rendering/Drawable';
import { hookMaterialDispose, releaseDisposeHooks } from '#rendering/material/Material';
import {
  createRetainedMaterialState,
  isRetainedMaterialState,
  isRetainedMaterialStateValid,
  type RetainedMaterialState,
} from '#rendering/material/RetainedMaterialState';
import type { AnySpriteMaterial } from '#rendering/material/SpriteMaterial';
import type { RenderRootSource } from '#rendering/plan/RenderRootSource';
import {
  buildSpriteTextureSlotWgsl,
  spriteFragmentMainWgsl,
  spriteMaterialPrologueWgsl,
  spriteMaterialTextureSlots,
  spriteSharedStorageWgsl,
  spriteVertexCoreWgsl,
} from '#rendering/sprite/materialSources';
import {
  fillPersistentSpriteSlotTable,
  rekeyPersistentSpriteSlotTable,
  writePersistentSpriteSlots,
} from '#rendering/sprite/persistentSlots';
import type { Sprite } from '#rendering/sprite/Sprite';
import { isSampleableTexture } from '#rendering/texture/deferredTexture';
import { RenderTexture } from '#rendering/texture/RenderTexture';
import { Texture } from '#rendering/texture/Texture';
import { BlendModes } from '#rendering/types';
import { materialUniformGroup } from '#rendering/uniforms/uniformLayout';
import { withWgslUniformDeclarations } from '#rendering/uniforms/uniformSource';
import type { View } from '#rendering/View';

import { AbstractWebGpuRenderer } from './AbstractWebGpuRenderer';
import { getWebGpuBlendState } from './blendState';
import {
  retainedGroupUniformBytes,
  type WebGpuRetainedBatchPayload,
  type WebGpuRetainedBatchReplayer,
  type WebGpuRetainedNodeIndexRange,
} from './retainedGroupResources';
import spriteDefaultVertexInputWgsl from './shaders/sprite-default-vertex-input.wgsl';
import spriteDefaultVertexMainWgsl from './shaders/sprite-default-vertex-main.wgsl';
import spritePersistentBindingsWgsl from './shaders/sprite-persistent-bindings.wgsl';
import spritePersistentVertexMainWgsl from './shaders/sprite-persistent-vertex-main.wgsl';
import { packSnapViewport } from './snapViewport';
import { stencilContentDepthStencilState, WebGpuStencilMode } from './stencilState';
import {
  addUserUniformBuffersInPass,
  applyUserUniformUpload,
  createUserUniformState,
  destroyUserUniformBuffers,
  planUserUniformUpload,
  resetUserUniformState,
  resolveUserUniformBindGroup,
  userTextureAt,
  userTextureCount,
  userUniformLayoutEntries,
  type UserUniformState,
  userUniformWriteWouldAlias,
} from './userUniforms';
import type { WebGpuBackend } from './WebGpuBackend';
import { WebGpuPassArena } from './WebGpuPassArena';
import type { WebGpuActiveRenderPass } from './WebGpuPassCoordinator';
import { persistentPremultiplyMaskIndex, persistentUniformBytes, WebGpuPersistentSlotStore } from './WebGpuPersistentSlotStore';
import { pipelineVariantKey, WebGpuPipelineVariantCache } from './WebGpuPipelineVariantCache';

/**
 * Multi-texture batch slot tiers the sprite pipeline can be generated for.
 * Quantizing to fixed tiers means only these WGSL variants can ever ship -
 * all of them covered by the shader-compile browser test.
 * @internal
 */
export const spriteBatchTextureSlotTiers = [8, 16, 32] as const;

/**
 * Legacy slot count, used only when a device exposes no limits object
 * (non-conformant mocks - every real WebGPU device reports limits).
 * @internal
 */
export const fallbackSpriteBatchTextureSlots = 8;

/**
 * Slot tier guaranteed by WebGPU's base limits: both
 * `maxSampledTexturesPerShaderStage` and `maxSamplersPerShaderStage` default
 * to 16, so 16 texture+sampler pairs are bindable on every conformant device
 * (parity with the WebGL2 batcher's 16 slots).
 * @internal
 */
export const baseSpriteBatchTextureSlots = 16;

/**
 * Hard ceiling for the multi-texture batch layout. WebGpuBackend requests
 * this much of `maxSampledTexturesPerShaderStage` / `maxSamplersPerShaderStage`
 * at device creation when the adapter offers more than the base 16.
 * Diminishing returns cap the tier here: beyond 32 the per-fragment slot
 * switch and bind-group churn outgrow the flush savings.
 * @internal
 */
export const maxSpriteBatchTextureSlots = 32;

/**
 * Number of multi-texture batch slots the sprite pipeline uses on `device`,
 * derived from the GRANTED device limits and quantized to the
 * {@link spriteBatchTextureSlotTiers} (8 / 16 / 32).
 *
 * WGSL `binding_array` is not core WebGPU (and has no standard feature flag
 * to detect), so the batch ceiling is capability-gated on device limits
 * instead: the WGSL source and the group(1) bind-group layout are generated
 * for `min(maxSampledTexturesPerShaderStage, maxSamplersPerShaderStage)`
 * quantized down to a tier. Every conformant device reaches at least the
 * 16-slot tier (spec base limits); adapters granting 32+ reach the 32-slot
 * tier. A device without a limits object falls back to the legacy 8-slot
 * layout.
 * @internal
 */
export const resolveSpriteBatchTextureSlots = (device: GPUDevice): number => {
  // Defensive optional access: mocked devices in unit tests (and hypothetical
  // non-conformant implementations) may not expose a limits object at all.
  const limits = (device as { limits?: GPUSupportedLimits }).limits;

  if (limits === undefined) {
    return fallbackSpriteBatchTextureSlots;
  }

  const available = Math.min(limits.maxSampledTexturesPerShaderStage ?? 0, limits.maxSamplersPerShaderStage ?? 0);

  if (available >= maxSpriteBatchTextureSlots) {
    return maxSpriteBatchTextureSlots;
  }

  if (available >= baseSpriteBatchTextureSlots) {
    return baseSpriteBatchTextureSlots;
  }

  return fallbackSpriteBatchTextureSlots;
};

/**
 * WGSL source for the default sprite pipeline, generated for `textureSlots`
 * multi-texture batch slots: group(1) binds `textureSlots` texture views at
 * bindings [0, N) and their samplers at [N, 2N), and `sampleTexture`
 * dispatches over the same slot range.
 * @internal
 */
export const buildSpriteShaderSource = (textureSlots: number): string => `${tintSampleWgsl}
${spriteSharedStorageWgsl}
${buildSpriteTextureSlotWgsl(textureSlots)}

${spriteDefaultVertexInputWgsl}${spriteVertexCoreWgsl}
${spriteDefaultVertexMainWgsl}${spriteFragmentMainWgsl}`;

/**
 * WGSL source for the PERSISTENT-INDEXED sprite pipeline, generated for the
 * same `textureSlots` batch table as {@link buildSpriteShaderSource}.
 *
 * Same fragment stage, same geometry, same snapping, same tint resolve - the
 * one difference is where a sprite's record comes from. The default pipeline
 * streams a 32-byte instance per draw; here every record already lives on the
 * GPU in slot-addressed storage that only changes when an item enters or leaves
 * the view, and the draw supplies nothing per instance at all: there is no
 * vertex buffer, and `@builtin(instance_index)` indexes the ORDER stream.
 *
 *   instance i → order[i] = slot → quads[slot], transforms[slot], tints[slot]
 *
 * That indirection is the whole point. The order stream is the semantic
 * `(zIndex, seq)` sequence and is rewritten every selection (four bytes an
 * entry); the slot stores are physical and are written only for arrivals.
 *
 * `textureSlot` rides in the transform row's spare fourth component - the one
 * the canonical packer leaves at zero and no other shader reads. Which entry of
 * a store's table a texture occupies is a BATCHING fact, not a property of the
 * item, which is why it is derived into the slot rather than prepacked in the
 * source. The premultiply flag is not stored at all: it is a property of the
 * bound texture, so it arrives live as a bitmask over the table, indexed by the
 * same slot number. A per-slot copy would go stale the moment a texture's
 * `premultiplyAlpha` changed under a staying item.
 * @internal
 */
export const buildPersistentSpriteShaderSource = (textureSlots: number): string => `${tintSampleWgsl}
${spritePersistentBindingsWgsl}
${buildSpriteTextureSlotWgsl(textureSlots)}
${spriteVertexCoreWgsl}
${spritePersistentVertexMainWgsl}${spriteFragmentMainWgsl}`;

const instanceStrideBytes = 32;
const wordsPerInstance = instanceStrideBytes / Uint32Array.BYTES_PER_ELEMENT;
// mat4x4 projection + mat4x4 group + vec4 snap viewport (aligned 16, total 144).
const projectionByteLength = 144;
const initialBatchCapacity = 32;
// Deliberately decoupled from the multi-texture batch slot count - bumping the
// default-path batch tiers must not silently widen the custom-material
// contract (mirrors the WebGL2 renderer's maxCustomTextureSlots convention).
// Together with spriteMaterialTextureSlots (8) this keeps a custom pipeline at
// 15 sampled textures / 15 samplers per fragment stage, inside WebGPU's base
// limit of 16.
const maxCustomTextureSlots = 7; // user texture uniforms; group(2) binding 1..N
const indicesPerSprite = 6;
// Static index buffer: two triangles forming a quad, vertex IDs 0..3 in
// TL/TR/BR/BL order so the WGSL `cornerX/cornerY` derivation matches.
const quadIndices = new Uint16Array([0, 1, 2, 0, 2, 3]);

/**
 * Cached group(1) bind group for one ordered set of batch textures.
 * `textures`, `views` and `samplers` are the fully-resolved slot-count arrays
 * (fillers included): the views detect a backend-recreated GPU texture
 * (resize / content-driven rebuild), the samplers detect a sampler-only
 * refresh - `_syncTexture` recreates the sampler on EVERY texture.version
 * bump (setScaleMode / setWrapMode) while the view identity stays put, so a
 * views-only check would silently keep serving the stale sampler.
 */
interface TextureSetBindGroupEntry {
  readonly textures: ReadonlyArray<Texture | RenderTexture>;
  views: GPUTextureView[];
  samplers: GPUSampler[];
  group: GPUBindGroup;
}

// Distinct ordered texture sets cached per slot-0 anchor texture before the
// oldest entry is evicted. Sets sharing an anchor differ only in trailing
// slots, so a small bound keeps lookups cheap without letting pathological
// texture rotations grow the cache unboundedly.
const maxTextureSetsPerAnchor = 8;

/**
 * Per-material GPU resources for the custom sprite path, cached against the
 * material instance and released when the material's `onDispose` fires.
 * group(0) reuses the shared projection UBO; group(1) is the base-texture slot
 * table; group(2) is the user UBO + texture/sampler pairs.
 */
interface CustomSpriteResources {
  shaderModule: GPUShaderModule;
  userLayout: GPUBindGroupLayout;
  pipelineLayout: GPUPipelineLayout;
  pipelines: WebGpuPipelineVariantCache<GPURenderPipeline, string>;
  // Persistent UBO scratch + cached user bind group, reused across frames and
  // re-uploaded/rebuilt only when the material's uniform values or bound
  // texture views actually change.
  userUniform: UserUniformState;
  // Base-texture slot count the cached shader module and pipeline layout were
  // generated for. Fixed for the custom path, so this only ever asserts.
  textureSlots: number;
  /** Render-plan token whose retained replay preparation is cached below. */
  replayEpoch: number;
  /** Live group(2) resolved once per material/render plan during retained replay. */
  replayBindGroup: GPUBindGroup | null;
}

export class WebGpuSpriteRenderer extends AbstractWebGpuRenderer<Sprite> implements WebGpuRetainedBatchReplayer {
  /** Retained-batch capability flag: default and live SpriteMaterial batches replay. */
  public readonly supportsRetainedBatches = true;

  /** Custom SpriteMaterial batches implement the live-material replay contract. @internal */
  public canRecordRetainedDrawable(drawable: Drawable): boolean {
    return (drawable as Sprite).material !== null;
  }

  private readonly _projectionData = new Float32Array(projectionByteLength / Float32Array.BYTES_PER_ELEMENT);
  // View whose transform the projection UBO currently holds, plus its updateId
  // at write time - a matching (view, updateId) pair AND unchanged group-matrix
  // CONTENT (compared against the packed bytes at [16, 32), staged into
  // `_stagedGroupData` by `_groupContentChanged`) means the 128-byte projection
  // write can be skipped for this flush. Content comparison (not the backend's
  // group-transform id) keeps a leave-group boundary that restores identical
  // group bytes from splitting the open pass on the cached path.
  private _writtenView: View | null = null;
  private _writtenViewUpdateId = -1;
  private _hasWrittenProjection = false;
  private readonly _stagedGroupData = new Float32Array(affineMat4FloatCount);

  private _device: GPUDevice | null = null;
  private _materialModules = new WeakMap<AnySpriteMaterial['shader'], GPUShaderModule>();
  private _shaderModule: GPUShaderModule | null = null;
  private _uniformBindGroupLayout: GPUBindGroupLayout | null = null;
  private _textureBindGroupLayout: GPUBindGroupLayout | null = null;
  private _pipelineLayout: GPUPipelineLayout | null = null;
  private _uniformBuffer: GPUBuffer | null = null;
  // group(0) bind group = projection UBO + shared transform storage buffer.
  // Recreated whenever the storage buffer identity changes (capacity growth).
  private _transformBindGroup: GPUBindGroup | null = null;
  private _transformStorageBuffer: GPUBuffer | null = null;
  private _tintStorageBuffer: GPUBuffer | null = null;
  private _indexBuffer: GPUBuffer | null = null;
  // Frame-scoped append arena for the per-batch instance stream: consecutive
  // batch flushes accumulate into one open pass at distinct byte offsets, so the
  // whole frame submits once instead of once per flush.
  private readonly _instanceArena = new WebGpuPassArena('sprite:instance-buffer', initialBatchCapacity * instanceStrideBytes);
  // CPU staging for the batch currently being packed (one batch at a time).
  private _instanceCapacity = 0;
  private _instanceData: ArrayBuffer = new ArrayBuffer(0);
  private _instanceFloat32 = new Float32Array(this._instanceData);
  private _instanceUint32 = new Uint32Array(this._instanceData);
  private readonly _pipelines = new WebGpuPipelineVariantCache<GPURenderPipeline>();

  // Persistent-indexed path. Built on the first source a backend accepts rather
  // than at connect: an application whose roots never reach the tier should not
  // pay a WGSL compile and a pipeline layout for it, and acquisition happens
  // once per source, never per frame.
  private _persistentShaderModule: GPUShaderModule | null = null;
  private _persistentBindGroupLayout: GPUBindGroupLayout | null = null;
  private _persistentPipelineLayout: GPUPipelineLayout | null = null;
  private readonly _persistentPipelines = new Map<string, GPURenderPipeline>();

  // Multi-texture batch slot count for the connected device (resolved from
  // its granted limits at connect; see resolveSpriteBatchTextureSlots). Fixed
  // per connection: every cache keyed on it is dropped on disconnect.
  private _maxBatchTextures = fallbackSpriteBatchTextureSlots;
  private _activeTextures: Array<Texture | RenderTexture | null> = new Array(fallbackSpriteBatchTextureSlots).fill(null);
  // group(1) bind groups cached per ordered texture set, anchored on the
  // resolved slot-0 texture (WeakMap so short-lived textures do not pin their
  // GPU bind groups across long sessions). Rebuilt when the backend hands out
  // a new view for any slot; dropped wholesale on disconnect / device loss.
  private _textureSetBindGroups = new WeakMap<Texture | RenderTexture, TextureSetBindGroupEntry[]>();
  // Same cache, for the custom path's narrower slot table (group(1) laid out
  // for spriteMaterialTextureSlots instead of the device tier). Kept separate
  // because the cached bind groups are built against a different layout.
  private _customTextureSetBindGroups = new WeakMap<Texture | RenderTexture, TextureSetBindGroupEntry[]>();
  private readonly _textureSlots = new Map<Texture | RenderTexture, number>();
  // Per-call scratch for `_getOrCreateTextureBindGroup`. Grown to the widest
  // slot capacity ever asked for (the default tier's and the custom path's
  // differ) and never handed out: cache entries copy out of it.
  private readonly _resolvedTextures: Array<Texture | RenderTexture> = [];
  private readonly _resolvedBindings: Array<ReturnType<WebGpuBackend['getTextureBinding']>> = [];
  private _slotCount = 0;
  private _instanceCount = 0;
  // Highest transform-storage row referenced by the pending batch; drives the
  // minimum row count uploaded for the storage buffer at flush time.
  private _maxNodeIndex = 0;
  private _currentBlendMode: BlendModes | null = null;

  // Custom-material state. Per-material pipelines/bind groups are cached; the
  // current batch's material/base-texture decide when to flush.
  private readonly _customMaterials = new Map<AnySpriteMaterial, CustomSpriteResources>();
  /** Dispose subscriptions for cached materials; released with the cache so a shared material never retains this renderer. */
  private readonly _disposeHooks = new Map<AnySpriteMaterial, () => void>();
  private _customTextureBindGroupLayout: GPUBindGroupLayout | null = null;
  private _currentMaterial: AnySpriteMaterial | null = null;
  // Material uniform buffers a draw already recorded into the currently open
  // pass reads from. A batch about to rewrite one of them has to end that pass
  // first - see the hazard checks in flush(). Keyed to the pass identity so a
  // pass ended by anyone (the coordinator at a genuine boundary, another
  // renderer) clears it on the next acquisition.
  private _uniformHazardPass: WebGpuActiveRenderPass | null = null;
  private readonly _uniformBuffersInPass = new Set<GPUBuffer>();
  // Local bounds resolved for the sprite currently being packed. Geometry-mode
  // boundary snapping now happens in the vertex shader, so this is always the
  // sprite's logical local bounds; the field lets _packInstance read the value
  // resolved once per render() call.
  private _activeBounds: ReadonlyRectangle | null = null;

  protected onConnect(backend: WebGpuBackend): void {
    if (this._device) {
      return;
    }

    this._device = backend.device;
    // The slot count is a property of the granted device limits, so it is
    // resolved once per connection - before the shader module and the
    // group(1) layout are built from it.
    this._maxBatchTextures = resolveSpriteBatchTextureSlots(this._device);

    this._activeTextures = new Array<Texture | RenderTexture | null>(this._maxBatchTextures).fill(null);
    this._shaderModule = this._device.createShaderModule({ label: 'sprite:shader', code: buildSpriteShaderSource(this._maxBatchTextures) });

    this._uniformBindGroupLayout = this._device.createBindGroupLayout({
      label: 'sprite:bind-group-layout:uniform',
      entries: [
        {
          binding: 0,
          visibility: GPUShaderStage.VERTEX,
          buffer: {
            type: 'uniform',
          },
        },
        {
          binding: 1,
          visibility: GPUShaderStage.VERTEX,
          buffer: {
            type: 'read-only-storage',
          },
        },
        {
          binding: 2,
          visibility: GPUShaderStage.VERTEX,
          buffer: {
            type: 'read-only-storage',
          },
        },
      ],
    });
    this._textureBindGroupLayout = this._device.createBindGroupLayout({
      label: 'sprite:bind-group-layout:texture',
      entries: [
        ...Array.from({ length: this._maxBatchTextures }, (_, index) => ({
          binding: index,
          visibility: GPUShaderStage.FRAGMENT,
          texture: {
            sampleType: 'float' as const,
          },
        })),
        ...Array.from({ length: this._maxBatchTextures }, (_, index) => ({
          binding: this._maxBatchTextures + index,
          visibility: GPUShaderStage.FRAGMENT,
          sampler: {
            type: 'filtering' as const,
          },
        })),
      ],
    });
    this._pipelineLayout = this._device.createPipelineLayout({
      label: 'sprite:pipeline-layout',
      bindGroupLayouts: [this._uniformBindGroupLayout, this._textureBindGroupLayout],
    });
    // Base-texture slot table for the custom-material path (group 1). Same
    // shape as the default layout above, sized to the fixed custom slot count.
    this._customTextureBindGroupLayout = this._device.createBindGroupLayout({
      label: 'sprite:bind-group-layout:custom-texture',
      entries: [
        ...Array.from({ length: spriteMaterialTextureSlots }, (_, index) => ({
          binding: index,
          visibility: GPUShaderStage.FRAGMENT,
          texture: {
            sampleType: 'float' as const,
          },
        })),
        ...Array.from({ length: spriteMaterialTextureSlots }, (_, index) => ({
          binding: spriteMaterialTextureSlots + index,
          visibility: GPUShaderStage.FRAGMENT,
          sampler: {
            type: 'filtering' as const,
          },
        })),
      ],
    });
    this._uniformBuffer = this._device.createBuffer({
      label: 'sprite:uniform-buffer',
      size: projectionByteLength,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    // The group(0) bind group also binds the shared transform storage buffer,
    // whose identity changes when its capacity grows - so it is built lazily in
    // flush() once the active storage buffer is known.

    // Static index buffer for the quad. Allocated once at connect; its
    // contents never change.
    this._indexBuffer = this._device.createBuffer({
      label: 'sprite:index-buffer',
      size: quadIndices.byteLength,
      usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST,
    });
    this._device.queue.writeBuffer(this._indexBuffer, 0, quadIndices.buffer, quadIndices.byteOffset, quadIndices.byteLength);
    this._backend!.accountant.recordBufferUpload(quadIndices.byteLength);
  }

  protected onDisconnect(): void {
    this._instanceArena.destroy();
    this._indexBuffer?.destroy();
    this._uniformBuffer?.destroy();

    // Custom materials are owned by user code (one SpriteMaterial can be shared
    // across many sprites); their resources are released when the user calls
    // material.destroy(). On disconnect we eagerly release to avoid GPU leaks.
    for (const resources of this._customMaterials.values()) {
      this._releaseCustomResources(resources);
    }

    this._customMaterials.clear();

    releaseDisposeHooks(this._disposeHooks);
    this._pipelines.clear();
    // The persistent stores themselves belong to the backend, which invalidates
    // them on the same event; what dies here is only this renderer's device-
    // scoped shader module, layouts and pipeline cache.
    this._persistentPipelines.clear();
    this._persistentShaderModule = null;
    this._persistentBindGroupLayout = null;
    this._persistentPipelineLayout = null;
    this._indexBuffer = null;
    this._transformBindGroup = null;
    this._transformStorageBuffer = null;
    this._tintStorageBuffer = null;
    // Bind groups and the projection UBO belong to the (possibly lost) device;
    // drop the caches so reconnect rebuilds them against the fresh device.
    this._textureSetBindGroups = new WeakMap<Texture | RenderTexture, TextureSetBindGroupEntry[]>();
    this._customTextureSetBindGroups = new WeakMap<Texture | RenderTexture, TextureSetBindGroupEntry[]>();
    this._writtenView = null;
    this._writtenViewUpdateId = -1;
    this._hasWrittenProjection = false;
    this._uniformBuffer = null;
    this._pipelineLayout = null;
    this._customTextureBindGroupLayout = null;
    this._textureBindGroupLayout = null;
    this._uniformBindGroupLayout = null;
    this._shaderModule = null;
    this._materialModules = new WeakMap();
    this._device = null;
    this._backend = null;
    this._instanceCapacity = 0;
    this._instanceData = new ArrayBuffer(0);
    this._instanceFloat32 = new Float32Array(this._instanceData);
    this._instanceUint32 = new Uint32Array(this._instanceData);
    this._instanceCount = 0;
    this._maxNodeIndex = 0;
    this._currentBlendMode = null;
    this._currentMaterial = null;
    this._resetSlots();
    this._maxBatchTextures = fallbackSpriteBatchTextureSlots;
    this._activeTextures = new Array<Texture | RenderTexture | null>(fallbackSpriteBatchTextureSlots).fill(null);
  }

  public render(sprite: Sprite): void {
    const backend = this._backend;
    const texture = sprite.texture;

    // Same early-out conditions as the deferred renderer used to apply.
    if (backend === null || (!(texture instanceof Texture) && !(texture instanceof RenderTexture)) || !isSampleableTexture(texture)) {
      return;
    }

    const material = sprite.material;

    // The transform lives in the shared storage buffer, keyed by the draw
    // command's stable nodeIndex (already packed at the draw-command boundary).
    // A direct, non-plan `backend.draw(sprite)` has no command - push the
    // sprite's transform into the buffer and use the freshly-allocated slot.
    const command = backend.activeDrawCommand;
    const nodeIndex = command !== null ? command.nodeIndex : backend.pushTransform(sprite);

    this._activeBounds = this._resolveBounds(sprite);

    if (material === null) {
      this._renderDefault(sprite, texture, backend, nodeIndex);
    } else {
      this._renderCustom(sprite, texture, material, backend, nodeIndex);
    }
  }

  /**
   * Local bounds to upload for `sprite` this draw: always the sprite's logical
   * local bounds. Geometry-mode boundary snapping is resolved in the vertex
   * shader (`snapBoundary` block, gated on the row's snap flag), so no CPU
   * bounds-snap happens here and logical state is never mutated. Consumed
   * synchronously by {@link _packInstance}.
   */
  private _resolveBounds(sprite: Sprite): ReadonlyRectangle {
    return sprite.getLocalBounds();
  }

  // ── Persistent-indexed selection ──────────────────────────────────────────
  // A render root whose whole subtree this renderer can serve draws out of
  // slot-addressed storage instead of a streamed instance buffer. Same batching
  // rules, same geometry, same fragment stage - what changes is only where the
  // per-sprite record lives, which is what lets a camera step touch just the
  // items that entered or left.

  /** Capability flag, mirroring `supportsRetainedBatches`. @internal */
  public readonly _supportsPersistentSlots = true;

  /**
   * Decide whether this renderer can serve every item in `source` from one slot
   * store, and allocate it if so.
   *
   * The rules are the shared sprite ones (see
   * {@link fillPersistentSpriteSlotTable}); what is backend-specific is only the
   * batch table's width and the store the answer is written into. Runs once per
   * built source, never per frame.
   * @internal
   */
  public _acquirePersistentSlotStore(source: RenderRootSource, backend: WebGpuBackend): WebGpuPersistentSlotStore | null {
    const device = this._device;

    if (device === null) {
      return null;
    }

    const store = new WebGpuPersistentSlotStore();

    if (!fillPersistentSpriteSlotTable(source, store, this._maxBatchTextures)) {
      store.destroy();

      return null;
    }

    this._ensurePersistentResources(device);
    store.connectDevice(device, backend.accountant);

    return store;
  }

  /**
   * Re-derive the store's per-handle texture table after a structure delta
   * renumbered the source's items, and re-answer the batching rules for what it
   * now holds.
   *
   * Nothing already written is disturbed: the table is append-only, so every
   * slot's recorded texture index still names the texture it was written for.
   * @internal
   */
  public _rekeyPersistentSlotStore(
    store: WebGpuPersistentSlotStore,
    source: RenderRootSource,
    carried: Int32Array,
    previousHandleCount: number,
  ): boolean {
    return rekeyPersistentSpriteSlotTable(source, store, this._maxBatchTextures, carried, previousHandleCount);
  }

  /**
   * Fill the persistent rows of the items that just took a slot and push the
   * blocks they landed on. See {@link writePersistentSpriteSlots} for why this
   * never touches a drawable.
   * @internal
   */
  public _writePersistentSlotRows(store: WebGpuPersistentSlotStore, source: RenderRootSource, entered: Int32Array, count: number): void {
    const backend = this._backend;

    if (backend === null) {
      return;
    }

    // Both the growth (which replaces the GPU buffers) and the block uploads
    // land on the queue timeline ahead of the deferred submit, so a draw of THIS
    // store already recorded into the open pass would silently pick them up. End
    // that pass first; a pass holding anyone else's draws is unaffected, because
    // nothing but this store's own draws reads these buffers.
    this._endPassOnPersistentHazard(backend, store);
    writePersistentSpriteSlots(store, source, entered, count);
    store.commitDirtySlots();
  }

  /**
   * Draw `count` instances, instance `i` reading slot `order[offset + i]`.
   *
   * One `drawIndexed` for this segment: the store's texture table binds once,
   * the order stream is issued verbatim from `offset`, and no per-instance data
   * crosses the bus. Nothing here may reorder or split the segment further - it
   * IS the draw order the plan built for this range.
   * @internal
   */
  public _drawPersistentSlots(
    store: WebGpuPersistentSlotStore,
    order: Uint32Array,
    orderCount: number,
    offset: number,
    count: number,
    backend: WebGpuBackend,
  ): void {
    const device = this._device;

    if (count === 0 || device === null || this._indexBuffer === null || this._persistentBindGroupLayout === null) {
      return;
    }

    // Drain whatever the live path still holds: this root's stream draws at the
    // position the plan gave it, which is after everything recorded before it.
    this.flush();

    // Match the live path's visibility handling: a fully-clipped scissor draws
    // nothing, and the selection stays valid for the next frame.
    const scissor = backend.getScissorRect();

    if (scissor !== null && (scissor.width <= 0 || scissor.height <= 0)) {
      return;
    }

    const coordinator = backend.passCoordinator;

    // Resolving the bindings re-uploads mutated texture content on the queue
    // timeline, which would retroactively change draws already recorded into the
    // open pass - the same hazard the live flush guards, applied to the store's
    // fixed texture table.
    if (coordinator.passHasDraws) {
      for (const texture of store.textures) {
        if (backend.textureUploadWouldMutate(texture)) {
          coordinator.endPass();
          this._instanceArena.resetPass();
          break;
        }
      }
    }

    const textureBindGroup = this._getOrCreateTextureBindGroup(device, backend, store.textures);

    const uniformDirty = this._stagePersistentUniforms(backend, store);
    const orderDirty = store.needsOrderUpload(orderCount);

    if (uniformDirty || orderDirty) {
      this._endPassOnPersistentHazard(backend, store);
    }

    if (uniformDirty) {
      device.queue.writeBuffer(store.uniformBuffer!, 0, store.uniformData.buffer, store.uniformData.byteOffset, persistentUniformBytes);
      this._backend!.accountant.recordBufferUpload(persistentUniformBytes);
      store.uniformWritten = true;
    }

    if (orderDirty) {
      store.uploadOrder(order, orderCount);
    }

    const active = coordinator.acquirePass();
    const pass = active.pass;

    // `firstInstance` selects the segment: the vertex stage reads the order
    // buffer at `instance_index`, which WebGPU defines to include it.
    pass.setPipeline(this._getPersistentPipeline(store.blendMode, backend.renderTargetFormat, coordinator.stencilMode, device));
    pass.setBindGroup(0, store.bindGroup(device, this._persistentBindGroupLayout));
    pass.setBindGroup(1, textureBindGroup);
    pass.setIndexBuffer(this._indexBuffer, 'uint16');
    pass.drawIndexed(indicesPerSprite, count, 0, 0, offset);

    store.drawsInPass = active;
    coordinator.markPassDraws();
    backend.stats.batches++;
    backend.stats.drawCalls++;
    backend.stats.submittedNodes += count;
  }

  /**
   * End the open pass when it already holds draws of THIS store, because the
   * caller is about to rewrite a buffer those draws read. `queue.writeBuffer` is
   * ordered against the submit rather than against the individual draws inside
   * it, so without this the earlier draw would sample the new data.
   */
  private _endPassOnPersistentHazard(backend: WebGpuBackend, store: WebGpuPersistentSlotStore): void {
    const coordinator = backend.passCoordinator;
    const active = coordinator.activePass;

    if (active !== null && store.drawsInPass === active && coordinator.passHasDraws) {
      coordinator.endPass();
      this._instanceArena.resetPass();
      store.drawsInPass = null;
    }
  }

  /**
   * Stage this frame's projection, group matrix, snap rect and premultiply mask
   * into the store's uniform block, and report whether any of it changed.
   *
   * The mask is resolved LIVE from the bound textures rather than being baked
   * into a slot: whether a texture samples unpremultiplied is a property of the
   * texture, and a per-slot copy would go stale under a staying item the moment
   * it changed. The table is at most 32 entries, so one `u32` covers it.
   */
  private _stagePersistentUniforms(backend: WebGpuBackend, store: WebGpuPersistentSlotStore): boolean {
    const data = store.uniformData;
    const scratch = this._stagedReplayGroupData;

    packAffineMat4(backend.renderGroupTransform ?? Matrix.identity, scratch, 0);

    // Staged unconditionally: an unchanged rect makes this an identity write,
    // while a changed one forces the rewrite the view stamp cannot see.
    let dirty = packSnapViewport(backend, data, 32) || !store.uniformWritten;

    let mask = 0;

    for (let i = 0; i < store.textures.length; i++) {
      if (backend.shouldPremultiplyTextureSample(store.textures[i]!)) {
        mask |= 1 << i;
      }
    }

    if (store.uniformWords[persistentPremultiplyMaskIndex] !== mask) {
      store.uniformWords[persistentPremultiplyMaskIndex] = mask;
      dirty = true;
    }

    const view = backend.view;

    packAffineMat4(view.getTransform(), this._stagedPersistentViewData, 0);

    if (!dirty) {
      for (let i = 0; i < affineMat4FloatCount; i++) {
        if (data[i] !== this._stagedPersistentViewData[i] || data[affineMat4FloatCount + i] !== scratch[i]) {
          dirty = true;
          break;
        }
      }
    }

    if (dirty) {
      data.set(this._stagedPersistentViewData, 0);
      data.set(scratch, affineMat4FloatCount);
    }

    return dirty;
  }

  /** Scratch for the packed view matrix compared in {@link _stagePersistentUniforms}. */
  private readonly _stagedPersistentViewData = new Float32Array(affineMat4FloatCount);

  /**
   * Compile the persistent pipeline's WGSL and build its layouts, once per
   * connection. group(0) is the store's own block - uniforms plus the four
   * slot-addressed storage buffers; group(1) is the SAME base-texture slot table
   * the live path uses, generated for the same device tier, so both paths share
   * one bind-group cache and one set of texture bindings.
   */
  private _ensurePersistentResources(device: GPUDevice): void {
    if (this._persistentShaderModule !== null) {
      return;
    }

    this._persistentShaderModule = device.createShaderModule({
      label: 'sprite:persistent-shader',
      code: buildPersistentSpriteShaderSource(this._maxBatchTextures),
    });
    this._persistentBindGroupLayout = device.createBindGroupLayout({
      label: 'sprite:bind-group-layout:persistent',
      entries: [
        { binding: 0, visibility: GPUShaderStage.VERTEX, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
        { binding: 2, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
        { binding: 3, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
        { binding: 4, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
      ],
    });
    this._persistentPipelineLayout = device.createPipelineLayout({
      label: 'sprite:persistent-pipeline-layout',
      bindGroupLayouts: [this._persistentBindGroupLayout, this._textureBindGroupLayout!],
    });
  }

  private _getPersistentPipeline(
    blendMode: BlendModes,
    format: GPUTextureFormat,
    stencil: WebGpuStencilMode,
    device: GPUDevice,
  ): GPURenderPipeline {
    const sampleCount = this._backend?.renderTargetSampleCount ?? 1;
    const key = `${blendMode}:${format}:${stencil}:${sampleCount}`;
    const existing = this._persistentPipelines.get(key);

    if (existing !== undefined) {
      return existing;
    }

    const descriptor: GPURenderPipelineDescriptor = {
      label: 'sprite:persistent-render-pipeline',
      multisample: { count: sampleCount },
      layout: this._persistentPipelineLayout!,
      // No vertex buffers at all: every per-instance value is read from storage,
      // indexed through the order stream by @builtin(instance_index).
      vertex: { module: this._persistentShaderModule!, entryPoint: 'vertexMain' },
      fragment: {
        module: this._persistentShaderModule!,
        entryPoint: 'fragmentMain',
        targets: [{ format, blend: getWebGpuBlendState(blendMode), writeMask: GPUColorWrite.ALL }],
      },
      primitive: { topology: 'triangle-list' },
    };

    if (stencil !== WebGpuStencilMode.None) {
      descriptor.depthStencil = stencilContentDepthStencilState(stencil === WebGpuStencilMode.Clip);
    }

    const pipeline = device.createRenderPipeline(descriptor);

    this._persistentPipelines.set(key, pipeline);

    return pipeline;
  }

  /** Default multi-texture path: rotate the base texture through the device's batch slots. */
  private _renderDefault(sprite: Sprite, texture: Texture | RenderTexture, backend: WebGpuBackend, nodeIndex: number): void {
    const blendMode = backend.activeDrawCommand?.material.blendMode ?? sprite.blendMode;

    // Flush triggers: blend-mode change, texture-slot exhaustion, or a custom
    // batch still in flight that must drain first.
    const blendModeChanged = this._currentBlendMode !== null && blendMode !== this._currentBlendMode;
    const slotExhausted = !this._textureSlots.has(texture) && this._slotCount >= this._maxBatchTextures;
    const materialSwitch = this._currentMaterial !== null && this._instanceCount > 0;

    if (blendModeChanged || slotExhausted || materialSwitch) {
      this.flush();
    }

    this._currentBlendMode = blendMode;
    this._currentMaterial = null;
    backend.setBlendMode(blendMode);

    // Resolve / assign texture slot.
    let slot = this._textureSlots.get(texture);

    if (slot === undefined) {
      slot = this._slotCount++;
      this._textureSlots.set(texture, slot);
      this._activeTextures[slot] = texture;
    }

    const premultiplySample = backend.shouldPremultiplyTextureSample(texture) ? 1 : 0;
    const packedSlotFlags = slot | (premultiplySample << 8);

    // Ensure capacity covers the new entry BEFORE packing - otherwise the
    // typed-array writes in _packInstance silently fall off the end of a
    // too-small buffer.
    this._ensureInstanceCapacity(this._instanceCount + 1);
    this._packInstance(sprite, texture, packedSlotFlags, nodeIndex);
    this._instanceCount++;
  }

  /** Custom-material path: rotate the base texture through the material slot table on group(1), instanced. */
  private _renderCustom(
    sprite: Sprite,
    texture: Texture | RenderTexture,
    material: AnySpriteMaterial,
    backend: WebGpuBackend,
    nodeIndex: number,
  ): void {
    if (material.shader._resolveWgsl(materialUniformGroup) === null) {
      throw new Error('SpriteMaterial shader has no `wgsl` source; cannot render through the WebGPU backend.');
    }

    // The material owns its blend mode; the sprite's own blendMode overrides it
    // when set away from the default (Normal).
    const blendMode =
      backend.activeDrawCommand?.material.blendMode ?? (sprite.blendMode === BlendModes.Normal ? material.blendMode : sprite.blendMode);
    const blendModeChanged = this._currentBlendMode !== null && blendMode !== this._currentBlendMode;
    const materialChanged = this._currentMaterial !== null && material !== this._currentMaterial;
    const slotExhausted = !this._textureSlots.has(texture) && this._slotCount >= spriteMaterialTextureSlots;
    const modeSwitch = this._currentMaterial === null && this._instanceCount > 0;

    if (blendModeChanged || materialChanged || slotExhausted || modeSwitch) {
      this.flush();
    }

    this._currentBlendMode = blendMode;
    this._currentMaterial = material;
    backend.setBlendMode(blendMode);

    // Resolve / assign texture slot, exactly as the default path does - the
    // fragment dispatches over the slot via the prologue's sampleBase().
    let slot = this._textureSlots.get(texture);

    if (slot === undefined) {
      slot = this._slotCount++;
      this._textureSlots.set(texture, slot);
      this._activeTextures[slot] = texture;
    }

    const premultiplySample = backend.shouldPremultiplyTextureSample(texture) ? 1 : 0;
    const packedSlotFlags = slot | (premultiplySample << 8);

    this._ensureInstanceCapacity(this._instanceCount + 1);
    this._packInstance(sprite, texture, packedSlotFlags, nodeIndex);
    this._instanceCount++;
  }

  public flush(): void {
    try {
      this._flushBatch();
    } finally {
      // A rejected batch must not be retried after its target or camera changes.
      this._instanceCount = 0;
      this._maxNodeIndex = 0;
      this._resetSlots();
      this._currentBlendMode = null;
      this._currentMaterial = null;
    }
  }

  private _flushBatch(): void {
    const backend = this._backend;
    const device = this._device;
    const uniformBuffer = this._uniformBuffer;

    if (!backend || !device || !uniformBuffer) {
      return;
    }

    if (this._instanceCount === 0 && !backend.clearRequested) {
      return;
    }

    // The projection uniform is a single shared buffer rewritten at offset 0
    // every flush. If a pass is still open holding earlier batches whose view
    // transform differs from the one about to be written (same View object
    // mutated between two merged flushes - e.g. a camera pan with no identity
    // change), overwriting the uniform would retroactively re-project them. End
    // (submit) that pass first so its draws keep their original projection.
    this._endPassOnProjectionChange(backend);

    // ProjectionUniforms layout: mat4x4 projection + mat4x4 group, packed via
    // the shared canonical (non-transposed) column order. The write is skipped
    // when the UBO already holds this exact (view, updateId, group-bytes)
    // state - static frames then issue zero projection uploads.
    const view = backend.view;
    // Staged unconditionally so a snap-rect change (attachment resize with an
    // unchanged view) forces the rewrite the (view, updateId, group) skip
    // state cannot see.
    const viewportChanged = packSnapViewport(backend, this._projectionData, 32);

    if (
      !this._hasWrittenProjection ||
      this._writtenView !== view ||
      this._writtenViewUpdateId !== view.updateId ||
      viewportChanged ||
      this._groupContentChanged(backend)
    ) {
      packAffineMat4(view.getTransform(), this._projectionData, 0);
      packAffineMat4(backend.renderGroupTransform ?? Matrix.identity, this._projectionData, 16);

      this._writtenView = view;
      this._writtenViewUpdateId = view.updateId;
      this._hasWrittenProjection = true;

      device.queue.writeBuffer(
        uniformBuffer,
        0,
        this._projectionData.buffer,
        this._projectionData.byteOffset,
        this._projectionData.byteLength,
      );
      this._backend!.accountant.recordBufferUpload(this._projectionData.byteLength);
    }

    const scissor = backend.getScissorRect();
    const maskClipsAll = scissor !== null && (scissor.width <= 0 || scissor.height <= 0);

    const isCustom = this._currentMaterial !== null;
    const willDraw = this._instanceCount > 0 && !maskClipsAll && this._indexBuffer !== null && this._currentBlendMode !== null;

    if (willDraw) {
      const batchBytes = this._instanceCount * instanceStrideBytes;
      const needCount = this._maxNodeIndex + 1;

      // Open the coordinator's pass (idempotent - consecutive flushes reuse it)
      // and reserve a fresh slice of the instance arena for this batch.
      const coordinator = backend.passCoordinator;
      let active = coordinator.acquirePass();

      this._instanceArena.syncPass(active);
      this._syncUniformHazardPass(active);

      // A custom batch's user uniforms are packed (not uploaded) here, so the
      // hazard below can be answered before anything is recorded into the pass.
      const material = this._currentMaterial;
      const customResources = material === null ? null : this._getOrCreateCustomResources(material, device);

      if (material !== null) {
        planUserUniformUpload(material, customResources!, device, 'sprite:material-user-uniform-buffer');
      }

      // A texture this batch samples whose content/size changed since it was last
      // uploaded will have its re-upload land on the queue timeline before the
      // deferred submit, retroactively changing draws already recorded into this
      // open pass. End (submit) the pass first so those draws capture the
      // pre-mutation content, then reopen and re-upload into the fresh slice.
      // The texture cache is shared, so the endangered draw need not be one of
      // ours - the pass survives a renderer switch. Same for the storage guard
      // below; both ask the coordinator, not this renderer's own cursor.
      if (coordinator.passHasDraws && this._batchWouldMutateTexture(backend)) {
        active = this._reopenPass(backend);
      }

      // Resolving the transform storage may reallocate (and free) its GPU buffer;
      // earlier batches in this open pass still reference the old one, so end the
      // pass first when it already holds batches, then reopen with a fresh slice.
      if (coordinator.passHasDraws && backend.transformStorageWouldGrow(needCount)) {
        active = this._reopenPass(backend);
      }

      // Same shape, for the material's own uniform buffer: this batch is about to
      // write it at offset 0, and a draw already recorded into the open pass reads
      // that exact buffer - writes land on the queue timeline ahead of the whole
      // submit, so the earlier draw would silently pick up this batch's values.
      if (customResources !== null && userUniformWriteWouldAlias(customResources.userUniform, this._uniformBuffersInPass)) {
        active = this._reopenPass(backend);
      }

      if (!this._instanceArena.fits(batchBytes)) {
        // Growing reallocates the arena buffer; end (submit) the pass first so no
        // in-flight draw references the buffer we are about to destroy.
        if (this._instanceArena.cursor > 0) {
          active = this._reopenPass(backend);
        }

        this._instanceArena.grow(device, batchBytes);
      }

      const offset = this._instanceArena.take(batchBytes);
      const instanceBuffer = this._instanceArena.buffer!;
      const pass = active.pass;

      device.queue.writeBuffer(instanceBuffer, offset, this._instanceData, 0, batchBytes);
      this._backend!.accountant.recordBufferUpload(batchBytes);

      // Resolve the shared transform storage buffer (rows uploaded up to the
      // max nodeIndex referenced by this batch) and bind it alongside the
      // projection UBO on group(0). Both the default and custom programs fetch
      // the world transform from it via nodeIndex.
      const storage = backend.getTransformStorageBuffer(needCount);
      const transformBindGroup = this._getOrCreateTransformBindGroup(device, uniformBuffer, storage.buffer, storage.tintBuffer);

      const stencil = backend.passCoordinator.stencilMode;

      if (material === null) {
        const pipeline = this._getPipeline(this._currentBlendMode!, backend.renderTargetFormat, stencil);
        const textureBindGroup = this._getOrCreateTextureBindGroup(device, backend, this._activeTextures);

        pass.setPipeline(pipeline);
        pass.setBindGroup(0, transformBindGroup);
        pass.setBindGroup(1, textureBindGroup);
        pass.setVertexBuffer(0, instanceBuffer, offset);
        pass.setIndexBuffer(this._indexBuffer!, 'uint16');
        pass.drawIndexed(indicesPerSprite, this._instanceCount, 0, 0, 0);
      } else {
        pass.pushDebugGroup('SpriteMaterial (custom)');
        this._drawCustomBatch(pass, device, backend, material, customResources!, transformBindGroup, stencil, instanceBuffer, offset);
        pass.popDebugGroup();

        // This draw now reads the material's uniform buffer for as long as the
        // pass stays open, which is what the alias check above consults.
        addUserUniformBuffersInPass(customResources!.userUniform, this._uniformBuffersInPass);
      }

      coordinator.markPassDraws();
      backend.stats.batches++;
      backend.stats.drawCalls++;
    } else if (backend.clearRequested) {
      // No drawable content but a clear is pending: open the coordinator pass so
      // createColorAttachment consumes the clear state once (submitted at the
      // next boundary).
      backend.passCoordinator.acquirePass();
    }

    // Retained capture: stage the exact packed bytes plus a live material
    // descriptor. Geometry/transform rows stay recorded; material values and
    // texture identities are resolved again at replay.
    if (this._instanceCount > 0 && backend._retainedCaptureActive && this._currentBlendMode !== null) {
      backend.recordRetainedBatch(
        this,
        this._instanceData,
        this._instanceCount * instanceStrideBytes,
        this._instanceCount,
        this._currentBlendMode,
        this._activeTextures,
        this._slotCount,
        null,
        isCustom ? createRetainedMaterialState(this._currentMaterial!) : null,
      );
    }
  }

  /**
   * End the open pass if its recorded batches were projected with a different
   * view transform - or different group-matrix BYTES - than the ones this
   * flush is about to write into the shared projection uniform. Guarded on
   * the arena tracking the *current* active pass so a stale post-boundary
   * cursor never triggers a spurious split. Content comparison keeps group
   * boundaries that restore identical bytes (enter/leave around a replayed
   * retained group) from fragmenting the single-submit frame.
   */
  private _endPassOnProjectionChange(backend: WebGpuBackend): void {
    const activePass = backend.passCoordinator.activePass;

    if (
      activePass !== null &&
      this._instanceArena.cursor > 0 &&
      this._instanceArena.tracksPass(activePass) &&
      (activePass.viewUpdateId !== backend.view.updateId || this._groupContentChanged(backend))
    ) {
      backend.passCoordinator.endPass();
      this._instanceArena.resetPass();
    }
  }

  /**
   * Whether the packed bytes of the active group matrix differ from what the
   * shared projection UBO currently holds at [16, 32). Stages the packed
   * matrix into `_stagedGroupData` as a side effect (idempotent - safe to
   * call more than once per flush).
   */
  private _groupContentChanged(backend: WebGpuBackend): boolean {
    packAffineMat4(backend.renderGroupTransform ?? Matrix.identity, this._stagedGroupData, 0);

    if (!this._hasWrittenProjection) {
      return true;
    }

    return packedGroupChanged(this._stagedGroupData, this._projectionData, affineMat4FloatCount);
  }

  /**
   * Whether any texture the pending batch binds would be re-uploaded or resized
   * when synced (see {@link WebGpuBackend.textureUploadWouldMutate}). Both paths
   * rotate their base textures through the slot table, so the check is the same.
   */
  private _batchWouldMutateTexture(backend: WebGpuBackend): boolean {
    if (this._currentMaterial !== null) {
      const material = this._currentMaterial;

      for (const name of material._bindingSchema.textureUniformNames) {
        if (backend.textureUploadWouldMutate(material._getUniformValue(name) as Texture | RenderTexture)) {
          return true;
        }
      }

      for (const name of material._bindingSchema.textureNames) {
        if (backend.textureUploadWouldMutate(material._getTextureValue(name))) {
          return true;
        }
      }
    }

    for (let i = 0; i < this._slotCount; i++) {
      const texture = this._activeTextures[i];

      if (texture !== null && texture !== undefined && backend.textureUploadWouldMutate(texture)) {
        return true;
      }
    }

    return false;
  }

  /**
   * Discard the per-pass uniform-hazard bookkeeping when `active` is a pass this
   * renderer has not recorded into yet. The pass may have been ended by the
   * coordinator at a genuine boundary or by another renderer, so pass identity -
   * not this renderer's own actions - is what the set is keyed to.
   */
  private _syncUniformHazardPass(active: WebGpuActiveRenderPass): void {
    if (this._uniformHazardPass === active) {
      return;
    }

    this._uniformHazardPass = active;

    // Guarded: `Set.clear()` allocates a fresh backing table even when the set
    // is already empty, and on the default (non-custom-material) path it always
    // is - this runs once per flush.
    if (this._uniformBuffersInPass.size > 0) {
      this._uniformBuffersInPass.clear();
    }
  }

  /**
   * End (submit) the open pass and reopen a fresh one, resetting everything
   * scoped to a single pass: the instance arena's slice and the set of uniform
   * buffers the pass's draws read.
   */
  private _reopenPass(backend: WebGpuBackend): WebGpuActiveRenderPass {
    backend.passCoordinator.endPass();

    const active = backend.passCoordinator.acquirePass();

    this._instanceArena.resetPass();
    this._instanceArena.syncPass(active);
    this._syncUniformHazardPass(active);

    return active;
  }

  /**
   * Build (or reuse) the group(0) bind group pairing the fixed projection UBO
   * with the shared transform storage buffer. Cached against the storage buffer
   * identity, which changes only when its capacity grows.
   */
  private _getOrCreateTransformBindGroup(
    device: GPUDevice,
    uniformBuffer: GPUBuffer,
    storageBuffer: GPUBuffer,
    tintBuffer: GPUBuffer,
  ): GPUBindGroup {
    if (this._transformBindGroup !== null && this._transformStorageBuffer === storageBuffer && this._tintStorageBuffer === tintBuffer) {
      return this._transformBindGroup;
    }

    this._transformStorageBuffer = storageBuffer;
    this._tintStorageBuffer = tintBuffer;
    this._transformBindGroup = device.createBindGroup({
      label: 'sprite:transform-bind-group',
      layout: this._uniformBindGroupLayout!,
      entries: [
        { binding: 0, resource: { buffer: uniformBuffer } },
        { binding: 1, resource: { buffer: storageBuffer } },
        { binding: 2, resource: { buffer: tintBuffer } },
      ],
    });

    return this._transformBindGroup;
  }

  // ── Retained-batch record/replay ──────────────────────────────────────────
  // The bundle/stage stores raw instance bytes; this renderer owns the
  // 32-byte (8-word) layout, so the layout-aware finalize steps (node-index
  // scan/rebase) and the replay dispatch live here - the WebGPU counterpart
  // of WebGl2SpriteRenderer's `scanRetainedNodeIndexRange` /
  // `rebaseRetainedNodeIndices` / `replayRetainedBatch`.

  /** @internal See {@link WebGpuRetainedBatchReplayer.scanRetainedNodeIndexRange}. */
  public scanRetainedNodeIndexRange(bytes: Uint8Array, range: WebGpuRetainedNodeIndexRange): void {
    const words = new Uint32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / Uint32Array.BYTES_PER_ELEMENT);

    for (let i = 7; i < words.length; i += 8) {
      // In-bounds: i < words.length via the loop guard. nodeIndex is the last
      // word of the 32-byte (8-word) instance layout.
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
   * Replay one recorded batch from its group-owned bundle into the OPEN pass.
   * Reuses only recorded DATA (instance
   * bytes, transform rows, texture list, blend mode); every piece of STATE is
   * resolved live:
   *
   * - pipeline via the existing `_getPipeline(blend, targetFormat, stencil)`
   *   cache,
   * - texture bind group(1) via the existing texture-set cache - resolving
   *   re-syncs dirty texture content exactly like a live flush,
   * - the group's 128-byte UBO (projection from the live view + the live
   *   player-composed group matrix) written only when its content changed -
   *   a static camera and group cost zero uniform writes per frame,
   * - the same-frame double-replay hazard (one group under two different
   *   views while the open pass already holds this bundle's draws) ends the
   *   pass first, mirroring the shared-UBO projection guard.
   *
   * The shared per-flush projection UBO is never touched, so group boundaries
   * on the cached path do not fragment the single-submit frame.
   * @internal
   */
  public replayRetainedBatch(payload: WebGpuRetainedBatchPayload): void {
    const backend = this._backend;
    const device = this._device;
    const bundle = payload.bundle;
    const materialState = this._retainedMaterialState(payload);
    const material = materialState?.material ?? null;

    if (!backend || !device || this._indexBuffer === null || !bundle.isReady) {
      return;
    }

    // Drain any pending live batch into the open pass first (defensive - the
    // group boundary already flushed; flush() never ends the pass on the
    // default path and guards its own shared-UBO hazards).
    this.flush();

    // Match the live path's visibility handling: a fully-clipped scissor
    // draws nothing (the batch stays recorded; visibility is live per frame).
    const scissor = backend.getScissorRect();

    if (scissor !== null && (scissor.width <= 0 || scissor.height <= 0)) {
      return;
    }

    const coordinator = backend.passCoordinator;
    const currentPass = coordinator.activePass;

    if (currentPass !== null) {
      this._syncUniformHazardPass(currentPass);
    }

    // Same-frame texture mutation guard: resolving the bindings below
    // re-uploads mutated content on the queue timeline BEFORE the deferred
    // submit, which would retroactively change draws already recorded into
    // the open pass. End (submit) the pass first so they keep the
    // pre-mutation content - the `_batchWouldMutateTexture` hazard, applied
    // to the recorded texture list. The texture cache is shared and the pass
    // survives a renderer switch, so any recorded draw is at risk, not just
    // one of ours.
    if (coordinator.passHasDraws) {
      // Indexed: this guard runs once per replayed batch, and the array
      // iterator is not scalar-replaced here (measured).
      const batchTextures = payload.textures;

      for (let i = 0; i < batchTextures.length; i++) {
        if (backend.textureUploadWouldMutate(batchTextures[i]!)) {
          coordinator.endPass();
          this._instanceArena.resetPass();
          break;
        }
      }
    }

    // Resolve the batch textures LIVE through the shared texture-set cache
    // (syncs dirty content, adopts refreshed views/samplers).
    const textureBindGroup = this._getOrCreateTextureBindGroup(
      device,
      backend,
      payload.textures,
      material !== null,
      material?.sampler ?? null,
    );

    let customResources: CustomSpriteResources | null = null;
    let userBindGroup: GPUBindGroup | null = null;

    if (material !== null) {
      customResources = this._getOrCreateCustomResources(material, device);

      if (customResources.replayEpoch !== backend.renderPlanEpoch || customResources.replayBindGroup === null) {
        if (coordinator.passHasDraws) {
          const count = userTextureCount(material);

          for (let index = 0; index < count; index++) {
            const texture = userTextureAt(material, index);

            if (backend.textureUploadWouldMutate(texture)) {
              coordinator.endPass();
              this._instanceArena.resetPass();
              break;
            }
          }
        }

        planUserUniformUpload(material, customResources, device, 'sprite:material-user-uniform-buffer');

        if (userUniformWriteWouldAlias(customResources.userUniform, this._uniformBuffersInPass)) {
          coordinator.endPass();
          this._instanceArena.resetPass();
        }

        this._backend!.accountant.recordBufferUpload(applyUserUniformUpload(material, customResources, device));
        customResources.replayBindGroup = this._getUserBindGroup(material, customResources, backend, device);
        customResources.replayEpoch = backend.renderPlanEpoch;
      }

      userBindGroup = customResources.replayBindGroup;
    }

    // Group UBO: skip the write while (view, updateId, group bytes) match
    // what the buffer holds; guard the double-replay aliasing case first.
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
        // draws already recorded into the open pass (RenderTexture pass +
        // main pass replaying one group under different views): end it first.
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

    this._syncUniformHazardPass(active);

    const nativePipeline =
      material === null
        ? this._getPipeline(payload.blendMode, backend.renderTargetFormat, coordinator.stencilMode)
        : this._getOrCreateCustomPipeline(
            customResources!,
            payload.blendMode,
            backend.renderTargetFormats,
            coordinator.stencilMode,
            device,
          );
    const nativeFrameBindGroup = bundle.getBindGroup(device, this._uniformBindGroupLayout!, true);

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
        indicesPerSprite,
        payload.instanceCount,
        userBindGroup,
      )
    ) {
      pass.setPipeline(nativePipeline);
      pass.setBindGroup(0, nativeFrameBindGroup);
      pass.setBindGroup(1, textureBindGroup);

      if (userBindGroup !== null) {
        pass.setBindGroup(2, userBindGroup);
      }

      pass.setVertexBuffer(0, bundle.instanceBuffer, payload.byteOffset);
      pass.setIndexBuffer(this._indexBuffer, 'uint16');
      pass.drawIndexed(indicesPerSprite, payload.instanceCount, 0, 0, 0);
    }

    if (customResources !== null) {
      addUserUniformBuffersInPass(customResources.userUniform, this._uniformBuffersInPass);
    }

    bundle.drawsInPass = active;
    coordinator.markPassDraws();
    backend.stats.batches++;
    backend.stats.drawCalls++;
  }

  /** Scratch for the packed group matrix compared at replay (see `replayRetainedBatch`). */
  private readonly _stagedReplayGroupData = new Float32Array(16);

  /** Structural preflight called for every batch before the set is spliced. @internal */
  public validateRetainedBatch(payload: WebGpuRetainedBatchPayload): boolean {
    const state = this._retainedMaterialState(payload);

    return state === null || isRetainedMaterialStateValid(state);
  }

  private _retainedMaterialState(payload: WebGpuRetainedBatchPayload): RetainedMaterialState<AnySpriteMaterial> | null {
    return isRetainedMaterialState(payload.rendererData) ? (payload.rendererData as RetainedMaterialState<AnySpriteMaterial>) : null;
  }

  public destroy(): void {
    this.disconnect();
  }

  /**
   * Pre-create the no-stencil render pipelines for the blend modes this
   * renderer prewarms, across every supplied target format, asynchronously
   * and in parallel. Stencil-clip variants and custom-material pipelines are
   * created lazily on first use. Called from the render system's init path so
   * that by the time the first frame draws, the prewarmed pipelines exist in
   * cache.
   *
   * Without prewarm, the first draw of any new (blendMode, format)
   * combination would fall back to the synchronous _getPipeline() path,
   * which blocks while the WebGPU implementation compiles WGSL and
   * sets up the pipeline state object - typically tens of milliseconds.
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

    for (const blendMode of blendModes) {
      for (const format of formats) {
        // Store under the exact key _getPipeline queries. Only the no-attachment
        // variants are prewarmed; the stencil pipelines are created
        // lazily on the first clipped draw (a rare path not worth the upfront
        // compile cost), matching the mesh and text renderers.
        const pipelineKey = pipelineVariantKey(blendMode, WebGpuStencilMode.None);

        if (this._pipelines.has(format, pipelineKey)) {
          continue;
        }

        const promise = device.createRenderPipelineAsync(this._buildPipelineDescriptor(blendMode, format)).then(pipeline => {
          if (this._device === device && this._pipelineLayout === pipelineLayout) {
            this._pipelines.set(format, pipelineKey, pipeline);
          }
        });

        promises.push(promise);
      }
    }

    await Promise.all(promises);
  }

  private _packInstance(sprite: Sprite, texture: Texture | RenderTexture, packedSlotFlags: number, nodeIndex: number): void {
    const offset = this._instanceCount * wordsPerInstance;
    const f32 = this._instanceFloat32;
    const u32 = this._instanceUint32;

    // localBounds: left, top, right, bottom (words 0..3, offset 0) - always the
    // sprite's logical local bounds; geometry-mode snapping is in the vertex stage.
    const bounds = this._activeBounds ?? sprite.getLocalBounds();

    f32[offset + 0] = bounds.left;
    f32[offset + 1] = bounds.top;
    f32[offset + 2] = bounds.right;
    f32[offset + 3] = bounds.bottom;

    // uvBounds: u16x4 normalised, packed into two u32 slots (words 4,5, offset
    // 16). The CPU applies the flipY swap so the shader stays orientation-agnostic.
    const frame = sprite.textureFrame;
    const texWidth = texture.width;
    const texHeight = texture.height;
    const uMin = ((frame.left / texWidth) * 0xffff) & 0xffff;
    const uMax = ((frame.right / texWidth) * 0xffff) & 0xffff;
    const vMinRaw = ((frame.top / texHeight) * 0xffff) & 0xffff;
    const vMaxRaw = ((frame.bottom / texHeight) * 0xffff) & 0xffff;
    const flipY = texture instanceof Texture && texture.flipY;
    const vMin = flipY ? vMaxRaw : vMinRaw;
    const vMax = flipY ? vMinRaw : vMaxRaw;

    u32[offset + 4] = uMin | (vMin << 16);
    u32[offset + 5] = uMax | (vMax << 16);

    // packedSlotFlags (u32) at word 6 (offset 24). The tint is NOT packed here:
    // the vertex shader reads it from the separate `tints` storage buffer
    // (unpacked via unpack4x8unorm), the same value the transform-storage
    // upload wrote from this sprite's tint.
    u32[offset + 6] = packedSlotFlags;

    // nodeIndex (u32) at word 7 (offset 28) - row into the shared transform buffer.
    const node = nodeIndex >>> 0;

    u32[offset + 7] = node;

    if (node > this._maxNodeIndex) {
      this._maxNodeIndex = node;
    }
  }

  // Grow the CPU staging array for the batch currently being packed. The GPU
  // instance buffer is a separate frame-scoped arena managed in flush().
  private _ensureInstanceCapacity(instanceCount: number): void {
    if (instanceCount <= this._instanceCapacity) {
      return;
    }

    let nextCapacity = Math.max(this._instanceCapacity, initialBatchCapacity);

    while (nextCapacity < instanceCount) {
      nextCapacity *= 2;
    }

    const oldData = this._instanceData;
    // Preserve any already-packed instances. _instanceCount is bounded by
    // the previous capacity, but oldData may be the initial 0-byte buffer
    // - clamp to its actual byteLength to avoid out-of-range typed-array
    // construction.
    const carryBytes = Math.min(this._instanceCount * instanceStrideBytes, oldData.byteLength);

    const instanceData = new ArrayBuffer(nextCapacity * instanceStrideBytes);

    if (carryBytes > 0) {
      new Uint8Array(instanceData).set(new Uint8Array(oldData, 0, carryBytes));
    }

    this._instanceCapacity = nextCapacity;
    this._instanceData = instanceData;
    this._instanceFloat32 = new Float32Array(instanceData);
    this._instanceUint32 = new Uint32Array(instanceData);
  }

  private _resetSlots(): void {
    if (this._slotCount > 0) {
      // Deleted key by key rather than `Map.clear()`: V8's `clear` drops the
      // backing table and allocates a fresh one, and this runs once per flush -
      // 18 KB/frame on an effect scene that flushes 300 times. The table holds
      // at most `_maxBatchTextures` entries, so the delete loop is the cheaper
      // side on both counts.
      for (let i = 0; i < this._slotCount; i++) {
        const texture = this._activeTextures[i];

        if (texture !== null && texture !== undefined) {
          this._textureSlots.delete(texture);
        }

        this._activeTextures[i] = null;
      }

      this._slotCount = 0;
    }
  }

  private _getOrCreateTextureBindGroup(
    device: GPUDevice,
    backend: WebGpuBackend,
    textures: ReadonlyArray<Texture | RenderTexture | null | undefined>,
    custom = false,
    samplerOverride: AnySpriteMaterial['sampler'] = null,
  ): GPUBindGroup {
    // Slots beyond the active count get the slot-0 texture as a filler so
    // the bind-group layout always sees N valid texture views and samplers.
    // The fragment shader's switch only ever dispatches to the active slot
    // count, so unsampled fillers cost nothing visually.
    //
    // `textures` is the slot-ordered batch list: the live `_activeTextures`
    // scratch for a pending flush, or a recorded batch's texture list at
    // retained replay - both share this cache.
    //
    // Bindings are resolved BEFORE the cache lookup on purpose: resolving is
    // what syncs a dirty/mutated texture's content to the GPU, so it must run
    // every flush even when the bind group itself is served from cache.
    //
    // `custom` selects the custom-material slot table (fixed capacity, its own
    // group(1) layout) instead of the device-tier default one.
    const slotCapacity = custom ? spriteMaterialTextureSlots : this._maxBatchTextures;
    const fallbackTexture = textures[0] ?? Texture.empty;
    const fallbackBinding = backend.getTextureBinding(fallbackTexture, samplerOverride);
    // Reused scratch, not two fresh arrays: this runs once per bound texture
    // set per draw, and a cache HIT - the steady state - used to allocate both
    // arrays anyway. They never outlive the call; the cache-miss path below
    // copies out of them before storing anything.
    const resolvedTextures = this._resolvedTextures;
    const resolvedBindings = this._resolvedBindings;

    if (resolvedTextures.length < slotCapacity) {
      resolvedTextures.length = slotCapacity;
      resolvedBindings.length = slotCapacity;
    }

    for (let i = 0; i < slotCapacity; i++) {
      const texture = textures[i] ?? fallbackTexture;

      resolvedTextures[i] = texture;
      resolvedBindings[i] = texture === fallbackTexture ? fallbackBinding : backend.getTextureBinding(texture, samplerOverride);
    }

    // Cache lookup, anchored on the resolved slot-0 texture. An entry matches
    // when the full ordered texture set is identical; its bind group is reused
    // while every backend-resolved view is unchanged, and refreshed in place
    // when the backend recreated any slot's GPU texture (new view identity).
    const cache = custom ? this._customTextureSetBindGroups : this._textureSetBindGroups;
    let entries = cache.get(fallbackTexture);

    if (entries === undefined) {
      entries = [];
      cache.set(fallbackTexture, entries);
    }

    // Indexed rather than `for...of`: this loop runs once per draw, and V8 does
    // not scalar-replace the array iterator here (measured - see the WebGPU
    // allocation audit).
    for (let entryIndex = 0; entryIndex < entries.length; entryIndex++) {
      const entry = entries[entryIndex]!;
      let texturesMatch = true;

      for (let i = 0; i < slotCapacity; i++) {
        if (entry.textures[i] !== resolvedTextures[i]) {
          texturesMatch = false;
          break;
        }
      }

      if (!texturesMatch) {
        continue;
      }

      let bindingsMatch = true;

      for (let i = 0; i < slotCapacity; i++) {
        // In-bounds: all arrays are fixed at the connection's slot count. The
        // sampler check is load-bearing: a texture.version bump (setScaleMode/
        // setWrapMode) refreshes the sampler while the view identity stays put.
        if (entry.views[i] !== resolvedBindings[i]!.view || entry.samplers[i] !== resolvedBindings[i]!.sampler) {
          bindingsMatch = false;
          break;
        }
      }

      if (!bindingsMatch) {
        entry.views = this._copyViews(resolvedBindings, slotCapacity);
        entry.samplers = this._copySamplers(resolvedBindings, slotCapacity);
        entry.group = this._buildTextureBindGroup(device, resolvedBindings, custom);
      }

      return entry.group;
    }

    const group = this._buildTextureBindGroup(device, resolvedBindings, custom);

    // Copied, not stored by reference: `resolvedTextures` is reused scratch and
    // the entry has to survive the next call. `slice` rather than the whole
    // array - the scratch may be longer than this flavour's slot capacity.
    entries.push({
      textures: resolvedTextures.slice(0, slotCapacity),
      views: this._copyViews(resolvedBindings, slotCapacity),
      samplers: this._copySamplers(resolvedBindings, slotCapacity),
      group,
    });

    if (entries.length > maxTextureSetsPerAnchor) {
      entries.shift();
    }

    return group;
  }

  /** Slot-capacity-bounded copy of the resolved views - the scratch may be longer. */
  private _copyViews(
    resolvedBindings: ReadonlyArray<ReturnType<WebGpuBackend['getTextureBinding']>>,
    slotCapacity: number,
  ): GPUTextureView[] {
    const views = new Array<GPUTextureView>(slotCapacity);

    for (let i = 0; i < slotCapacity; i++) {
      views[i] = resolvedBindings[i]!.view;
    }

    return views;
  }

  /** Counterpart of {@link _copyViews} for the samplers. */
  private _copySamplers(
    resolvedBindings: ReadonlyArray<ReturnType<WebGpuBackend['getTextureBinding']>>,
    slotCapacity: number,
  ): GPUSampler[] {
    const samplers = new Array<GPUSampler>(slotCapacity);

    for (let i = 0; i < slotCapacity; i++) {
      samplers[i] = resolvedBindings[i]!.sampler;
    }

    return samplers;
  }

  private _buildTextureBindGroup(
    device: GPUDevice,
    resolvedBindings: ReadonlyArray<ReturnType<WebGpuBackend['getTextureBinding']>>,
    custom: boolean,
  ): GPUBindGroup {
    const slotCapacity = custom ? spriteMaterialTextureSlots : this._maxBatchTextures;
    const entries: GPUBindGroupEntry[] = [];

    // resolvedBindings always holds one fully-resolved binding per batch slot.
    for (let i = 0; i < slotCapacity; i++) {
      entries.push({
        binding: i,
        resource: resolvedBindings[i]!.view,
      });
    }

    for (let i = 0; i < slotCapacity; i++) {
      entries.push({
        binding: slotCapacity + i,
        resource: resolvedBindings[i]!.sampler,
      });
    }

    return device.createBindGroup({
      label: custom ? 'sprite:material-texture-bind-group' : 'sprite:texture-bind-group',
      layout: (custom ? this._customTextureBindGroupLayout : this._textureBindGroupLayout)!,
      entries,
    });
  }

  private _getPipeline(blendMode: BlendModes, format: GPUTextureFormat, stencil: WebGpuStencilMode): GPURenderPipeline {
    const sampleCount = this._backend?.renderTargetSampleCount ?? 1;
    const pipelineKey = pipelineVariantKey(blendMode, stencil, sampleCount);
    const existingPipeline = this._pipelines.get(format, pipelineKey);

    if (existingPipeline) {
      return existingPipeline;
    }

    if (!this._device || !this._shaderModule || !this._pipelineLayout || !this._backend) {
      throw new Error('Renderer has to be connected first!');
    }

    const pipeline = this._device.createRenderPipeline(this._buildPipelineDescriptor(blendMode, format, stencil, sampleCount));

    this._pipelines.set(format, pipelineKey, pipeline);

    return pipeline;
  }

  private _buildPipelineDescriptor(
    blendMode: BlendModes,
    format: GPUTextureFormat,
    stencil = WebGpuStencilMode.None,
    sampleCount = 1,
  ): GPURenderPipelineDescriptor {
    if (!this._shaderModule || !this._pipelineLayout) {
      throw new Error('Renderer has to be connected first!');
    }

    const descriptor: GPURenderPipelineDescriptor = {
      label: 'sprite:render-pipeline',
      multisample: { count: sampleCount },
      layout: this._pipelineLayout,
      vertex: {
        module: this._shaderModule,
        entryPoint: 'vertexMain',
        buffers: [
          {
            arrayStride: instanceStrideBytes,
            stepMode: 'instance',
            attributes: [
              {
                shaderLocation: 0,
                offset: 0,
                format: 'float32x4',
              },
              {
                shaderLocation: 3,
                offset: 16,
                format: 'unorm16x4',
              },
              {
                shaderLocation: 5,
                offset: 24,
                format: 'uint32',
              },
              {
                shaderLocation: 6,
                offset: 28,
                format: 'uint32',
              },
            ],
          },
        ],
      },
      fragment: {
        module: this._shaderModule,
        entryPoint: 'fragmentMain',
        targets: [
          {
            format,
            blend: getWebGpuBlendState(blendMode),
            writeMask: GPUColorWrite.ALL,
          },
        ],
      },
      primitive: {
        topology: 'triangle-list',
      },
    };

    if (stencil !== WebGpuStencilMode.None) {
      descriptor.depthStencil = stencilContentDepthStencilState(stencil === WebGpuStencilMode.Clip);
    }

    return descriptor;
  }

  // ---------------------------------------------------------------------------
  // Custom-material path
  // ---------------------------------------------------------------------------

  private _drawCustomBatch(
    pass: GPURenderPassEncoder,
    device: GPUDevice,
    backend: WebGpuBackend,
    material: AnySpriteMaterial,
    resources: CustomSpriteResources,
    transformBindGroup: GPUBindGroup,
    stencil: WebGpuStencilMode,
    instanceBuffer: GPUBuffer,
    instanceByteOffset: number,
  ): void {
    // Planned before the pass was settled; the write only happens when the
    // material's values actually changed since its last upload.
    this._backend!.accountant.recordBufferUpload(applyUserUniformUpload(material, resources, device));

    const pipeline = this._getOrCreateCustomPipeline(resources, this._currentBlendMode!, backend.renderTargetFormats, stencil, device);

    pass.setPipeline(pipeline);
    pass.setBindGroup(0, transformBindGroup);
    pass.setBindGroup(1, this._getOrCreateTextureBindGroup(device, backend, this._activeTextures, true, material.sampler));
    pass.setBindGroup(2, this._getUserBindGroup(material, resources, backend, device));
    pass.setVertexBuffer(0, instanceBuffer, instanceByteOffset);
    pass.setIndexBuffer(this._indexBuffer!, 'uint16');
    pass.drawIndexed(indicesPerSprite, this._instanceCount, 0, 0, 0);
  }

  private _getOrCreateCustomResources(material: AnySpriteMaterial, device: GPUDevice): CustomSpriteResources {
    const existing = this._customMaterials.get(material);

    if (existing !== undefined) {
      // The slot count is device-derived and fixed per connection (the cache is
      // dropped on disconnect), so this can only ever hold - it guards against a
      // future device-dependent slot count silently reusing a stale layout.
      if (existing.textureSlots !== spriteMaterialTextureSlots) {
        throw new Error(
          `WebGpuSpriteRenderer: cached material resources were built for ${existing.textureSlots} base-texture slots, but the pipeline now needs ${spriteMaterialTextureSlots}.`,
        );
      }

      return existing;
    }

    const wgsl = material.shader._resolveWgsl(materialUniformGroup);

    if (wgsl === null) {
      throw new Error('SpriteMaterial shader has no `wgsl` source; cannot render through the WebGPU backend.');
    }

    // The engine owns the vertex stage: prepend the canonical sprite material
    // prologue (VertexInput/VertexOutput, group(0) projection + transform
    // storage, the group(1) base-texture slot table and sampleBase) to the
    // material's fragment WGSL. Routed through the backend so WGSL compilation
    // errors in user-supplied material shaders surface via backend.onRenderError.
    let shaderModule = this._materialModules.get(material.shader);

    if (!shaderModule) {
      shaderModule = this.getBackend()._createShaderModule(
        withWgslUniformDeclarations(wgsl, spriteMaterialPrologueWgsl),
        'sprite:material-shader',
      );
      this._materialModules.set(material.shader, shaderModule);
    }

    const userLayout = this._buildUserBindGroupLayout(device, material);
    const pipelineLayout = device.createPipelineLayout({
      label: 'sprite:material-pipeline-layout',
      bindGroupLayouts: [this._uniformBindGroupLayout!, this._customTextureBindGroupLayout!, userLayout],
    });

    const resources: CustomSpriteResources = {
      shaderModule,
      userLayout,
      pipelineLayout,
      pipelines: new WebGpuPipelineVariantCache<GPURenderPipeline, string>(),
      userUniform: createUserUniformState(),
      textureSlots: spriteMaterialTextureSlots,
      replayEpoch: -1,
      replayBindGroup: null,
    };

    this._customMaterials.set(material, resources);

    hookMaterialDispose(this._disposeHooks, material, () => {
      const stored = this._customMaterials.get(material);

      if (stored !== undefined) {
        this._customMaterials.delete(material);
        this._releaseCustomResources(stored);
      }
    });

    return resources;
  }

  private _getOrCreateCustomPipeline(
    resources: CustomSpriteResources,
    blendMode: BlendModes,
    formats: readonly GPUTextureFormat[],
    stencil: WebGpuStencilMode,
    device: GPUDevice,
  ): GPURenderPipeline {
    // The whole format LIST is part of the key, not just the first format: a
    // pipeline must declare one target per attachment of the pass it runs in, so
    // the same material in a one-attachment and a two-attachment pass needs two
    // pipelines.
    const sampleCount = this._backend?.renderTargetSampleCount ?? 1;
    const formatKey = formats.length === 1 ? formats[0]! : formats.join(',');
    const variant = pipelineVariantKey(blendMode, stencil, sampleCount);
    const existing = resources.pipelines.get(formatKey, variant);

    if (existing !== undefined) {
      return existing;
    }

    const descriptor: GPURenderPipelineDescriptor = {
      label: 'sprite:material-render-pipeline',
      multisample: { count: sampleCount },
      layout: resources.pipelineLayout,
      vertex: {
        module: resources.shaderModule,
        entryPoint: 'vertexMain',
        buffers: [
          {
            arrayStride: instanceStrideBytes,
            stepMode: 'instance',
            attributes: [
              { shaderLocation: 0, offset: 0, format: 'float32x4' },
              { shaderLocation: 3, offset: 16, format: 'unorm16x4' },
              { shaderLocation: 5, offset: 24, format: 'uint32' },
              { shaderLocation: 6, offset: 28, format: 'uint32' },
            ],
          },
        ],
      },
      fragment: {
        module: resources.shaderModule,
        entryPoint: 'fragmentMain',
        targets: formats.map(format => ({
          format,
          blend: getWebGpuBlendState(blendMode),
          writeMask: GPUColorWrite.ALL,
        })),
      },
      primitive: {
        topology: 'triangle-list',
      },
    };

    if (stencil !== WebGpuStencilMode.None) {
      descriptor.depthStencil = stencilContentDepthStencilState(stencil === WebGpuStencilMode.Clip);
    }

    const pipeline = device.createRenderPipeline(descriptor);

    resources.pipelines.set(formatKey, variant, pipeline);

    return pipeline;
  }

  private _buildUserBindGroupLayout(device: GPUDevice, material: AnySpriteMaterial): GPUBindGroupLayout {
    const textureCount = userTextureCount(material);

    if (textureCount > maxCustomTextureSlots) {
      throw new Error(`SpriteMaterial requested more than ${maxCustomTextureSlots} user texture bindings.`);
    }

    return device.createBindGroupLayout({
      label: 'sprite:material-bind-group-layout',
      entries: userUniformLayoutEntries(material, textureCount),
    });
  }

  private _getUserBindGroup(
    material: AnySpriteMaterial,
    resources: CustomSpriteResources,
    backend: WebGpuBackend,
    device: GPUDevice,
  ): GPUBindGroup {
    return resolveUserUniformBindGroup(
      device,
      backend,
      material,
      resources.userLayout,
      'sprite:material-user-bind-group',
      resources.userUniform,
    );
  }

  private _releaseCustomResources(resources: CustomSpriteResources): void {
    destroyUserUniformBuffers(resources.userUniform);
    resources.pipelines.clear();
    resetUserUniformState(resources.userUniform);
    resources.replayEpoch = -1;
    resources.replayBindGroup = null;
  }
}
