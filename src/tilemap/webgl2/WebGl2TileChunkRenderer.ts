import { shaderSrgbToLinear } from '#rendering/colorShaderSources';
import { AbstractWebGl2Renderer } from '#rendering/webgl2/AbstractWebGl2Renderer';
import { createWebGl2ShaderProgram } from '#rendering/webgl2/shaderProgram';
import { fillShaderSource } from '#rendering/shader/fillShaderSource';
import { packedGroupChanged } from '#rendering/affinePacking';
import { spliceGlslPrologue } from '#rendering/uniforms/uniformSource';
import {
  uploadBufferRange,
  uploadBufferStore,
  WebGl2RenderBuffer,
  type WebGl2RenderBufferRuntime,
} from '#rendering/webgl2/WebGl2RenderBuffer';
import type { WebGl2Backend } from '#rendering/webgl2/WebGl2Backend';
import type {
  WebGl2RetainedBatchPayload,
  WebGl2RetainedBatchReplayer,
  WebGl2RetainedNodeIndexRange,
} from '#rendering/webgl2/WebGl2RetainedGroupResources';
import { WebGl2Shader } from '#rendering/webgl2/WebGl2Shader';
import { WebGl2VertexArrayObject, type WebGl2VertexArrayObjectRuntime } from '#rendering/webgl2/WebGl2VertexArrayObject';
import { BlendModes, BufferTypes, BufferUsage, RenderingPrimitives } from '#rendering/types';
import type { RenderTexture } from '#rendering/texture/RenderTexture';
import type { Texture } from '#rendering/texture/Texture';
import type { View } from '#rendering/View';

import type { TileQuad } from '#tilemap/chunkGeometry';
import type { TileChunkNode } from '#tilemap/TileChunkNode';
import { TILE_DIAGONAL_BIT, TILE_ROW_MASK, TILE_TEXTURE_SLOT_SHIFT, TILE_TEXTURE_SLOTS } from '#tilemap/tileWord';
import tileFragmentSource from '#tilemap/webgl2/shaders/tile-chunk.frag';
import tileVertexTemplate from '#tilemap/webgl2/shaders/tile-chunk.vert';

// One instance = one tile quad. Layout matches the engine's instanced-quad
// convention (NineSlice/Repeating): float32x4 local rect, unorm16x4 UV bounds,
// unorm8x4 tint, uint32 tile word (transform row + diagonal bit).
const instanceStrideBytes = 32;
const wordsPerInstance = instanceStrideBytes / Uint32Array.BYTES_PER_ELEMENT;
const transformTextureUnit = TILE_TEXTURE_SLOTS;
const identityGroupMat3 = new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1]);

const tileVertexSource = spliceGlslPrologue(
  fillShaderSource(tileVertexTemplate, {
    tileRowMask: TILE_ROW_MASK,
    tileDiagonalBit: TILE_DIAGONAL_BIT,
    tileTextureSlotShift: TILE_TEXTURE_SLOT_SHIFT,
  }),
  shaderSrgbToLinear.glsl,
);

interface TileRendererConnection {
  readonly gl: WebGL2RenderingContext;
  readonly buffers: Map<WebGl2RenderBuffer, { handle: WebGLBuffer; dataByteLength: number }>;
  readonly vaoHandle: WebGLVertexArrayObject;
}

/**
 * Instanced WebGL2 renderer for {@link TileChunkNode}. Each tile is one
 * instanced quad; tiles are batched by `(shader, tileset texture)` and one
 * `drawArraysInstanced` is issued per batch. Per-chunk transforms ride on the
 * shared transform buffer (one row per chunk node), so the chunk geometry is
 * orientation-neutral and never re-uploaded for a camera pan.
 * @internal
 */
export class WebGl2TileChunkRenderer extends AbstractWebGl2Renderer<TileChunkNode> implements WebGl2RetainedBatchReplayer {
  /**
   * Retained-batch capability opt-in: a tile chunk's per-flush
   * instanced batches (fixed 32-byte layout, tile word at word 7) can be
   * recorded into a group's instruction set and replayed from group-owned
   * resources. Both pixel-snap modes resolve in the vertex shader from the
   * transform row, so a pixel-snapped tile chunk is recordable like any other;
   * tile chunks have no custom-material path to exclude.
   * @internal
   */
  public readonly supportsRetainedBatches = true;

  private readonly _shader: WebGl2Shader;
  private readonly _batchSize: number;
  private readonly _instanceData: ArrayBuffer;
  private readonly _instanceFloat32: Float32Array;
  private readonly _instanceUint32: Uint32Array;

  private readonly _transformUnitScratch: Int32Array = new Int32Array([transformTextureUnit]);
  private readonly _samplerUnits: Int32Array[] = Array.from({ length: TILE_TEXTURE_SLOTS }, (_, index) => new Int32Array([index]));
  // Retained replay carries the same ordered texture slots as the live batch.
  private readonly _recordTextures: Array<Texture | RenderTexture | null> = Array.from(
    { length: TILE_TEXTURE_SLOTS },
    (): Texture | RenderTexture | null => null,
  );

  private _quadIndex = 0;
  private _maxNodeIndex = 0;
  // Chunk nodes booked against the PENDING batch, and whether the chunk being
  // rendered right now has already been booked. One chunk emits one tile
  // instance per tile, so the recorded batch's `submittedNodes` contribution is
  // this count and not `_quadIndex`. A chunk whose pages/runs span several
  // batches is booked once, against the batch its first run lands in.
  private _batchNodeCount = 0;
  private _nodeBooked = false;
  // Four texture slots preserve authored tile order without atlas sorting.
  private _currentBlendMode: BlendModes | null = null;
  private readonly _textures: Texture[] = [];
  private _currentView: View | null = null;
  private _currentViewId = -1;
  private _hasWrittenGroup = false;
  private readonly _writtenGroupData = new Float32Array(9);

  private _instanceBuffer: WebGl2RenderBuffer | null = null;
  private _vao: WebGl2VertexArrayObject | null = null;
  private _connection: TileRendererConnection | null = null;

  public constructor(batchSize: number) {
    super();

    this._batchSize = batchSize;
    this._shader = new WebGl2Shader(tileVertexSource, tileFragmentSource);
    this._instanceData = new ArrayBuffer(batchSize * instanceStrideBytes);
    this._instanceFloat32 = new Float32Array(this._instanceData);
    this._instanceUint32 = new Uint32Array(this._instanceData);
  }

  public render(node: TileChunkNode): void {
    const pages = node.pages;

    this._nodeBooked = false;

    if (pages.length === 0) {
      return;
    }

    const backend = this.getBackend();

    const blendMode = node.blendMode;
    const tintRgba = node.getRenderTint().toRgba8();

    const command = backend.activeDrawCommand;
    const nodeIndex = command !== null ? command.nodeIndex : backend.pushTransform(node);

    for (const page of pages) {
      this._renderPage(page.texture, page.quads, blendMode, tintRgba, nodeIndex);
    }
  }

  private _renderPage(texture: Texture, quads: readonly TileQuad[], blendMode: BlendModes, tintRgba: number, nodeIndex: number): void {
    if (quads.length === 0) {
      return;
    }

    const blendModeChanged = this._currentBlendMode !== null && blendMode !== this._currentBlendMode;
    const slotOverflow = this._textures.length === TILE_TEXTURE_SLOTS && !this._textures.includes(texture);

    if (this._quadIndex > 0 && (blendModeChanged || slotOverflow || this._quadIndex + quads.length > this._batchSize)) {
      this.flush();
    }

    this._currentBlendMode = blendMode;
    let textureSlot = this._textures.indexOf(texture);

    if (textureSlot < 0) {
      textureSlot = this._textures.push(texture) - 1;
    }

    const flipY = texture.flipY;

    // A chunk page may hold more tiles than the fixed batch buffer; write in
    // batch-sized runs, flushing (and re-establishing state) between runs.
    let offset = 0;

    while (offset < quads.length) {
      const remaining = quads.length - offset;
      const runSize = Math.min(remaining, this._batchSize);

      this._writeRun(quads, offset, runSize, flipY, tintRgba, nodeIndex, textureSlot);

      offset += runSize;

      if (offset < quads.length) {
        this.flush();
        this._currentBlendMode = blendMode;
        this._textures.push(texture);
        textureSlot = 0;
      }
    }
  }

  private _writeRun(
    quads: readonly TileQuad[],
    offset: number,
    count: number,
    flipY: boolean,
    tintRgba: number,
    nodeIndex: number,
    textureSlot: number,
  ): void {
    const f32 = this._instanceFloat32;
    const u32 = this._instanceUint32;
    const baseWord = nodeIndex & TILE_ROW_MASK;

    // Booked here rather than in render(): any flush the page/run loops trigger
    // has already happened, so the chunk lands on the batch that actually holds
    // its first tile.
    if (!this._nodeBooked) {
      this._nodeBooked = true;
      this._batchNodeCount++;
    }

    for (let i = 0; i < count; i++) {
      const q = quads[offset + i]!;
      const idx = this._quadIndex * wordsPerInstance;

      f32[idx + 0] = q.x0;
      f32[idx + 1] = q.y0;
      f32[idx + 2] = q.x1;
      f32[idx + 3] = q.y1;

      // Bake flipX/flipY into the UV corner ordering; the diagonal axis swap is
      // resolved in the shader. Texture flipY (uploaded-flipped atlases) is an
      // additional vertical swap that composes with the tile flipY.
      const flipX = (q.orient & 1) !== 0;
      const tileFlipY = (q.orient & 2) !== 0;
      const diagonal = (q.orient & 4) !== 0;

      // Tiled applies the diagonal transpose before the flips, so the flips act
      // on destination axes; once the shader swaps the UV corner axes for a
      // diagonal tile, flipX has to mirror the v range and flipY the u range.
      const mirrorU = diagonal ? tileFlipY : flipX;
      const mirrorV = diagonal ? flipX : tileFlipY;
      const uA = mirrorU ? q.u1 : q.u0;
      const uB = mirrorU ? q.u0 : q.u1;
      let vA = mirrorV ? q.v1 : q.v0;
      let vB = mirrorV ? q.v0 : q.v1;

      if (flipY) {
        const swap = vA;
        vA = vB;
        vB = swap;
      }

      const uMin = (uA * 0xffff) & 0xffff;
      const vMin = (vA * 0xffff) & 0xffff;
      const uMax = (uB * 0xffff) & 0xffff;
      const vMax = (vB * 0xffff) & 0xffff;

      u32[idx + 4] = uMin | (vMin << 16);
      u32[idx + 5] = uMax | (vMax << 16);
      u32[idx + 6] = tintRgba;
      u32[idx + 7] = (baseWord | (diagonal ? TILE_DIAGONAL_BIT : 0) | (textureSlot << TILE_TEXTURE_SLOT_SHIFT)) >>> 0;

      this._quadIndex++;
    }

    if (nodeIndex > this._maxNodeIndex) {
      this._maxNodeIndex = nodeIndex;
    }
  }

  public flush(): void {
    const backend = this.getBackendOrNull();
    const instanceBuffer = this._instanceBuffer;
    const vao = this._vao;

    if (this._quadIndex === 0 || backend === null || instanceBuffer === null || vao === null) {
      this._resetBatchState();

      return;
    }

    this._stageViewUniforms(backend);

    // Every active sampler must be texture-complete in WebGL2, even when a
    // dynamic branch will never select its slot. Fill unused slots from slot 0;
    // another renderer may have overwritten ANY unit since our last flush.
    const firstTexture = this._textures[0]!;

    for (let slot = 0; slot < TILE_TEXTURE_SLOTS; slot++) {
      backend.bindTexture(this._textures[slot] ?? firstTexture, slot);
      this._shader.getUniform(`u_texture${slot}`).setValue(this._samplerUnits[slot]!);
    }

    backend.bindTransformBufferTexture(transformTextureUnit, this._maxNodeIndex + 1);
    this._shader.getUniform('u_transforms').setValue(this._transformUnitScratch);

    this._shader.sync();
    backend.bindVertexArrayObject(vao);
    instanceBuffer.upload(this._instanceFloat32, 0, this._quadIndex * wordsPerInstance);
    backend.setBlendMode(this._currentBlendMode ?? BlendModes.Normal);
    vao.drawInstanced(4, 0, this._quadIndex, RenderingPrimitives.TriangleStrip);
    backend.stats.batches++;
    backend.stats.drawCalls++;

    // Record every atlas slot along with exact packed instance words.
    if (backend._isRetainedCapturing && this._textures.length > 0) {
      for (let slot = 0; slot < this._textures.length; slot++) {
        this._recordTextures[slot] = this._textures[slot]!;
      }

      backend.recordRetainedBatch(
        this,
        this._instanceUint32.subarray(0, this._quadIndex * wordsPerInstance),
        this._quadIndex,
        this._currentBlendMode ?? BlendModes.Normal,
        this._recordTextures,
        this._textures.length,
        null,
        null,
        this._batchNodeCount,
      );
    }

    this._resetBatchState();
  }

  /**
   * Scope the batch memos to one batch: they describe what is accumulating, not
   * what GL holds, so a memo that outlived its flush would let the next batch
   * skip establishing state another renderer has since changed.
   */
  private _resetBatchState(): void {
    this._quadIndex = 0;
    this._maxNodeIndex = 0;
    this._batchNodeCount = 0;
    this._currentBlendMode = null;
    this._textures.length = 0;
  }

  /**
   * Stage `u_projection` (live view) and `u_group` (live composed group
   * matrix) on the shader, guarded by cached view/group stamps. Shared by the
   * live flush path and retained-batch replay - replay resolves exactly the
   * same live state a slow-path flush would.
   */
  private _stageViewUniforms(backend: WebGl2Backend): void {
    const view = backend.view;

    if (this._currentView !== view || this._currentViewId !== view.updateId) {
      this._currentView = view;
      this._currentViewId = view.updateId;
      this._shader.getUniform('u_projection').setValue(view.getTransform().toArray(false));
    }

    const groupTransform = backend.renderGroupTransform;
    const groupData = groupTransform !== null ? groupTransform.toArray(false) : identityGroupMat3;

    if (!this._hasWrittenGroup || packedGroupChanged(groupData, this._writtenGroupData, 0)) {
      this._shader.getUniform('u_group').setValue(groupData);
      this._writtenGroupData.set(groupData);
      this._hasWrittenGroup = true;
    }

    backend.stageViewportUniform(this._shader);
  }

  // ── Retained-batch record/replay ──────────────────────────────────────────
  // The bundle stores raw instance bytes; this renderer owns the 32-byte
  // layout (tile word at word 7: transform row in bits 0..28, diagonal flip in
  // bit 29), so the layout-aware finalize steps (node-index scan/rebase, VAO
  // attribute wiring) and the replay dispatch live here - mirroring
  // WebGl2NineSliceSpriteRenderer's seam.

  /** @internal See {@link WebGl2RetainedBatchReplayer.scanRetainedNodeIndexRange}. */
  public scanRetainedNodeIndexRange(payload: WebGl2RetainedBatchPayload, range: WebGl2RetainedNodeIndexRange): void {
    const words = payload.bundle.instanceWords;
    const start = payload.byteOffset / Uint32Array.BYTES_PER_ELEMENT;

    for (let i = 0; i < payload.instanceCount; i++) {
      // In-bounds: the payload's word range was appended to the bundle store.
      // The tile word is the last word of the 32-byte (8-word) instance
      // layout; only the low 29 bits address the transform buffer row - the
      // diagonal-flip flag (bit 29) is orientation, not a row index.
      const row = words[start + i * wordsPerInstance + 7]! & TILE_ROW_MASK;

      if (row < range.min) {
        range.min = row;
      }

      if (row > range.max) {
        range.max = row;
      }
    }
  }

  /** @internal See {@link WebGl2RetainedBatchReplayer.rebaseRetainedNodeIndices} (group-local indices). */
  public rebaseRetainedNodeIndices(payload: WebGl2RetainedBatchPayload, base: number): void {
    const words = payload.bundle.instanceWords;
    const start = payload.byteOffset / Uint32Array.BYTES_PER_ELEMENT;

    for (let i = 0; i < payload.instanceCount; i++) {
      const index = start + i * wordsPerInstance + 7;
      // In-bounds: see the scan above. Rebase ONLY the row field; the
      // diagonal-flip bit must survive untouched or tile orientation corrupts.
      const word = words[index]!;
      const flags = word & ~TILE_ROW_MASK;
      const row = word & TILE_ROW_MASK;

      words[index] = (flags | ((row - base) & TILE_ROW_MASK)) >>> 0;
    }
  }

  /**
   * Point the batch VAO's per-instance attributes at the bundle's persistent
   * instance buffer, based at the batch's byte offset (WebGL2 has no
   * baseInstance, hence one small VAO per recorded batch). Same attribute
   * set/locations as the live VAO in {@link onConnect}.
   * @internal
   */
  public configureRetainedVao(payload: WebGl2RetainedBatchPayload): void {
    const gl = this.getBackend().context;
    const buffer = payload.bundle.instanceBuffer;
    const vao = payload.vao;

    if (buffer === null || vao === null) {
      throw new Error('WebGl2TileChunkRenderer: retained batch VAO configuration requires an uploaded bundle.');
    }

    const base = payload.byteOffset;

    vao
      .addAttribute(buffer, this._shader.getAttribute('a_quadBounds'), gl.FLOAT, false, instanceStrideBytes, base + 0, false, 1)
      .addAttribute(buffer, this._shader.getAttribute('a_uvBounds'), gl.UNSIGNED_SHORT, true, instanceStrideBytes, base + 16, false, 1)
      .addAttribute(buffer, this._shader.getAttribute('a_color'), gl.UNSIGNED_BYTE, true, instanceStrideBytes, base + 24, false, 1)
      .addAttribute(buffer, this._shader.getAttribute('a_tileWord'), gl.UNSIGNED_INT, false, instanceStrideBytes, base + 28, true, 1);
  }

  /**
   * Replay one recorded batch: all STATE is resolved live - blend mode via
   * the backend's dedup, `u_projection`/`u_group` from the live view + live
   * composed group matrix (the camera-pan / group-move win), the single
   * tileset texture bound to unit 0 by recorded slot order - and only the
   * DATA is cached: the instance bytes in the bundle buffer (bound through
   * the per-batch VAO) and the group-owned transform texture on the shared
   * transform unit. The backend hook flushed any pending live batch before
   * dispatching here and bumps the stats from the instruction descriptor.
   * @internal
   */
  public replayRetainedBatch(payload: WebGl2RetainedBatchPayload): boolean {
    const backend = this.getBackendOrNull();
    const vao = payload.vao;
    const transformTexture = payload.bundle.transformTexture;

    if (backend === null || vao === null || transformTexture === null) {
      // Defensive: a bundle in this state never validates (generation), so a
      // spliced replay cannot reach here; skip rather than crash mid-frame.
      return false;
    }

    backend.setBlendMode(payload.blendMode);
    this._stageViewUniforms(backend);

    const textures = payload.textures;
    const firstTexture = textures[0];

    if (firstTexture === undefined) {
      return false;
    }

    for (let slot = 0; slot < TILE_TEXTURE_SLOTS; slot++) {
      backend.bindTexture(textures[slot] ?? firstTexture, slot);
      this._shader.getUniform(`u_texture${slot}`).setValue(this._samplerUnits[slot]!);
    }

    // The group-owned transform store replaces the shared frame buffer on the
    // SAME unit/sampler - zero GLSL changes. The next live flush re-binds the
    // shared texture through bindTransformBufferTexture.
    backend.bindTexture(transformTexture, transformTextureUnit);
    this._shader.getUniform('u_transforms').setValue(this._transformUnitScratch);

    this._shader.sync();
    backend.bindVertexArrayObject(vao);
    vao.drawInstanced(4, 0, payload.instanceCount, RenderingPrimitives.TriangleStrip);

    return true;
  }

  protected onConnect(backend: WebGl2Backend): void {
    const gl = backend.context;

    this._shader.connect(createWebGl2ShaderProgram(gl));
    this._connection = this._createConnection(gl);
    this._instanceBuffer = new WebGl2RenderBuffer(BufferTypes.ArrayBuffer, this._instanceData, BufferUsage.DynamicDraw).connect(
      this._createBufferRuntime(this._connection),
    );
    this._shader.sync();

    this._vao = new WebGl2VertexArrayObject(RenderingPrimitives.TriangleStrip)
      .addAttribute(this._instanceBuffer, this._shader.getAttribute('a_quadBounds'), gl.FLOAT, false, instanceStrideBytes, 0, false, 1)
      .addAttribute(
        this._instanceBuffer,
        this._shader.getAttribute('a_uvBounds'),
        gl.UNSIGNED_SHORT,
        true,
        instanceStrideBytes,
        16,
        false,
        1,
      )
      .addAttribute(this._instanceBuffer, this._shader.getAttribute('a_color'), gl.UNSIGNED_BYTE, true, instanceStrideBytes, 24, false, 1)
      .addAttribute(this._instanceBuffer, this._shader.getAttribute('a_tileWord'), gl.UNSIGNED_INT, false, instanceStrideBytes, 28, true, 1)
      .connect(this._createVaoRuntime(this._connection));
  }

  protected onDisconnect(): void {
    this._shader.destroy();
    this._instanceBuffer?.destroy();
    this._instanceBuffer = null;
    this._vao?.destroy();
    this._vao = null;
    this._connection = null;
    this._currentBlendMode = null;
    this._textures.length = 0;
    this._currentView = null;
    this._currentViewId = -1;
    this._hasWrittenGroup = false;
    this._quadIndex = 0;
    this._maxNodeIndex = 0;
    this._batchNodeCount = 0;
    this._nodeBooked = false;
  }

  public destroy(): void {
    this.disconnect();
    this._shader.destroy();
  }

  private _createConnection(gl: WebGL2RenderingContext): TileRendererConnection {
    const vaoHandle = gl.createVertexArray();

    if (vaoHandle === null) {
      throw new Error('WebGl2TileChunkRenderer: could not create vertex array object.');
    }

    return { gl, buffers: new Map(), vaoHandle };
  }

  private _createBufferRuntime(connection: TileRendererConnection): WebGl2RenderBufferRuntime {
    const handle = connection.gl.createBuffer();

    if (handle === null) {
      throw new Error('WebGl2TileChunkRenderer: could not create render buffer.');
    }

    return {
      bind: (buffer): void => {
        connection.gl.bindBuffer(buffer.type, handle);
      },
      upload: (buffer, offset): void => {
        const gl = connection.gl;
        const state = connection.buffers.get(buffer);

        gl.bindBuffer(buffer.type, handle);

        if (state && state.dataByteLength >= buffer.uploadByteLength) {
          uploadBufferRange(gl, buffer, offset);
          state.dataByteLength = buffer.uploadByteLength;
        } else {
          uploadBufferStore(gl, buffer);
          connection.buffers.set(buffer, { handle, dataByteLength: buffer.uploadByteLength });
        }
      },
      destroy: (buffer): void => {
        connection.gl.deleteBuffer(handle);
        connection.buffers.delete(buffer);
        buffer.disconnect();
      },
    };
  }

  private _createVaoRuntime(connection: TileRendererConnection): WebGl2VertexArrayObjectRuntime {
    let appliedVersion = -1;

    return {
      bind: (vao): void => {
        const gl = connection.gl;

        gl.bindVertexArray(connection.vaoHandle);

        if (appliedVersion !== vao.version) {
          let lastBuffer: WebGl2RenderBuffer | null = null;

          for (const attribute of vao.attributes) {
            if (lastBuffer !== attribute.buffer) {
              attribute.buffer.bind();
              lastBuffer = attribute.buffer;
            }

            if (attribute.integer) {
              gl.vertexAttribIPointer(attribute.location, attribute.size, attribute.type, attribute.stride, attribute.start);
            } else {
              gl.vertexAttribPointer(
                attribute.location,
                attribute.size,
                attribute.type,
                attribute.normalized,
                attribute.stride,
                attribute.start,
              );
            }

            gl.enableVertexAttribArray(attribute.location);
            gl.vertexAttribDivisor(attribute.location, attribute.divisor);
          }

          appliedVersion = vao.version;
        }
      },
      unbind: (): void => {
        connection.gl.bindVertexArray(null);
      },
      draw: (_vao, size, start, type): void => {
        connection.gl.drawArrays(type, start, size);
      },
      drawInstanced: (_vao, count, start, instanceCount, type): void => {
        connection.gl.drawArraysInstanced(type, start, count, instanceCount);
      },
      destroy: (vao): void => {
        connection.gl.deleteVertexArray(connection.vaoHandle);
        vao.disconnect();
      },
    };
  }
}
