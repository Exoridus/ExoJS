import { IndexElementTypes, RenderingPrimitives, ShaderPrimitives } from '#rendering/types';
import type { WebGl2ShaderAttribute } from '#rendering/webgl2/WebGl2ShaderAttribute';

import type { WebGl2RenderBuffer } from './WebGl2RenderBuffer';

interface VaoAttribute {
  readonly buffer: WebGl2RenderBuffer;
  readonly location: number;
  readonly size: number;
  readonly type: number;
  readonly normalized: boolean;
  readonly stride: number;
  readonly start: number;
  /**
   * When true, the attribute is bound via `vertexAttribIPointer` so the
   * shader receives the raw integer value (not normalised, not converted
   * to float). Used for `uint`/`ivec`-typed shader inputs such as a
   * batched-sprite texture-slot index.
   */
  readonly integer: boolean;
  /**
   * Vertex-attribute divisor passed to `gl.vertexAttribDivisor`. Zero
   * means per-vertex (the default). One means per-instance - the
   * attribute advances once per drawArraysInstanced / drawElementsInstanced
   * instance instead of once per vertex.
   */
  readonly divisor: number;
}

/** Supplies the WebGL2 operations used to bind and release a vertex array object during rendering. */
export interface WebGl2VertexArrayObjectRuntime {
  bind(vao: WebGl2VertexArrayObject): void;
  unbind(vao: WebGl2VertexArrayObject): void;
  draw(vao: WebGl2VertexArrayObject, size: number, start: number, type: RenderingPrimitives): void;
  /**
   * Instanced draw - `count` vertices/indices replicated `instanceCount`
   * times. Per-vertex attributes (divisor 0) are shared across instances;
   * per-instance attributes (divisor 1) advance once per instance.
   * Optional: runtimes that don't drive instanced rendering can omit this
   * and the VAO's `drawInstanced()` then no-ops via the optional-chain.
   */
  drawInstanced?(vao: WebGl2VertexArrayObject, count: number, start: number, instanceCount: number, type: RenderingPrimitives): void;
  destroy(vao: WebGl2VertexArrayObject): void;
}

/**
 * Backend-agnostic vertex-array layout: the attributes (buffer, location,
 * component size, type, stride and start) plus the optional element buffer a
 * draw reads, with a version that changes whenever the layout does so a
 * runtime can re-specify GL pointers only then.
 *
 * The runtime owns the native VAO; `destroy()` delegates to it and drops the
 * local references. The referenced attribute buffers belong to their creators
 * and are never destroyed transitively, and the `attributes` array is kept as
 * the descriptor the runtime reads.
 * @advanced
 */
export class WebGl2VertexArrayObject {
  private readonly _attributes: VaoAttribute[] = [];
  private _indexBuffer: WebGl2RenderBuffer | null = null;
  private _indexType: IndexElementTypes = IndexElementTypes.UnsignedShort;
  private _drawMode: RenderingPrimitives;
  private _runtime: WebGl2VertexArrayObjectRuntime | null = null;
  private _version = 0;

  public constructor(drawMode: RenderingPrimitives = RenderingPrimitives.Triangles) {
    this._drawMode = drawMode;
  }

  public get attributes(): readonly VaoAttribute[] {
    return this._attributes;
  }

  public get indexBuffer(): WebGl2RenderBuffer | null {
    return this._indexBuffer;
  }

  /** GLenum element type of {@link indexBuffer}'s contents (`gl.drawElements`'s `type` argument). */
  public get indexType(): IndexElementTypes {
    return this._indexType;
  }

  public get drawMode(): RenderingPrimitives {
    return this._drawMode;
  }

  public get version(): number {
    return this._version;
  }

  public connect(runtime: WebGl2VertexArrayObjectRuntime): this {
    this._runtime = runtime;

    return this;
  }

  public disconnect(): this {
    this._runtime = null;

    return this;
  }

  public bind(): this {
    this._runtime?.bind(this);

    return this;
  }

  public unbind(): this {
    this._runtime?.unbind(this);

    return this;
  }

  public addAttribute(
    buffer: WebGl2RenderBuffer,
    attribute: WebGl2ShaderAttribute,
    type: number = ShaderPrimitives.Float,
    normalized = false,
    stride = 0,
    start = 0,
    integer = false,
    divisor = 0,
  ): this {
    const { location, size } = attribute;

    this._attributes.push({ buffer, location, size, type, normalized, stride, start, integer, divisor });
    this._version++;

    return this;
  }

  public addIndex(buffer: WebGl2RenderBuffer, type: IndexElementTypes = IndexElementTypes.UnsignedShort): this {
    this._indexBuffer = buffer;
    this._indexType = type;
    this._version++;

    return this;
  }

  /**
   * Retarget the element type {@link draw} reports for the already-bound index
   * buffer.
   *
   * Deliberately does NOT bump {@link version}: the type is read at draw time,
   * not baked into the VAO's attribute state, so treating it as a layout change
   * would make a shared dynamic VAO re-specify every attribute pointer on every
   * draw whose index width differs from the last one.
   */
  public setIndexType(type: IndexElementTypes): this {
    this._indexType = type;

    return this;
  }

  public clear(): this {
    this._attributes.length = 0;
    this._indexBuffer = null;
    this._indexType = IndexElementTypes.UnsignedShort;
    this._version++;

    return this;
  }

  /**
   * Draw the VAO's current range.
   *
   * With an index buffer bound, `size` is an index count and `start` is a BYTE
   * offset into that element buffer (`gl.drawElements`). Without one, `size` is
   * a vertex count and `start` is a vertex index (`gl.drawArrays`).
   */
  public draw(size: number, start: number, type: RenderingPrimitives = this._drawMode): this {
    // Buffer uploads can replace the active VAO's element binding between draws.
    this._indexBuffer?.bind();
    this._runtime?.draw(this, size, start, type);

    return this;
  }

  public drawInstanced(count: number, start: number, instanceCount: number, type: RenderingPrimitives = this._drawMode): this {
    this._indexBuffer?.bind();
    this._runtime?.drawInstanced?.(this, count, start, instanceCount, type);

    return this;
  }

  public destroy(): void {
    this._runtime?.destroy(this);
    this._runtime = null;
    this._indexBuffer = null;
  }
}
