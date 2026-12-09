import type { AttributeType, GeometryUsage, Material, Topology } from '@codexo/exojs';
import type { View } from '@codexo/exojs/renderer-sdk';
import type { WebGl2Backend } from '@codexo/exojs/renderer-sdk';
import { BufferTypes, BufferUsage, RenderingPrimitives } from '@codexo/exojs/renderer-sdk';
import { WebGl2Shader } from '@codexo/exojs/renderer-sdk';
import { AbstractWebGl2Renderer } from '@codexo/exojs/renderer-sdk';
import { uploadBufferRange, uploadBufferStore, WebGl2RenderBuffer, type WebGl2RenderBufferRuntime } from '@codexo/exojs/renderer-sdk';
import { createWebGl2ShaderProgram } from '@codexo/exojs/renderer-sdk';
import { WebGl2VertexArrayObject, type WebGl2VertexArrayObjectRuntime } from '@codexo/exojs/renderer-sdk';

import type { ParticleGlState } from '#gpu/ParticleGlState';
import type { ParticleRenderOutput } from '#ParticleRenderOutput';
import type { ParticleSystem } from '#ParticleSystem';
import { assertVertexGeometryCompatible } from '#renderModes/ParticleBufferLayout';
import type { ParticleRenderMode } from '#renderModes/ParticleRenderMode';

const resolvePrimitive = (topology: Topology): RenderingPrimitives => {
  switch (topology) {
    case 'triangle-list':
      return RenderingPrimitives.Triangles;
    case 'triangle-strip':
      return RenderingPrimitives.TriangleStrip;
  }
};

const usageByGeometryUsage: Record<GeometryUsage, BufferUsage> = {
  static: BufferUsage.StaticDraw,
  dynamic: BufferUsage.DynamicDraw,
  stream: BufferUsage.StreamDraw,
};

/**
 * Attribute component types that reach the shader as raw integers rather than
 * as floats. Everything else - including normalised integer types such as the
 * quad mode's `u8x4` colour - goes through `vertexAttribPointer` and arrives as
 * a float, so only these two need `vertexAttribIPointer`.
 */
const integerAttributeTypes = new Set<AttributeType>(['u32', 'i32']);

/**
 * The `u_associateSample` flag, cached because a system is bound every frame and
 * a fresh array per bind would allocate on the draw path.
 */
const SAMPLE_ASSOCIATED = new Float32Array([1]);
const SAMPLE_STRAIGHT = new Float32Array([0]);

const resolveAttributeType = (gl: WebGL2RenderingContext, type: AttributeType): number => {
  switch (type) {
    case 'f32':
      return gl.FLOAT;
    case 'u8':
      return gl.UNSIGNED_BYTE;
    case 'u16':
      return gl.UNSIGNED_SHORT;
    case 'u32':
      return gl.UNSIGNED_INT;
    case 'i32':
      return gl.INT;
  }
};

interface ParticleRendererConnection {
  readonly gl: WebGL2RenderingContext;
  readonly buffers: Map<WebGl2RenderBuffer, { handle: WebGLBuffer; dataByteLength: number }>;
}

/**
 * The GL-side realisation of one render mode: its compiled program, its vertex
 * array object and the buffers behind it. Cached per {@link Material} - the
 * mode's material is its stable identity, and its `destroy()` evicts the entry.
 */
interface ParticleModeResources {
  readonly shader: WebGl2Shader;
  readonly vao: WebGl2VertexArrayObject;
  readonly vertexBuffer: WebGl2RenderBuffer;
  /** Per-vertex buffer for a mode that supplies its own geometry, else null. */
  readonly meshBuffer: WebGl2RenderBuffer | null;
  /** Geometry version last uploaded into {@link meshBuffer}; -1 when there is none. */
  meshVersion: number;
  readonly indexBuffer: WebGl2RenderBuffer | null;
  readonly stride: number;
  readonly primitive: RenderingPrimitives;
  readonly instanced: boolean;
  /** Indices (or vertices, when the geometry carries none) per drawn element. */
  indexCount: number;
  /** Byte view over the mode's scratch buffer, rebuilt whenever the mode grows it. */
  bytes: Uint8Array;
  source: ArrayBuffer | null;
  view: View | null;
  viewId: number;
}

/**
 * Particle renderer for WebGL2.
 *
 * One ParticleSystem = one batch. The system's {@link ParticleRenderMode} owns
 * the *how* - vertex layout, shader pair, draw model and the loop that fills
 * the buffer - and this renderer is the executor: each `render(system)` flushes
 * any pending batch, sets the system-level uniforms (transform, local bounds,
 * texture) and asks the mode to build its vertex data. The next `flush()`
 * uploads that data and issues the single draw the mode declares. A system
 * simulating through WebGL2 transform feedback skips the CPU build and the
 * vertex upload: its simulation buffer already holds the instance data, which
 * `flush()` binds for the same instanced draw.
 *
 * Everything mode-specific is read off the mode's `dataLayout`/`Material`, so a
 * new primitive is a new mode rather than a change here: the vertex array
 * object is wired from the layout's named attributes, the draw is instanced or
 * plain per `ParticleRenderMode.instanced`, and its primitive comes from the
 * topology.
 *
 * A mode declaring a `vertexGeometry` adds a second buffer to that vertex array
 * object, stepping per vertex (divisor 0) beside the per-instance one, and its
 * geometry supplies the topology and indices instead.
 */
export class WebGl2ParticleRenderer extends AbstractWebGl2Renderer<ParticleSystem | ParticleRenderOutput> {
  private readonly _systemTint = new Float32Array(4);
  /**
   * The particle system's transform is bound as a `u_systemTransform` uniform and
   * each particle is positioned system-locally, so this renderer never reads the
   * shared {@link TransformBuffer}; the render-group upload boundary skips writing
   * transform records for particle draws.
   * @internal
   */
  public readonly consumesSharedTransform = false;

  /** Particles the GL-side vertex store is pre-sized for. A hint, not a limit. */
  private readonly _batchSize: number;
  private readonly _resources = new Map<Material, ParticleModeResources>();
  /**
   * Materials this renderer already registered a dispose listener on.
   *
   * `Material` has no unsubscribe, and a disconnect clears {@link _resources}
   * without clearing the material's callback set - so registering on every
   * resource creation would leave one dead closure per material behind on
   * every device-loss/reconnect cycle. The listener stays valid across those
   * cycles (it resolves the entry through the map when it fires), so it is
   * registered once and this set remembers that. Weak, so a material dropped
   * without `destroy()` stays collectable.
   */
  private readonly _disposeListenerRegistered = new WeakSet<Material>();

  private _drawCount = 0;
  private _pendingMode: ParticleRenderMode | null = null;
  private _pendingResources: ParticleModeResources | null = null;
  private _connection: ParticleRendererConnection | null = null;
  private _pendingGlState: ParticleGlState | null = null;
  private readonly _simulationVaos = new Map<ParticleGlState, WebGLVertexArrayObject | null>();

  /** @internal */
  public _trackSimulation(simulation: ParticleGlState): void {
    if (this._simulationVaos.has(simulation)) {
      return;
    }

    this._simulationVaos.set(simulation, null);

    simulation.onDestroy = (): void => {
      const vao = this._simulationVaos.get(simulation);

      if (vao) {
        simulation.gl.deleteVertexArray(vao);
      }

      this._simulationVaos.delete(simulation);
    };
  }

  public constructor(batchSize: number) {
    super();

    this._batchSize = batchSize;
  }

  public render(system: ParticleSystem | ParticleRenderOutput): this {
    const owner = system.particleSystem;
    const backend = this.getBackend();
    const { texture } = system;
    const blendMode = backend.activeDrawCommand?.material.blendMode ?? system.blendMode;

    // System transform / texture / UV / local-bounds are uniforms, so
    // mixing systems in one batch is invalid. Flush any prior system
    // before setting up this one.
    this.flush();

    // Offered to the backend on every system, never filtered against what this
    // renderer bound last: the backend is the only holder of the live GL state
    // (another renderer can have taken the unit or the blend mode since), and
    // it alone sees a texture whose payload changed under a stable identity -
    // which is what a handle from the loader does the moment its download
    // lands. Both calls collapse to nothing when the state already matches.
    backend.bindTexture(texture, 0);
    backend.setBlendMode(blendMode);

    const mode = system.renderMode;
    const resources = this._getOrCreateResources(mode);
    const shader = resources.shader;

    // System-level uniforms are set before building so the eventual flush()
    // can sync them in one go. Guarded by declaration: they are offers to the
    // mode's shader, not requirements on it.
    if (shader.uniforms.has('u_systemTransform')) {
      shader.getUniform('u_systemTransform').setValue(system.getParticleTransform().toArray(false));
    }

    if (shader.uniforms.has('u_localBounds')) {
      shader.getUniform('u_localBounds').setValue(owner.vertices);
    }

    if (shader.uniforms.has('u_systemTint')) {
      system.getRenderTint().writeLinear(this._systemTint);
      shader.getUniform('u_systemTint').setValue(this._systemTint);
    }

    if (shader.uniforms.has('u_associateSample')) {
      shader
        .getUniform('u_associateSample')
        .setValue(backend.shouldPremultiplyTextureSample(texture) ? SAMPLE_ASSOCIATED : SAMPLE_STRAIGHT);
    }

    const simulation = owner.glState;

    if (simulation !== null && !mode.gpuEligible) {
      throw new Error('This particle output cannot consume the live GPU instance layout.');
    }

    if (simulation === null) {
      mode.build(owner, owner._storage);
    }

    this._pendingMode = mode;
    this._pendingResources = resources;
    this._pendingGlState = simulation;
    this._drawCount = simulation === null ? mode.count : system.liveCount;

    return this;
  }

  public flush(): void {
    const backend = this.getBackendOrNull();
    const mode = this._pendingMode;
    const resources = this._pendingResources;

    if (this._drawCount === 0 || backend === null || mode === null || resources === null) {
      return;
    }

    const view = backend.view;

    if (resources.view !== view || resources.viewId !== view.updateId) {
      resources.view = view;
      resources.viewId = view.updateId;

      if (resources.shader.uniforms.has('u_projection')) {
        resources.shader.getUniform('u_projection').setValue(view.getTransform().toArray(false));
      }
    }

    resources.shader.sync();
    const simulation = this._pendingGlState;

    if (simulation !== null) {
      this._flushSimulation(backend, mode, resources, simulation);

      return;
    }

    backend.bindVertexArrayObject(resources.vao);

    // Re-upload the mode's own geometry only when it was mutated since the last
    // draw. One integer comparison keeps an unchanging mesh off the bus.
    const meshGeometry = mode.vertexGeometry;

    if (meshGeometry !== null && resources.meshBuffer !== null && resources.meshVersion !== meshGeometry.version) {
      resources.meshBuffer.upload(meshGeometry.vertexData);

      if (resources.indexBuffer !== null && meshGeometry.indices !== null) {
        resources.indexBuffer.upload(meshGeometry.indices);
      }

      resources.indexCount = meshGeometry.indexCount;
      resources.meshVersion = meshGeometry.version;
    }

    resources.vertexBuffer.upload(this._resolveUploadSource(mode, resources), 0, this._drawCount * resources.stride);

    const sampler = mode.material.sampler;

    if (sampler !== null) {
      backend.bindMaterialSampler(sampler, 0);
    }

    if (resources.instanced) {
      resources.vao.drawInstanced(resources.indexCount, 0, this._drawCount, resources.primitive);
    } else {
      resources.vao.draw(resources.indexBuffer !== null ? resources.indexCount : this._drawCount, 0, resources.primitive);
    }

    if (sampler !== null) {
      backend.unbindMaterialSampler(0);
    }

    backend.stats.batches++;
    backend.stats.drawCalls++;

    this._drawCount = 0;
    this._pendingMode = null;
    this._pendingResources = null;
  }

  private _flushSimulation(
    backend: WebGl2Backend,
    mode: ParticleRenderMode,
    resources: ParticleModeResources,
    simulation: ParticleGlState,
  ): void {
    if (simulation.destroyed) {
      this._drawCount = 0;
      this._pendingMode = null;
      this._pendingResources = null;
      this._pendingGlState = null;

      return;
    }

    const gl = backend.context;
    this._trackSimulation(simulation);
    let vao = this._simulationVaos.get(simulation);

    if (vao == null) {
      const created = gl.createVertexArray();

      if (created === null) {
        throw new Error('Could not create particle simulation vertex array.');
      }

      vao = created;
      this._simulationVaos.set(simulation, vao);
    }

    backend.bindVertexArrayObject(null);
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, simulation.instanceBuffer);

    for (const attribute of mode.dataLayout.attributes) {
      const location = resources.shader.getAttribute(attribute.name).location;
      gl.enableVertexAttribArray(location);
      gl.vertexAttribPointer(
        location,
        attribute.size,
        resolveAttributeType(gl, attribute.type),
        attribute.normalized,
        simulation.instanceStride,
        attribute.offset,
      );
      gl.vertexAttribDivisor(location, 1);
    }

    resources.indexBuffer!.bind();
    const sampler = mode.material.sampler;

    if (sampler !== null) {
      backend.bindMaterialSampler(sampler, 0);
    }

    gl.drawElementsInstanced(gl.TRIANGLES, resources.indexCount, gl.UNSIGNED_SHORT, 0, this._drawCount);

    if (sampler !== null) {
      backend.unbindMaterialSampler(0);
    }

    gl.bindVertexArray(null);
    backend.stats.batches++;
    backend.stats.drawCalls++;
    this._drawCount = 0;
    this._pendingMode = null;
    this._pendingResources = null;
    this._pendingGlState = null;
  }

  protected onConnect(backend: WebGl2Backend): void {
    this._connection = { gl: backend.context, buffers: new Map() };
  }

  protected onDisconnect(): void {
    for (const simulation of this._simulationVaos.keys()) {
      simulation.destroy();
    }

    this._simulationVaos.clear();

    for (const resources of this._resources.values()) {
      this._destroyResources(resources);
    }

    this._resources.clear();
    this._connection = null;
    this._drawCount = 0;
    this._pendingMode = null;
    this._pendingResources = null;
    this._pendingGlState = null;
  }

  public destroy(): void {
    this.disconnect();
  }

  /**
   * The mode's scratch buffer as bytes. The view is cached and only rebuilt
   * when the mode swaps in a larger backing buffer; how much of it this draw
   * uploads is expressed as an element count at the upload call, so a steady
   * frame allocates nothing at all.
   */
  private _resolveUploadSource(mode: ParticleRenderMode, resources: ParticleModeResources): Uint8Array {
    const data = mode.data;

    if (resources.source !== data) {
      resources.source = data;
      resources.bytes = new Uint8Array(data);
    }

    return resources.bytes;
  }

  private _getOrCreateResources(mode: ParticleRenderMode): ParticleModeResources {
    const connection = this._connection;

    if (connection === null) {
      throw new Error('WebGl2ParticleRenderer is not connected to a backend.');
    }

    const material = mode.material;
    const cached = this._resources.get(material);

    if (cached !== undefined) {
      return cached;
    }

    const created = this._createResources(mode, material, connection);

    this._resources.set(material, created);

    if (!this._disposeListenerRegistered.has(material)) {
      this._disposeListenerRegistered.add(material);

      // A destroyed mode takes its GPU resources with it: `ParticleSystem.destroy`
      // destroys a mode it owns, which destroys the material.
      material.onDispose(() => {
        // `Material.destroy` drops its callbacks after firing them, so this
        // registration is gone - forget it, and the next creation re-registers.
        this._disposeListenerRegistered.delete(material);

        const stored = this._resources.get(material);

        if (stored === undefined) {
          return;
        }

        if (this._pendingResources === stored) {
          this._drawCount = 0;
          this._pendingMode = null;
          this._pendingResources = null;
        }

        this._destroyResources(stored);
        this._resources.delete(material);
      });
    }

    return created;
  }

  private _createResources(mode: ParticleRenderMode, material: Material, connection: ParticleRendererConnection): ParticleModeResources {
    const gl = connection.gl;
    const glsl = material.shader.glsl;

    if (glsl === null) {
      throw new Error('Particle material shader has no `glsl` source; cannot render through the WebGL2 backend.');
    }

    const layout = mode.dataLayout;
    const meshGeometry = mode.vertexGeometry;

    assertVertexGeometryCompatible(layout, meshGeometry, mode.instanced, mode.constructor.name);

    if (glsl.vertex === null) {
      throw new Error('Particle render mode shader has no GLSL vertex stage; particle materials need both stages.');
    }

    const shader = new WebGl2Shader(glsl.vertex, glsl.fragment);

    shader.connect(createWebGl2ShaderProgram(gl));
    // Force the first finalize so the attribute/uniform maps read below are populated.
    shader.sync();

    // A mode with its own per-vertex geometry draws that geometry's topology
    // and indices; one without derives its vertices in the shader and carries
    // both on its layout instead.
    const indices = meshGeometry !== null ? meshGeometry.indices : layout.indices;
    const topology = meshGeometry !== null ? meshGeometry.topology : layout.topology;
    const indexCount = meshGeometry !== null ? meshGeometry.indexCount : layout.indexCount;
    const indexBuffer =
      indices !== null
        ? new WebGl2RenderBuffer(BufferTypes.ElementArrayBuffer, indices, BufferUsage.StaticDraw).connect(
            this._createBufferRuntime(connection),
          )
        : null;

    // Pre-sized rather than capped: the mode grows its scratch buffer with the
    // live particle count and the GL store is re-sized from it on upload, so a
    // system drawing past the batch size still draws every particle.
    const vertexBuffer = new WebGl2RenderBuffer(
      BufferTypes.ArrayBuffer,
      new ArrayBuffer(this._batchSize * layout.stride),
      usageByGeometryUsage[layout.usage],
    ).connect(this._createBufferRuntime(connection));

    const meshBuffer =
      meshGeometry !== null
        ? new WebGl2RenderBuffer(BufferTypes.ArrayBuffer, meshGeometry.vertexData, usageByGeometryUsage[meshGeometry.usage]).connect(
            this._createBufferRuntime(connection),
          )
        : null;

    const vaoHandle = gl.createVertexArray();

    if (vaoHandle === null) {
      throw new Error('WebGl2ParticleRenderer: could not create vertex array object.');
    }

    // Per-instance for an instanced mode, per-vertex otherwise - the same
    // interleaved layout serves both draw models.
    const divisor = mode.instanced ? 1 : 0;
    const vao = new WebGl2VertexArrayObject();

    if (indexBuffer !== null) {
      vao.addIndex(indexBuffer);
    }

    for (const attribute of layout.attributes) {
      vao.addAttribute(
        vertexBuffer,
        shader.getAttribute(attribute.name),
        resolveAttributeType(gl, attribute.type),
        attribute.normalized,
        layout.stride,
        attribute.offset,
        !attribute.normalized && integerAttributeTypes.has(attribute.type),
        divisor,
      );
    }

    // The mesh's own vertices step once per vertex (divisor 0) beside the
    // per-instance records above, which is what lets one instanced draw expand
    // a shared shape per particle.
    if (meshGeometry !== null && meshBuffer !== null) {
      for (const attribute of meshGeometry.attributes) {
        vao.addAttribute(
          meshBuffer,
          shader.getAttribute(attribute.name),
          resolveAttributeType(gl, attribute.type),
          attribute.normalized,
          meshGeometry.stride,
          attribute.offset,
          !attribute.normalized && integerAttributeTypes.has(attribute.type),
          0,
        );
      }
    }

    vao.connect(this._createVaoRuntime(connection, vaoHandle, indices instanceof Uint32Array ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT));

    return {
      shader,
      vao,
      vertexBuffer,
      meshBuffer,
      meshVersion: meshGeometry?.version ?? -1,
      indexBuffer,
      stride: layout.stride,
      primitive: resolvePrimitive(topology),
      instanced: mode.instanced,
      indexCount,
      bytes: new Uint8Array(0),
      source: null,
      view: null,
      viewId: -1,
    };
  }

  private _destroyResources(resources: ParticleModeResources): void {
    resources.vao.destroy();
    resources.vertexBuffer.destroy();
    resources.meshBuffer?.destroy();
    resources.indexBuffer?.destroy();
    resources.shader.destroy();
  }

  private _createBufferRuntime(connection: ParticleRendererConnection): WebGl2RenderBufferRuntime {
    const handle = connection.gl.createBuffer();

    if (handle === null) {
      throw new Error('WebGl2ParticleRenderer: could not create render buffer.');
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

  private _createVaoRuntime(
    connection: ParticleRendererConnection,
    vaoHandle: WebGLVertexArrayObject,
    indexType: number,
  ): WebGl2VertexArrayObjectRuntime {
    let appliedVersion = -1;

    return {
      bind: (vao): void => {
        const gl = connection.gl;

        gl.bindVertexArray(vaoHandle);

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

          if (vao.indexBuffer) {
            vao.indexBuffer.bind();
          }

          appliedVersion = vao.version;
        }
      },
      unbind: (): void => {
        connection.gl.bindVertexArray(null);
      },
      draw: (vao, size, start, type): void => {
        const gl = connection.gl;

        if (vao.indexBuffer) {
          gl.drawElements(type, size, indexType, start);
        } else {
          gl.drawArrays(type, start, size);
        }
      },
      drawInstanced: (vao, count, start, instanceCount, type): void => {
        const gl = connection.gl;

        if (vao.indexBuffer) {
          gl.drawElementsInstanced(type, count, indexType, start, instanceCount);
        } else {
          gl.drawArraysInstanced(type, start, count, instanceCount);
        }
      },
      destroy: (vao): void => {
        connection.gl.deleteVertexArray(vaoHandle);
        vao.disconnect();
      },
    };
  }
}
