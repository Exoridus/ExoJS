import { WebGl2ShaderUniform } from '#rendering/webgl2/WebGl2ShaderUniform';

import { webGl2PrimitiveArrayConstructors, webGl2PrimitiveComponentCountMapping } from './shaderMappings';

/**
 * Reflection metadata and an owned GPU buffer for one active GLSL uniform block.
 * Uniform views share the block's CPU buffer, which {@link upload} sends to the GPU.
 * @advanced
 */
export class WebGl2ShaderBlock {
  public readonly index: number;
  public readonly name: string;
  public readonly binding: number;
  public readonly dataSize: number;

  private readonly _context: WebGL2RenderingContext;
  private readonly _program: WebGLProgram;
  private readonly _blockData: ArrayBuffer;
  private _uniformBuffer: WebGLBuffer | null;
  private readonly _uniforms: Map<string, WebGl2ShaderUniform> = new Map<string, WebGl2ShaderUniform>();
  private readonly _leafUniforms: Map<string, WebGl2ShaderUniform | null> = new Map<string, WebGl2ShaderUniform | null>();

  public constructor(gl: WebGL2RenderingContext, program: WebGLProgram, index: number) {
    this._context = gl;
    this._program = program;
    this.index = index;
    this.name = gl.getActiveUniformBlockName(program, index) || '';
    this.binding = gl.getActiveUniformBlockParameter(program, index, gl.UNIFORM_BLOCK_BINDING);
    this.dataSize = gl.getActiveUniformBlockParameter(program, index, gl.UNIFORM_BLOCK_DATA_SIZE);
    this._uniformBuffer = gl.createBuffer();
    this._blockData = new ArrayBuffer(this.dataSize);

    this._extractUniforms();

    gl.bindBuffer(gl.UNIFORM_BUFFER, this._uniformBuffer);
    gl.bufferData(gl.UNIFORM_BUFFER, this._blockData, gl.DYNAMIC_DRAW);
    gl.bindBufferBase(gl.UNIFORM_BUFFER, this.binding, this._uniformBuffer);
    gl.uniformBlockBinding(this._program, this.index, this.binding);
  }

  /**
   * Look up an active member by its full GLSL name (`uLight.color`) or, when unique within the block,
   * by its property name (`color`). A property name shared by several struct members throws; use the full name.
   */
  public getUniform(name: string): WebGl2ShaderUniform {
    const uniform = this._uniforms.get(name) ?? this._leafUniforms.get(name);

    if (uniform === undefined) {
      throw new Error(`Uniform "${name}" is not available.`);
    }

    if (uniform === null) {
      throw new Error(`Uniform "${name}" is ambiguous in block "${this.name}"; address it by its full name.`);
    }

    return uniform;
  }

  public upload(): void {
    const gl = this._context;

    gl.bindBuffer(gl.UNIFORM_BUFFER, this._uniformBuffer);
    gl.bufferSubData(gl.UNIFORM_BUFFER, 0, this._blockData);
    // Native extension passes and other reflected blocks may replace the same
    // indexed binding. Uploading the generic target alone does not restore it.
    gl.bindBufferBase(gl.UNIFORM_BUFFER, this.binding, this._uniformBuffer);
  }

  public destroy(): void {
    if (this._uniformBuffer !== null) {
      this._context.deleteBuffer(this._uniformBuffer);
      this._uniformBuffer = null;
    }

    for (const uniform of this._uniforms.values()) {
      uniform.destroy();
    }

    this._uniforms.clear();
    this._leafUniforms.clear();
  }

  private _extractUniforms(): void {
    const gl = this._context;
    const program = this._program;
    const blockData = this._blockData;
    // `getActiveUniformBlockParameter`/`getActiveUniforms` are typed `any` in
    // lib.dom; the WebGL2 spec returns a Uint32Array of active uniform indices
    // for UNIFORM_BLOCK_ACTIVE_UNIFORM_INDICES and an Int32Array of byte offsets
    // for UNIFORM_OFFSET.
    const indices = gl.getActiveUniformBlockParameter(program, this.index, gl.UNIFORM_BLOCK_ACTIVE_UNIFORM_INDICES) as Uint32Array;
    const offsets = gl.getActiveUniforms(program, indices, gl.UNIFORM_OFFSET) as Int32Array;
    const len = indices.length;

    for (let i = 0; i < len; i++) {
      // In-bounds: `i` < `len` (= `indices.length`); `offsets` is parallel to `indices`.
      const index = indices[i]!;
      const { type, size, name } = gl.getActiveUniform(program, index)!;
      const arrayConstructor = webGl2PrimitiveArrayConstructors[type];
      const componentCount = webGl2PrimitiveComponentCountMapping[type];

      if (arrayConstructor === undefined || componentCount === undefined) {
        throw new Error(`Unsupported uniform type ${type} for uniform "${name}".`);
      }

      const data = new arrayConstructor(blockData, offsets[i], componentCount * size);
      const uniform = new WebGl2ShaderUniform(index, type, size, name, data);

      this._uniforms.set(name, uniform);

      const leaf = uniform.propName;

      if (leaf !== name) {
        this._leafUniforms.set(leaf, this._leafUniforms.has(leaf) ? null : uniform);
      }
    }
  }
}
