import type { Geometry3D } from '#rendering/3d/Geometry3D';
import type { InstancedMesh3D } from '#rendering/3d/InstancedMesh3D';
import { WebGl2LightAssignmentTexture, webGl2LightAssignmentUnit } from '#rendering/3d/rendering/lightAssignment/lightAssignmentTextures';
import compositeFragment from '#rendering/3d/rendering/shaders/wboitComposite.frag';
import compositeVertex from '#rendering/3d/rendering/shaders/wboitComposite.vert';
import { spatialCaptureShader } from '#rendering/3d/SpatialIllumination';
import type { SpatialShader } from '#rendering/3d/SpatialShader';
import type { SpatialTextureBindingSet } from '#rendering/3d/spatialTypes';
import type { TextureArray3D } from '#rendering/3d/TextureArray3D';
import { MultiRenderTarget } from '#rendering/MultiRenderTarget';
import { StencilAttachmentMode } from '#rendering/pass/RenderPassDescriptor';
import { DataTexture } from '#rendering/texture/DataTexture';
import { RenderTexture } from '#rendering/texture/RenderTexture';
import { Texture } from '#rendering/texture/Texture';
import { TextureFormat } from '#rendering/types';
import type { WebGl2Backend } from '#rendering/webgl2/WebGl2Backend';

import type { WebGl2SceneColor } from './sceneColor';
import {
  accountDraw,
  type DrawMode,
  drawModeIndex,
  drawSpatialNodes,
  instanceBytes,
  instanceFloats,
  instancesPerRow,
  instanceTextureWidth,
  type PreparedLayer,
  samplingMasks,
  sceneUniformBytes,
  type SpatialDrawRun,
  type SpatialFrame,
  type SpatialFrameMetrics,
} from './spatialRendering';
import { spatialSamplerKey } from './spatialSamplers';
import { spatialShaderSources } from './spatialShaderSources';

const vertexComponents = [3, 3, 2, 4] as const;
const vertexOffsets = [0, 12, 24, 32] as const;

interface GlGeometry {
  vertex: WebGLBuffer;
  index: WebGLBuffer;
  vao: WebGLVertexArrayObject;
  version: number;
  bytes: number;
  vertexBytes: number;
  indexBytes: number;
  release: () => void;
}
interface GlLayer {
  texture: WebGLTexture;
  mainOrder: WebGLBuffer;
  shadowOrder: WebGLBuffer;
  capacity: number;
  orderCapacity: number;
  mainVersion: number;
  shadowVersion: number;
  dataVersion: number;
  appearanceVersion: number;
  consumptionVersion: number;
  bytes: number;
}
interface GlArray {
  texture: WebGLTexture;
  version: number;
  bytes: number;
  release: () => void;
}
interface GlProgram {
  program: WebGLProgram;
  release: (() => void) | null;
  mode: WebGLUniformLocation | null;
  shadow: WebGLUniformLocation | null;
  array: WebGLUniformLocation | null;
  premultiply: WebGLUniformLocation | null;
  straight: WebGLUniformLocation | null;
  opaque: WebGLUniformLocation | null;
  flipY: WebGLUniformLocation | null;
  localRecords: WebGLUniformLocation | null;
  population: WebGLUniformLocation | null;
}

/** Backend specialization. All raw state changes are scoped by the native renderer SDK bridge. */
export class WebGl2SpatialRenderer {
  private readonly _samplers = new Map<number, WebGLSampler>();
  private readonly _geometries = new Map<Geometry3D, GlGeometry>();
  private readonly _layers = new Map<InstancedMesh3D, GlLayer>();
  private readonly _arrays = new Map<TextureArray3D, GlArray>();
  private readonly _programs = new Map<SpatialShader | null, GlProgram>();
  private readonly _masks = new Uint32Array(4);
  private readonly _textureSlots = new Int32Array([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
  private readonly _zero = new Float32Array(4);
  private readonly _one = new Float32Array([1, 1, 1, 1]);
  private _uniform: WebGLBuffer | null = null;
  private readonly _lights = new WebGl2LightAssignmentTexture({
    allocate: bytes => this._allocate(bytes),
    free: bytes => this._free(bytes),
    upload: bytes => this._backend.resourceAccounting.recordTextureUpload(bytes),
  });
  #sceneColor: WebGl2SceneColor | null = null;
  private _fallbackArray: WebGLTexture | null = null;
  private _composite: WebGLProgram | null = null;
  #compositeSize: WebGLUniformLocation | null = null;
  #emptyVao: WebGLVertexArrayObject | null = null;
  private _shadow: RenderTexture | null = null;
  private _weighted: MultiRenderTarget | null = null;
  #indexedBlend: OES_draw_buffers_indexed | null = null;
  private _maxVertexAttributes = 0;
  private _float32Filterable = false;
  private _initialized = false;
  private _ownedBytes = 0;

  public constructor(
    private readonly _backend: WebGl2Backend,
    private readonly _metrics: SpatialFrameMetrics,
    private readonly _forceTwoPass: boolean,
  ) {}

  public render(frame: SpatialFrame): void {
    const units = frame.layers.some(layer => layer.textures.deformationTextures !== undefined) ? 21 : 17;
    this._backend.withNativeState(gl => {
      this._initialize(gl);
      gl.bindBuffer(gl.UNIFORM_BUFFER, this._uniform);
      gl.bufferSubData(gl.UNIFORM_BUFFER, 0, frame.uniforms);
      gl.bindBufferBase(gl.UNIFORM_BUFFER, 0, this._uniform);
      this._backend.resourceAccounting.recordBufferUpload(sceneUniformBytes);
      this._metrics.uniformUploadedBytes += sceneUniformBytes;
      this._lights.sync(this._backend, frame.lights, this._metrics);

      for (const layer of frame.layers) {
        if (layer.mainCount === 0 && layer.shadowCount === 0) {
          continue;
        }

        this._geometry(layer.source.geometry);
        this._syncLayer(layer);

        if (layer.textures.textureArray != null) {
          this._array(layer.textures.textureArray);
        }

        this._program(layer.source.material.shader);

        for (let index = 0; index < layer.textures.textures.length; index++) {
          this._backend.bindTexture(layer.textures.textures[index]!, index);
        }
      }

      if (frame.uniforms[35]! > 0) {
        let shadowRecreated = false;

        if (this._shadow?.width !== frame.shadowMapSize) {
          this._shadow?.destroy();
          this._shadow = new RenderTexture(frame.shadowMapSize, frame.shadowMapSize, { depth: true });
          shadowRecreated = true;
        }

        if (frame.renderShadow || shadowRecreated) {
          const shadow = this._shadow;
          this._backend.passCoordinator.withChildPass(
            { target: shadow, view: null, load: 'load', clearColor: null, stencil: StencilAttachmentMode.None },
            () => {
              gl.viewport(0, 0, shadow.width, shadow.height);
              gl.disable(gl.SCISSOR_TEST);
              gl.depthMask(true);
              gl.colorMask(true, true, true, true);
              gl.clearDepth(1);
              gl.clearColor(0, 0, 0, 0);
              gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

              for (const run of frame.shadow) {
                this._draw(run, 'shadow', frame);
              }
            },
          );
        }
      }

      this._backend.passCoordinator.withChildPass(
        { target: frame.target, view: null, load: 'load', clearColor: null, stencil: StencilAttachmentMode.None },
        () => {
          this.#viewport(frame);

          if (frame.clear !== null) {
            gl.depthMask(true);
            gl.colorMask(true, true, true, true);
            gl.clearDepth(1);
            gl.clearColor(frame.clear[0]!, frame.clear[1]!, frame.clear[2]!, frame.clear[3]!);
            gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
          }

          for (const run of frame.opaque) {
            this._draw(run, 'opaque', frame);
          }

          if (frame.illumination === null && !frame.sceneColor) {
            this.#drawTransparent(frame);
          }
        },
      );

      if (frame.illumination !== null) {
        this.#captureIllumination(frame);
      } else if (!frame.sceneColor && (frame.wboit.length > 0 || frame.proceduralWeighted)) {
        this.#drawWeighted(frame);
      }

      this._backend.resolveRenderTarget(frame.target);
    }, units);

    if (frame.illumination !== null || frame.sceneColor) {
      frame.illumination?.compose(this._backend, frame.view, frame.target);

      if (frame.sceneColor) {
        this._backend.resolveRenderTarget(frame.target);
        this.#sceneColor ??= new frame.sceneColor.gl(
          this._backend,
          this._metrics,
          bytes => this._allocate(bytes),
          bytes => this._free(bytes),
          fragment => this._link(compositeVertex, fragment),
        );
        this._backend.withNativeState(gl => this.#sceneColor!.capture(gl, frame, this.#emptyVao!), units);
      }

      this._backend.withNativeState(() => {
        if (frame.transmission.length > 0 || frame.transparent.length > 0 || frame.procedural.length > 0) {
          this._backend.passCoordinator.withChildPass(
            { target: frame.target, view: null, load: 'load', clearColor: null, stencil: StencilAttachmentMode.None },
            () => {
              this.#viewport(frame);

              this.#drawTransparent(frame);
            },
          );
        }

        if (frame.wboit.length > 0 || frame.proceduralWeighted) {
          this.#drawWeighted(frame);
        }

        this._backend.resolveRenderTarget(frame.target);
      }, units);
    }
  }

  #drawTransparent(frame: SpatialFrame): void {
    for (const run of frame.transmission) {
      this._draw(run, 'opaque', frame);
    }

    for (const run of frame.transparent) {
      this._draw(run, 'transparent', frame);
    }

    if (frame.procedural.length > 0) {
      drawSpatialNodes(frame, this._backend, frame.target, false, this._metrics);
      this._backend.context.bindBufferBase(this._backend.context.UNIFORM_BUFFER, 0, this._uniform);
    }
  }

  #captureIllumination(frame: SpatialFrame): void {
    const gl = this._backend.context;
    const target = frame.illumination!.target;
    this._backend.passCoordinator.withChildPass(
      { target, view: null, load: 'load', clearColor: null, stencil: StencilAttachmentMode.None },
      () => {
        gl.disable(gl.SCISSOR_TEST);
        gl.depthMask(true);
        gl.colorMask(true, true, true, true);
        gl.clearDepth(1);
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
        this.#viewport(frame);

        for (const run of frame.opaque) {
          this._draw(run, 'capture', frame);
        }
      },
    );
    this._backend.resolveRenderTarget(target);
  }

  public disposeLayer(source: InstancedMesh3D): void {
    const resource = this._layers.get(source);

    if (resource === undefined) {
      return;
    }

    const gl = this._backend.context;
    gl.deleteTexture(resource.texture);
    gl.deleteBuffer(resource.mainOrder);
    gl.deleteBuffer(resource.shadowOrder);
    this._free(resource.bytes);
    this._layers.delete(source);
  }

  public reset(): void {
    for (const source of this._layers.keys()) {
      this.disposeLayer(source);
    }

    for (const source of this._geometries.keys()) {
      this._disposeGeometry(source);
    }

    for (const source of this._arrays.keys()) {
      this._disposeArray(source);
    }

    const gl = this._backend.context;

    for (const shader of this._programs.keys()) {
      this._disposeShader(shader);
    }

    for (const sampler of this._samplers.values()) {
      gl.deleteSampler(sampler);
    }

    this._samplers.clear();

    if (this._uniform !== null) {
      gl.deleteBuffer(this._uniform);
    }

    if (this._fallbackArray !== null) {
      gl.deleteTexture(this._fallbackArray);
    }

    if (this.#emptyVao !== null) {
      gl.deleteVertexArray(this.#emptyVao);
    }

    if (this._composite !== null) {
      gl.deleteProgram(this._composite);
    }

    this.#sceneColor?.destroy();
    this.#sceneColor = null;
    this._lights.reset(gl);
    this._uniform = this._fallbackArray = this.#emptyVao = this._composite = null;
    this._shadow?.destroy();
    this._weighted?.destroy();
    this._shadow = this._weighted = null;

    if (this._ownedBytes > 0) {
      this._free(this._ownedBytes);
    }

    this._initialized = false;
  }

  private _initialize(gl: WebGL2RenderingContext): void {
    if (this._initialized) {
      return;
    }

    if (gl.getParameter(gl.MAX_VERTEX_TEXTURE_IMAGE_UNITS) < 1 || gl.getParameter(gl.MAX_COMBINED_TEXTURE_IMAGE_UNITS) < 17) {
      throw new Error('Spatial rendering requires a vertex texture unit and seventeen combined texture units.');
    }

    try {
      this._maxVertexAttributes = gl.getParameter(gl.MAX_VERTEX_ATTRIBS) as number;
      this._float32Filterable = this._backend.getColorFormatCapabilities(TextureFormat.Rgba32F).filterable;
      this.#indexedBlend = this._forceTwoPass ? null : (gl.getExtension('OES_draw_buffers_indexed') as OES_draw_buffers_indexed | null);
      this._uniform = this._require(gl.createBuffer());
      gl.bindBuffer(gl.UNIFORM_BUFFER, this._uniform);
      gl.bufferData(gl.UNIFORM_BUFFER, sceneUniformBytes, gl.DYNAMIC_DRAW);
      this._allocate(sceneUniformBytes);
      this.#emptyVao = this._require(gl.createVertexArray());
      this._fallbackArray = this._require(gl.createTexture());
      this._backend.bindTexture(null, 14);
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, this._fallbackArray);
      gl.texImage3D(gl.TEXTURE_2D_ARRAY, 0, gl.RGBA8, 1, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([255, 255, 255, 255]));
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      this._allocate(4);
      this._backend.resourceAccounting.recordTextureUpload(4);
      this._metrics.textureUploadedBytes += 4;
      this._composite = this._link(compositeVertex, compositeFragment);
      gl.useProgram(this._composite);
      gl.uniform1i(gl.getUniformLocation(this._composite, 'u_accumTex'), 0);
      gl.uniform1i(gl.getUniformLocation(this._composite, 'u_revealTex'), 1);
      this.#compositeSize = gl.getUniformLocation(this._composite, 'u_inverseSize');
      this._initialized = true;
    } catch (error) {
      this.reset();

      throw error;
    }
  }

  private _geometry(source: Geometry3D): GlGeometry {
    const gl = this._backend.context;
    let resource = this._geometries.get(source);

    if (resource === undefined) {
      resource = {
        vertex: this._require(gl.createBuffer()),
        index: this._require(gl.createBuffer()),
        vao: this._require(gl.createVertexArray()),
        version: -1,
        bytes: 0,
        vertexBytes: 0,
        indexBytes: 0,
        release: source._isImmutable ? () => undefined : source.onDestroy.subscribe(() => this._disposeGeometry(source)),
      };
      this._geometries.set(source, resource);
    }

    if (resource.version !== source.version) {
      const vertices = source._rawVertices;
      const indices = source._rawIndices;
      gl.bindVertexArray(resource.vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, resource.vertex);

      if (resource.version < 0 || resource.vertexBytes !== vertices.byteLength) {
        gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.DYNAMIC_DRAW);
        resource.vertexBytes = vertices.byteLength;
      } else {
        gl.bufferSubData(gl.ARRAY_BUFFER, 0, vertices);
      }

      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, resource.index);

      if (resource.version < 0 || resource.indexBytes !== indices.byteLength) {
        gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.DYNAMIC_DRAW);
        resource.indexBytes = indices.byteLength;
      } else {
        gl.bufferSubData(gl.ELEMENT_ARRAY_BUFFER, 0, indices);
      }

      const stride = source.stride;

      for (let location = 0; location < 4; location++) {
        const size = vertexComponents[location]!;
        const offset = vertexOffsets[location]!;
        gl.enableVertexAttribArray(location);
        gl.vertexAttribPointer(location, size, gl.FLOAT, false, stride, offset);
      }

      for (const attribute of source.attributes) {
        if (attribute.location >= this._maxVertexAttributes) {
          throw new RangeError('Spatial vertex attribute exceeds the device limit.');
        }

        gl.enableVertexAttribArray(attribute.location);
        gl.vertexAttribPointer(attribute.location, attribute.components, gl.FLOAT, false, stride, attribute.offset);
      }

      const bytes = vertices.byteLength + indices.byteLength;
      this._free(resource.bytes);
      this._allocate(bytes);
      resource.bytes = bytes;
      resource.version = source.version;
      this._backend.resourceAccounting.recordBufferUpload(bytes);
      this._metrics.geometryUploadedBytes += bytes;
    }

    return resource;
  }

  private _syncLayer(prepared: PreparedLayer): GlLayer {
    const gl = this._backend.context;
    const source = prepared.source;
    const data = source._records;
    const version = source.recordVersion;
    const capacity = Math.max(instancesPerRow, Math.ceil(source.capacity / instancesPerRow) * instancesPerRow);

    if (instanceTextureWidth > this._backend.maxTextureSize || capacity / instancesPerRow > this._backend.maxTextureSize) {
      throw new RangeError('Instance population exceeds WebGL2 persistent texture capacity.');
    }

    let resource = this._layers.get(source);

    if (resource === undefined) {
      resource = {
        texture: this._require(gl.createTexture()),
        mainOrder: this._require(gl.createBuffer()),
        shadowOrder: this._require(gl.createBuffer()),
        capacity: 0,
        orderCapacity: 0,
        mainVersion: -1,
        shadowVersion: -1,
        dataVersion: -1,
        appearanceVersion: -1,
        consumptionVersion: -1,
        bytes: 0,
      };
      this._layers.set(source, resource);
    }

    this._backend.bindTexture(null, 15);
    gl.bindTexture(gl.TEXTURE_2D, resource.texture);

    if (resource.capacity < capacity) {
      const bytes = capacity * instanceBytes;
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, instanceTextureWidth, capacity / instancesPerRow, 0, gl.RGBA, gl.FLOAT, null);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      this._free(resource.capacity * instanceBytes);
      this._allocate(bytes);
      resource.bytes += bytes - resource.capacity * instanceBytes;
      resource.capacity = capacity;
      resource.dataVersion = -1;
    }

    if (resource.dataVersion !== version) {
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      const full =
        resource.dataVersion < 0 || resource.consumptionVersion !== source.dirtyTracker.consumptionVersion || !source.dirtyTracker.hasDirty;
      const transformsOnly = !full && resource.appearanceVersion === source.appearanceVersion;

      if (full) {
        source.dirtyTracker.clear();
        this._uploadInstanceRange(data, 0, source.count);
      } else {
        for (;;) {
          const dirty = source.dirtyTracker.consumeNext(source.count, 32);

          if (dirty.count === 0) {
            break;
          }

          for (let index = 0; index < dirty.count; index++) {
            const range = dirty.ranges[index]!;
            this._uploadInstanceRange(data, range.start, range.count, transformsOnly && range.count === 1);
          }
        }
      }

      resource.dataVersion = version;
      resource.appearanceVersion = source.appearanceVersion;
      resource.consumptionVersion = source.dirtyTracker.consumptionVersion;
    }

    const orderCapacity = Math.max(64, prepared.mainCount, prepared.shadowCount);

    if (resource.orderCapacity < orderCapacity) {
      const next = Math.max(orderCapacity, resource.orderCapacity * 2);
      gl.bindBuffer(gl.ARRAY_BUFFER, resource.mainOrder);
      gl.bufferData(gl.ARRAY_BUFFER, next * 4, gl.DYNAMIC_DRAW);
      gl.bindBuffer(gl.ARRAY_BUFFER, resource.shadowOrder);
      gl.bufferData(gl.ARRAY_BUFFER, next * 4, gl.DYNAMIC_DRAW);
      this._free(resource.orderCapacity * 8);
      this._allocate(next * 8);
      resource.bytes += (next - resource.orderCapacity) * 8;
      resource.orderCapacity = next;
      resource.mainVersion = resource.shadowVersion = -1;
    }

    if (resource.mainVersion !== prepared.mainVersion) {
      this._uploadOrder(resource.mainOrder, prepared.mainOrder, prepared.mainCount);
      resource.mainVersion = prepared.mainVersion;
    }

    // With shadows disabled the CPU selection keeps its version but supplies no
    // indices. A grown buffer must stay invalid until those indices are uploaded.
    if (prepared.shadowCount > 0 && resource.shadowVersion !== prepared.shadowVersion) {
      this._uploadOrder(resource.shadowOrder, prepared.shadowOrder, prepared.shadowCount);
      resource.shadowVersion = prepared.shadowVersion;
    }

    return resource;
  }

  private _uploadInstanceRange(data: Float32Array, start: number, count: number, transformOnly = false): void {
    if (count === 0) {
      return;
    }

    if (transformOnly) {
      this._uploadInstanceRectangle(data, start, 1, 1, 3);

      return;
    }

    let cursor = start;
    let remaining = count;
    const column = start % instancesPerRow;

    if (column !== 0) {
      const head = Math.min(instancesPerRow - column, remaining);
      this._uploadInstanceRectangle(data, cursor, head, 1);
      cursor += head;
      remaining -= head;
    }

    const rows = Math.floor(remaining / instancesPerRow);

    if (rows > 0) {
      this._uploadInstanceRectangle(data, cursor, instancesPerRow, rows);
      const uploaded = rows * instancesPerRow;
      cursor += uploaded;
      remaining -= uploaded;
    }

    if (remaining > 0) {
      this._uploadInstanceRectangle(data, cursor, remaining, 1);
    }
  }

  private _uploadInstanceRectangle(data: Float32Array, start: number, width: number, rows: number, texels = 6): void {
    const gl = this._backend.context;
    const bytes = width * rows * texels * 16;
    gl.texSubImage2D(
      gl.TEXTURE_2D,
      0,
      (start % instancesPerRow) * 6,
      Math.floor(start / instancesPerRow),
      width * texels,
      rows,
      gl.RGBA,
      gl.FLOAT,
      data,
      start * instanceFloats,
    );
    this._backend.resourceAccounting.recordTextureUpload(bytes);
    this._metrics.instanceUploadedBytes += bytes;
    this._metrics.dirtyUploadRanges++;
  }

  private _uploadOrder(buffer: WebGLBuffer, data: Uint32Array, count: number): void {
    if (count === 0) {
      return;
    }

    const gl = this._backend.context;
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, data, 0, count);
    const bytes = count * 4;
    this._backend.resourceAccounting.recordBufferUpload(bytes);
    this._metrics.orderUploadedBytes += bytes;
  }

  private _array(source: TextureArray3D): GlArray {
    const gl = this._backend.context;
    let resource = this._arrays.get(source);

    if (resource === undefined) {
      if (
        source.width > this._backend.maxTextureSize ||
        source.height > this._backend.maxTextureSize ||
        source.layers.length > gl.getParameter(gl.MAX_ARRAY_TEXTURE_LAYERS)
      ) {
        throw new RangeError('TextureArray3D exceeds the native adapter limits.');
      }

      resource = {
        texture: this._require(gl.createTexture()),
        version: -1,
        bytes: source.width * source.height * source.layers.length * 4,
        release: source.onDestroy.subscribe(() => this._disposeArray(source)),
      };
      this._arrays.set(source, resource);
      this._allocate(resource.bytes);
      this._backend.bindTexture(null, 14);
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, resource.texture);
      gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, gl.RGBA8, source.width, source.height, source.layers.length);
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, source.nearest ? gl.NEAREST : gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, source.nearest ? gl.NEAREST : gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    }

    if (resource.version !== source.version) {
      this._backend.bindTexture(null, 14);
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, resource.texture);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);

      for (let layer = 0; layer < source.layers.length; layer++) {
        gl.texSubImage3D(
          gl.TEXTURE_2D_ARRAY,
          0,
          0,
          0,
          layer,
          source.width,
          source.height,
          1,
          gl.RGBA,
          gl.UNSIGNED_BYTE,
          source.layers[layer]!,
        );
      }

      resource.version = source.version;
      this._backend.resourceAccounting.recordTextureUpload(resource.bytes);
      this._metrics.textureUploadedBytes += resource.bytes;
    }

    return resource;
  }

  private _program(shader: SpatialShader | null): GlProgram {
    let resource = this._programs.get(shader);

    if (resource !== undefined) {
      return resource;
    }

    const gl = this._backend.context;
    const program = this._link(
      shader?.vertexSource ?? spatialShaderSources.vertex,
      shader?.fragmentSource ?? spatialShaderSources.fragment,
    );
    gl.useProgram(program);
    const block = gl.getUniformBlockIndex(program, 'SpatialSceneUniforms');

    if (block !== gl.INVALID_INDEX) {
      gl.uniformBlockBinding(program, block, 0);
    }

    const uniform = (name: string): WebGLUniformLocation | null => gl.getUniformLocation(program, `u_${name}`);
    gl.uniform1iv(uniform('textures[0]'), this._textureSlots);
    gl.uniform1iv(uniform('deformation[0]'), [18, 19, 20]);
    gl.uniform1i(uniform('shadowMap'), 12);
    gl.uniform1i(uniform('opaqueDepth'), 13);
    gl.uniform1i(uniform('texArray'), 14);
    gl.uniform1i(uniform('instanceTex'), 15);
    gl.uniform1i(uniform('instanceTexWidth'), instanceTextureWidth);
    gl.uniform1i(uniform('spatialLights'), webGl2LightAssignmentUnit);
    resource = {
      program,
      release: shader?.onDestroy.subscribe(() => this._disposeShader(shader)) ?? null,
      mode: uniform('renderMode'),
      shadow: uniform('shadowPass'),
      array: uniform('textureArray'),
      premultiply: uniform('premultiplyMask'),
      straight: uniform('straightMask'),
      opaque: uniform('opaqueMask'),
      flipY: uniform('flipYMask'),
      localRecords: uniform('localRecords'),
      population: uniform('population'),
    };
    this._programs.set(shader, resource);
    this._metrics.cachedShaders++;

    return resource;
  }

  private _draw(run: SpatialDrawRun, mode: DrawMode, frame: SpatialFrame): void {
    const gl = this._backend.context;
    const source = run.layer.source;
    const geometry = this._geometries.get(source.geometry)!;
    const layer = this._layers.get(source)!;
    const shader = source.material.shader;
    const program = mode === 'capture' ? this._program(spatialCaptureShader(frame.illumination!, shader)) : this._programs.get(shader)!;
    const textures = run.layer.textures;
    gl.useProgram(program.program);
    gl.bindBufferBase(gl.UNIFORM_BUFFER, 0, this._uniform);
    gl.uniform1i(program.mode, drawModeIndex[mode]);
    gl.uniform1i(program.shadow, mode === 'shadow' ? 1 : 0);
    const useArray = textures.textureArray != null;
    gl.uniform1i(program.array, useArray ? 1 : 0);
    samplingMasks(this._backend, textures, this._masks);
    gl.uniform1i(program.premultiply, this._masks[0]!);
    gl.uniform1i(program.straight, this._masks[1]!);
    gl.uniform1i(program.opaque, this._masks[2]!);
    gl.uniform1i(program.flipY, this._masks[3]!);
    const population = source._population;
    gl.uniform1i(program.localRecords, population === null ? 0 : 1);

    if (population !== null) {
      gl.uniform4fv(program.population, population);
    }

    this._bindTextures(textures);

    this._backend.bindTexture(mode !== 'shadow' && frame.uniforms[35]! > 0 ? this._shadow!.depthTexture : Texture.white, 12);
    this._backend.bindTexture(mode === 'wboit' ? frame.target.depthTexture : Texture.white, 13);
    this._backend.bindTexture(null, 14);
    const array = useArray ? this._arrays.get(textures.textureArray)!.texture : this._fallbackArray;
    const optical = frame.sceneColor !== null && mode !== 'shadow' && source.material.needsSceneColor;
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, optical ? this.#sceneColor!.texture : array);
    this._backend.bindTexture(null, 15);
    gl.bindTexture(gl.TEXTURE_2D, layer.texture);
    this._lights.bind(this._backend);
    gl.bindVertexArray(geometry.vao);

    this.#attributeDefaults(source.geometry, source.material.shader);

    gl.bindBuffer(gl.ARRAY_BUFFER, mode === 'shadow' ? layer.shadowOrder : layer.mainOrder);
    gl.enableVertexAttribArray(4);
    gl.vertexAttribIPointer(4, 1, gl.UNSIGNED_INT, 4, run.first * 4);
    gl.vertexAttribDivisor(4, 1);

    if (source.cullMode === 'none') {
      gl.disable(gl.CULL_FACE);
    } else {
      gl.enable(gl.CULL_FACE);
      gl.cullFace(source.cullMode === 'front' ? gl.FRONT : gl.BACK);
    }

    gl.frontFace(run.reflected ? gl.CW : gl.CCW);

    if (mode === 'wboit') {
      gl.disable(gl.DEPTH_TEST);
      gl.depthMask(false);
    } else {
      gl.enable(gl.DEPTH_TEST);
      gl.depthFunc(gl.LEQUAL);
      gl.depthMask(mode !== 'transparent');

      if (mode === 'transparent') {
        gl.enable(gl.BLEND);
        gl.blendEquation(gl.FUNC_ADD);
        gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      } else {
        gl.disable(gl.BLEND);
      }
    }

    gl.colorMask(mode !== 'shadow', mode !== 'shadow', mode !== 'shadow', mode !== 'shadow');
    gl.drawElementsInstanced(
      gl.TRIANGLES,
      source.geometry.indexCount,
      source.geometry._rawIndices instanceof Uint32Array ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT,
      0,
      run.count,
    );
    accountDraw(this._metrics, mode);
    this._backend.stats.drawCalls++;

    this.#restoreSamplers(textures);
  }

  private _bindTextures(textures: SpatialTextureBindingSet): void {
    const gl = this._backend.context;

    // Unit 17 is scratch space for Core render-target synchronization.
    const vertex = textures.deformationTextures;

    if (vertex) {
      for (let index = 0; index < 3; index++) {
        this._backend.bindTexture(vertex[index]!, 18 + index);
      }
    }

    for (let index = 0; index < 12; index++) {
      const texture = textures.textures[index] ?? Texture.white;
      this._backend.bindTexture(texture, index);
      const options = textures.samplers?.[index];

      if (options != null) {
        const nonfilterable =
          !this._float32Filterable &&
          (texture instanceof DataTexture || texture instanceof RenderTexture) &&
          (texture.format === TextureFormat.R32F || texture.format === TextureFormat.Rgba32F);
        const key = spatialSamplerKey(options, nonfilterable);
        let sampler = this._samplers.get(key);

        if (sampler === undefined) {
          sampler = this._require(gl.createSampler());
          gl.samplerParameteri(sampler, gl.TEXTURE_MIN_FILTER, options.minFilter);
          gl.samplerParameteri(sampler, gl.TEXTURE_MAG_FILTER, options.magFilter);
          gl.samplerParameteri(sampler, gl.TEXTURE_WRAP_S, options.wrapS);
          gl.samplerParameteri(sampler, gl.TEXTURE_WRAP_T, options.wrapT);
          this._samplers.set(key, sampler);
        }

        gl.bindSampler(index, sampler);
      }
    }
  }

  #attributeDefaults(geometry: Geometry3D, shader: SpatialShader | null): void {
    const gl = this._backend.context;

    for (const attribute of shader?.attributes ?? []) {
      if (!geometry.attributes.some(value => value.location === attribute.location)) {
        const values = attribute.defaultValue;
        gl.vertexAttrib4f(attribute.location, values?.[0] ?? 0, values?.[1] ?? 0, values?.[2] ?? 0, values?.[3] ?? 0);
      }
    }
  }

  #restoreSamplers(textures: SpatialTextureBindingSet): void {
    if (textures.samplers !== undefined) {
      for (let index = 0; index < textures.samplers.length; index++) {
        if (textures.samplers[index] != null) {
          this._backend.unbindMaterialSampler(index);
        }
      }
    }
  }

  #drawWeighted(frame: SpatialFrame): void {
    const gl = this._backend.context;

    if (this._weighted === null) {
      this._weighted = new MultiRenderTarget(frame.target.width, frame.target.height, {
        formats: [TextureFormat.Rgba16F, TextureFormat.Rgba8],
      });
    } else if (this._weighted.width !== frame.target.width || this._weighted.height !== frame.target.height) {
      this._weighted.resize(frame.target.width, frame.target.height);
    }

    const weighted = this._weighted;
    this._metrics.weightedExecution = this.#indexedBlend === null ? 'two-pass' : 'mrt';
    this._backend.passCoordinator.withChildPass(
      { target: weighted, view: null, load: 'load', clearColor: null, stencil: StencilAttachmentMode.None },
      () => {
        this.#viewport(frame);
        gl.colorMask(true, true, true, true);
        gl.clearBufferfv(gl.COLOR, 0, this._zero);
        gl.clearBufferfv(gl.COLOR, 1, this._one);
        gl.enable(gl.BLEND);
        const indexed = this.#indexedBlend;

        if (indexed !== null) {
          indexed.enableiOES(gl.BLEND, 0);
          indexed.enableiOES(gl.BLEND, 1);
          indexed.blendEquationSeparateiOES(0, gl.FUNC_ADD, gl.FUNC_ADD);
          indexed.blendEquationSeparateiOES(1, gl.FUNC_ADD, gl.FUNC_ADD);
          indexed.blendFuncSeparateiOES(0, gl.ONE, gl.ONE, gl.ONE, gl.ONE);
          indexed.blendFuncSeparateiOES(1, gl.ZERO, gl.ONE_MINUS_SRC_COLOR, gl.ZERO, gl.ONE_MINUS_SRC_ALPHA);

          try {
            for (const run of frame.wboit) {
              this._draw(run, 'wboit', frame);
            }

            drawSpatialNodes(frame, this._backend, weighted, true, this._metrics);
            gl.bindBufferBase(gl.UNIFORM_BUFFER, 0, this._uniform);
          } finally {
            indexed.disableiOES(gl.BLEND, 0);
            indexed.disableiOES(gl.BLEND, 1);
            gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
          }
        } else {
          try {
            gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.NONE]);
            gl.blendEquation(gl.FUNC_ADD);
            gl.blendFunc(gl.ONE, gl.ONE);

            for (const run of frame.wboit) {
              this._draw(run, 'wboit', frame);
            }

            drawSpatialNodes(frame, this._backend, weighted, true, this._metrics);
            gl.bindBufferBase(gl.UNIFORM_BUFFER, 0, this._uniform);

            gl.drawBuffers([gl.NONE, gl.COLOR_ATTACHMENT1]);
            gl.blendFunc(gl.ZERO, gl.ONE_MINUS_SRC_COLOR);

            for (const run of frame.wboit) {
              this._draw(run, 'wboit', frame);
            }

            drawSpatialNodes(frame, this._backend, weighted, true, this._metrics);
            gl.bindBufferBase(gl.UNIFORM_BUFFER, 0, this._uniform);
          } finally {
            gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]);
          }
        }
      },
    );
    this._backend.passCoordinator.withChildPass(
      { target: frame.target, view: null, load: 'load', clearColor: null, stencil: StencilAttachmentMode.None },
      () => {
        this.#viewport(frame);
        gl.useProgram(this._composite);
        gl.bindVertexArray(this.#emptyVao);
        gl.disable(gl.DEPTH_TEST);
        gl.depthMask(false);
        gl.disable(gl.CULL_FACE);
        gl.colorMask(true, true, true, true);
        gl.enable(gl.BLEND);
        gl.blendEquation(gl.FUNC_ADD);
        gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        this._backend.bindTexture(weighted.attachment(0), 0);
        this._backend.bindTexture(weighted.attachment(1), 1);
        gl.uniform2f(this.#compositeSize, 1 / frame.target.width, 1 / frame.target.height);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        this._metrics.drawCalls++;
        this._metrics.wboitCompositeDraws++;
        this._backend.stats.drawCalls++;
      },
    );
  }

  #viewport(frame: SpatialFrame): void {
    const gl = this._backend.context;
    const viewport = frame.viewport;
    const y = frame.target.height - viewport.y - viewport.height;
    gl.viewport(viewport.x, y, viewport.width, viewport.height);
    gl.enable(gl.SCISSOR_TEST);
    gl.scissor(viewport.x, y, viewport.width, viewport.height);
  }

  private _link(vertex: string, fragment: string): WebGLProgram {
    const gl = this._backend.context;
    const program = this._require(gl.createProgram());
    const vertexShader = this._require(gl.createShader(gl.VERTEX_SHADER));
    const fragmentShader = this._require(gl.createShader(gl.FRAGMENT_SHADER));

    try {
      gl.shaderSource(vertexShader, vertex);
      gl.compileShader(vertexShader);
      gl.shaderSource(fragmentShader, fragment);
      gl.compileShader(fragmentShader);

      if (gl.getShaderParameter(vertexShader, gl.COMPILE_STATUS) !== true) {
        throw new Error(`Spatial vertex shader: ${gl.getShaderInfoLog(vertexShader) ?? 'unknown error'}`);
      }

      if (gl.getShaderParameter(fragmentShader, gl.COMPILE_STATUS) !== true) {
        throw new Error(`Spatial fragment shader: ${gl.getShaderInfoLog(fragmentShader) ?? 'unknown error'}`);
      }

      gl.attachShader(program, vertexShader);
      gl.attachShader(program, fragmentShader);
      gl.linkProgram(program);

      if (gl.getProgramParameter(program, gl.LINK_STATUS) !== true) {
        throw new Error(`Spatial shader link: ${gl.getProgramInfoLog(program) ?? 'unknown error'}`);
      }

      return program;
    } catch (error) {
      gl.deleteProgram(program);

      throw error;
    } finally {
      gl.deleteShader(vertexShader);
      gl.deleteShader(fragmentShader);
    }
  }

  private _disposeShader(shader: SpatialShader | null): void {
    const resource = this._programs.get(shader);

    if (resource === undefined) {
      return;
    }

    resource.release?.();
    this._backend.context.deleteProgram(resource.program);
    this._programs.delete(shader);
    this._metrics.cachedShaders--;
  }

  private _disposeGeometry(source: Geometry3D): void {
    const resource = this._geometries.get(source);

    if (resource === undefined) {
      return;
    }

    resource.release();
    const gl = this._backend.context;
    gl.deleteBuffer(resource.vertex);
    gl.deleteBuffer(resource.index);
    gl.deleteVertexArray(resource.vao);
    this._free(resource.bytes);
    this._geometries.delete(source);
  }

  private _disposeArray(source: TextureArray3D): void {
    const resource = this._arrays.get(source);

    if (resource === undefined) {
      return;
    }

    resource.release();
    this._backend.context.deleteTexture(resource.texture);
    this._free(resource.bytes);
    this._arrays.delete(source);
  }

  private _allocate(bytes: number): void {
    this._backend.resourceAccounting.allocate(bytes);
    this._ownedBytes += bytes;
    this._metrics.gpuMemoryBytes += bytes;
  }

  private _free(bytes: number): void {
    if (bytes > 0) {
      this._backend.resourceAccounting.free(bytes);
      this._ownedBytes -= bytes;
      this._metrics.gpuMemoryBytes -= bytes;
    }
  }

  private _require<T>(resource: T | null): T {
    if (resource === null) {
      throw new Error('Unable to allocate a native spatial WebGL2 resource.');
    }

    return resource;
  }
}
