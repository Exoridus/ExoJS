import type { MockInstance } from 'vitest';

import { Color } from '#core/Color';
import { Signal } from '#core/Signal';
/**
 * LutFilter unit tests.
 *
 * LutFilter is a thin wrapper: its identity-LUT factories write raw numeric
 * `DataTexture` bytes directly (no canvas 2D involved - a LUT texel is a
 * coordinate, not a colour image), `fromImage` wraps a caller-supplied
 * image/canvas as numeric data, and `apply()`
 * delegates to a `ShaderFilter` carrying both language sources (covered by
 * its own dedicated test files). These tests focus on LutFilter's own logic:
 * texture generation, option defaults/clamping, `setLut`, source selection,
 * and lifecycle - using the same minimal WebGL2/WebGPU backend mocks
 * established in shader-filter-webgl2.test.ts / shader-filter-webgpu.test.ts,
 * not a from-scratch GPU simulation.
 *
 * The shared jsdom canvas 2D context stub (test/setup-env.vitest.ts) only
 * implements `fillStyle`/`fillRect`/`drawImage`; some tests below still need
 * a real canvas element as a `fromImage` source, so this file installs a
 * fuller local mock for the duration of the suite and restores the original
 * afterwards.
 */
import { LutFilter } from '#rendering/filters/LutFilter';
import { ShaderFilter } from '#rendering/filters/ShaderFilter';
import { GpuResourceAccountant } from '#rendering/GpuResourceAccountant';
import type { RenderBackend } from '#rendering/RenderBackend';
import { RenderBackendType } from '#rendering/RenderBackendType';
import { createRenderStats, resetRenderStats } from '#rendering/RenderStats';
import { RenderTarget } from '#rendering/RenderTarget';
import { DataTexture } from '#rendering/texture/DataTexture';
import { RenderTexture } from '#rendering/texture/RenderTexture';
import { Texture } from '#rendering/texture/Texture';
import type { View } from '#rendering/View';
import type { WebGl2Backend } from '#rendering/webgl2/WebGl2Backend';
import type { WebGpuBackend } from '#rendering/webgpu/WebGpuBackend';
import { type WebGpuPassBackend, WebGpuPassCoordinator } from '#rendering/webgpu/WebGpuPassCoordinator';

import { stubCanvas2dContext } from '../../support/canvas-2d-context-stub';

// ---------------------------------------------------------------------------
// Fuller canvas 2D context mock (createImageData/putImageData support)
// ---------------------------------------------------------------------------

interface FakeImageData {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8ClampedArray;
}

const makeFullContext2d = (): CanvasRenderingContext2D =>
  ({
    fillStyle: '',
    fillRect: vi.fn(),
    drawImage: vi.fn(),
    clearRect: vi.fn(),
    createImageData: vi.fn((width: number, height: number): FakeImageData => ({
      width,
      height,
      data: new Uint8ClampedArray(width * height * 4),
    })),
    putImageData: vi.fn(),
  }) as unknown as CanvasRenderingContext2D;

let getContextSpy: MockInstance;

beforeAll(() => {
  getContextSpy = stubCanvas2dContext(makeFullContext2d);
});

afterAll(() => {
  getContextSpy.mockRestore();
});

// ---------------------------------------------------------------------------
// Minimal backend mocks (mirrors the pattern in the WebGl2/WebGpu shader
// filter test files - just enough surface for apply() to run end-to-end).
// ---------------------------------------------------------------------------

const makeWebGl2Backend = (): RenderBackend & WebGl2Backend => {
  const CURRENT_PROGRAM = 0x8b8d;
  let currentProgram: WebGLProgram | null = null;
  const root = new RenderTarget(64, 64, true);
  let currentTarget: RenderTarget = root;
  const stats = createRenderStats();
  const onContextLost = new Signal();

  const gl = {
    CURRENT_PROGRAM,
    createProgram: vi.fn(() => ({})),
    createShader: vi.fn(() => ({})),
    createBuffer: vi.fn(() => ({})),
    createVertexArray: vi.fn(() => ({})),
    shaderSource: vi.fn(),
    compileShader: vi.fn(),
    attachShader: vi.fn(),
    linkProgram: vi.fn(),
    useProgram: vi.fn((program: WebGLProgram | null) => {
      currentProgram = program;
    }),
    getParameter: vi.fn((parameter: number) => {
      if (parameter !== CURRENT_PROGRAM) {
        throw new Error(`Unsupported getParameter query: ${parameter}`);
      }

      return currentProgram;
    }),
    deleteShader: vi.fn(),
    deleteProgram: vi.fn(),
    deleteBuffer: vi.fn(),
    deleteVertexArray: vi.fn(),
    bindBuffer: vi.fn(),
    bufferData: vi.fn(),
    bindVertexArray: vi.fn(),
    vertexAttribPointer: vi.fn(),
    enableVertexAttribArray: vi.fn(),
    bindTexture: vi.fn(),
    activeTexture: vi.fn(),
    drawArrays: vi.fn(),
    uniform1f: vi.fn(),
    uniform2fv: vi.fn(),
    uniform3fv: vi.fn(),
    uniform4fv: vi.fn(),
    uniform1i: vi.fn(),
    uniformMatrix2fv: vi.fn(),
    uniformMatrix3fv: vi.fn(),
    uniformMatrix4fv: vi.fn(),
    getExtension: vi.fn(() => null),
    getShaderParameter: vi.fn(() => true),
    getProgramParameter: vi.fn((_prog: unknown, pname: number) => {
      if (pname === 35714) {
        return true;
      } // LINK_STATUS

      if (pname === 35721) {
        return 2;
      } // ACTIVE_ATTRIBUTES

      if (pname === 35718) {
        return 0;
      } // ACTIVE_UNIFORMS

      if (pname === 35382) {
        return 0;
      } // ACTIVE_UNIFORM_BLOCKS

      return true;
    }),
    getActiveAttrib: vi.fn(
      (_prog: unknown, i: number) =>
        [
          { name: 'aPosition', type: 35664, size: 1 },
          { name: 'aUv', type: 35664, size: 1 },
        ][i] ?? null,
    ),
    getActiveUniform: vi.fn(() => null),
    getActiveUniforms: vi.fn(() => []),
    getActiveUniformBlockName: vi.fn(() => null),
    getUniformBlockIndex: vi.fn(() => 0),
    uniformBlockBinding: vi.fn(),
    bindBufferBase: vi.fn(),
    bufferSubData: vi.fn(),
    getShaderInfoLog: vi.fn(() => ''),
    getProgramInfoLog: vi.fn(() => ''),
    getAttribLocation: vi.fn((_prog: unknown, name: string) => (name === 'aPosition' ? 0 : name === 'aUv' ? 1 : -1)),
    getUniformLocation: vi.fn(() => ({})),
    VERTEX_SHADER: 35633,
    FRAGMENT_SHADER: 35632,
    ARRAY_BUFFER: 34962,
    STATIC_DRAW: 35044,
    FLOAT: 5126,
    COMPILE_STATUS: 35713,
    LINK_STATUS: 35714,
    ACTIVE_ATTRIBUTES: 35721,
    ACTIVE_UNIFORMS: 35718,
    UNIFORM_BLOCK_INDEX: 35581,
    ACTIVE_UNIFORM_BLOCKS: 35382,
    TEXTURE_2D: 3553,
    TEXTURE0: 33984,
    TRIANGLE_STRIP: 5,
  } as unknown as WebGL2RenderingContext;

  return {
    backendType: RenderBackendType.WebGl2,
    onContextLost,
    _onDestroy: new Signal(),
    stats,
    context: gl,
    get renderTarget() {
      return currentTarget;
    },
    get view() {
      return currentTarget.view;
    },
    async initialize() {
      return this;
    },
    resetStats() {
      resetRenderStats(stats);

      return this;
    },
    clear() {
      return this;
    },
    resize() {
      return this;
    },
    setView(view: View | null) {
      currentTarget.setView(view);

      return this;
    },
    setRenderTarget(target: RenderTarget | null) {
      currentTarget = target ?? root;

      return this;
    },
    pushScissorRect() {
      return this;
    },
    popScissorRect() {
      return this;
    },
    composeWithAlphaMask() {
      return this;
    },
    // The pass coordinator reads and restores this around a child pass; a fake
    // without it crashes the redirect these tests exercise.
    clearColor: new Color(0, 0, 0),
    setClearColor(color: Color) {
      (this as unknown as { clearColor: Color }).clearColor.copy(color);

      return this;
    },
    acquireRenderTexture(w: number, h: number) {
      return new RenderTexture(w, h);
    },
    releaseRenderTexture() {
      return this;
    },
    draw() {
      return this;
    },
    flush() {
      return this;
    },
    destroy() {
      onContextLost.destroy();
      root.destroy();
    },
    setBlendMode: vi.fn(),
    bindShader: vi.fn(),
    bindTexture: vi.fn(),
    bindVertexArrayObject: vi.fn(),
    execute: vi.fn(function (this: unknown, pass: { execute(b: unknown): void }) {
      pass.execute(this);

      return this;
    }),
  } as unknown as RenderBackend & WebGl2Backend;
};

const makeWebGpuEnv = (): { device: GPUDevice; restore(): void } => {
  const previousBufferUsage = Object.getOwnPropertyDescriptor(globalThis, 'GPUBufferUsage');
  const previousShaderStage = Object.getOwnPropertyDescriptor(globalThis, 'GPUShaderStage');

  const pass = { setPipeline: vi.fn(), setVertexBuffer: vi.fn(), setBindGroup: vi.fn(), draw: vi.fn(), end: vi.fn() };
  const encoder = { beginRenderPass: vi.fn(() => pass), finish: vi.fn(() => ({}) as GPUCommandBuffer) };
  const queue = { writeBuffer: vi.fn(), submit: vi.fn() };

  const device = {
    createShaderModule: vi.fn(() => ({}) as GPUShaderModule),
    createBindGroupLayout: vi.fn(() => ({}) as GPUBindGroupLayout),
    createPipelineLayout: vi.fn(() => ({}) as GPUPipelineLayout),
    createBindGroup: vi.fn(() => ({}) as GPUBindGroup),
    createRenderPipeline: vi.fn(() => ({}) as GPURenderPipeline),
    createBuffer: vi.fn(() => ({ destroy: vi.fn(), size: 16 }) as unknown as GPUBuffer),
    createSampler: vi.fn(() => ({}) as GPUSampler),
    createCommandEncoder: vi.fn(() => encoder),
    queue,
  } as unknown as GPUDevice;

  Object.defineProperty(globalThis, 'GPUBufferUsage', { configurable: true, value: { COPY_DST: 1, INDEX: 2, UNIFORM: 4, VERTEX: 8 } });
  Object.defineProperty(globalThis, 'GPUShaderStage', { configurable: true, value: { VERTEX: 1, FRAGMENT: 2 } });

  return {
    device,
    restore(): void {
      if (previousBufferUsage) {
        Object.defineProperty(globalThis, 'GPUBufferUsage', previousBufferUsage);
      }

      if (previousShaderStage) {
        Object.defineProperty(globalThis, 'GPUShaderStage', previousShaderStage);
      }
    },
  };
};

const makeWebGpuBackend = (device: GPUDevice): RenderBackend & WebGpuBackend => {
  const root = new RenderTarget(64, 64, true);
  let currentTarget: RenderTarget = root;
  const stats = createRenderStats();

  const backend = {
    backendType: RenderBackendType.WebGpu,
    stats,
    accountant: new GpuResourceAccountant(stats),
    device,
    renderTargetFormat: 'rgba8unorm' as GPUTextureFormat,
    renderTargetSampleCount: 1,
    getRenderTargetSampleCount: () => 1,
    get renderTarget() {
      return currentTarget;
    },
    get view() {
      return currentTarget.view;
    },
    async initialize() {
      return this;
    },
    resetStats() {
      resetRenderStats(stats);

      return this;
    },
    clear() {
      return this;
    },
    resize() {
      return this;
    },
    setView(view: View | null) {
      currentTarget.setView(view);

      return this;
    },
    setRenderTarget(target: RenderTarget | null) {
      currentTarget = target ?? root;

      return this;
    },
    pushScissorRect() {
      return this;
    },
    popScissorRect() {
      return this;
    },
    pushStencilClip() {
      return this;
    },
    popStencilClip() {
      return this;
    },
    getScissorRect() {
      return null;
    },
    _targetHasContent() {
      return false;
    },
    composeWithAlphaMask() {
      return this;
    },
    // The pass coordinator reads and restores this around a child pass; a fake
    // without it crashes the redirect these tests exercise.
    clearColor: new Color(0, 0, 0),
    setClearColor(color: Color) {
      (this as unknown as { clearColor: Color }).clearColor.copy(color);

      return this;
    },
    acquireRenderTexture(w: number, h: number) {
      return new RenderTexture(w, h);
    },
    releaseRenderTexture() {
      return this;
    },
    draw() {
      return this;
    },
    execute(pass: { execute(b: unknown): void }) {
      pass.execute(this);

      return this;
    },
    flush() {
      return this;
    },
    destroy() {
      root.destroy();
    },
    getTextureBinding: vi.fn(() => ({ view: {} as GPUTextureView, sampler: {} as GPUSampler })),
    getTextureFormat: vi.fn(() => 'rgba8unorm' as GPUTextureFormat),
    isNonFilterableTexture: vi.fn(() => false),
    colorAttachmentCount: 1,
    createColorAttachment: vi.fn(
      () =>
        ({
          view: {} as GPUTextureView,
          clearValue: { r: 0, g: 0, b: 0, a: 0 },
          loadOp: 'clear' as GPULoadOp,
          storeOp: 'store' as GPUStoreOp,
        }) as GPURenderPassColorAttachment,
    ),
    submit: vi.fn(),
  } as unknown as RenderBackend & WebGpuBackend;

  (backend as unknown as { passCoordinator: WebGpuPassCoordinator }).passCoordinator = new WebGpuPassCoordinator(
    backend as unknown as WebGpuPassBackend,
  );

  return backend;
};

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('LutFilter static texture factories', () => {
  test('identityLut1D builds an N×1 texture with default size 256', () => {
    const texture = LutFilter.identityLut1D();

    expect(texture).toBeInstanceOf(Texture);
    expect(texture.width).toBe(256);
    expect(texture.height).toBe(1);
  });

  test('identityLut1D accepts a custom size', () => {
    const texture = LutFilter.identityLut1D(8);

    expect(texture.width).toBe(8);
    expect(texture.height).toBe(1);
  });

  test('identityLut3D builds an N²×N texture with default size 17', () => {
    const texture = LutFilter.identityLut3D();

    expect(texture.width).toBe(17 * 17);
    expect(texture.height).toBe(17);
  });

  test('identityLut3D accepts a custom size', () => {
    const texture = LutFilter.identityLut3D(4);

    expect(texture.width).toBe(16);
    expect(texture.height).toBe(4);
  });

  test('fromImage wraps an image/canvas source with LUT sampler defaults', () => {
    const canvas = document.createElement('canvas');

    canvas.width = 17 * 17;
    canvas.height = 17;

    const texture = LutFilter.fromImage(canvas);

    expect(texture).toBeInstanceOf(Texture);
    expect(texture.source).toBe(canvas);
    expect(texture.colorSpace).toBe('none');
  });

  test('identityLut1D and identityLut3D build numeric DataTextures, not colour images', () => {
    const oneD = LutFilter.identityLut1D(4);
    const threeD = LutFilter.identityLut3D(2);

    expect(oneD).toBeInstanceOf(DataTexture);
    expect(oneD.colorSpace).toBe('none');
    expect(threeD).toBeInstanceOf(DataTexture);
    expect(threeD.colorSpace).toBe('none');
  });

  test('identityLut1D writes an exact grayscale ramp', () => {
    const texture = LutFilter.identityLut1D(4);

    // 4 steps: 0, 85, 170, 255.
    expect(Array.from(texture.buffer)).toEqual([0, 0, 0, 255, 85, 85, 85, 255, 170, 170, 170, 255, 255, 255, 255, 255]);
  });

  test('identityLut3D writes exact identity texel values at the corner and centre', () => {
    const size = 2;
    const texture = LutFilter.identityLut3D(size);

    // Corner (r=0, g=0, b=0) -> texel (0, 0).
    expect(Array.from(texture.buffer.slice(0, 4))).toEqual([0, 0, 0, 255]);

    // Opposite corner (r=1, g=1, b=1) at x = 1*size + 1 = 3, y = 1.
    const offset = (1 * (size * size) + 3) * 4;

    expect(Array.from(texture.buffer.slice(offset, offset + 4))).toEqual([255, 255, 255, 255]);
  });
});

describe('LutFilter construction and options', () => {
  test('defaults to 3D mode with size 17', () => {
    const filter = new LutFilter();

    expect(filter.mode).toBe('3d');
    expect(filter.size).toBe(17);
    expect(filter.lut.width).toBe(17 * 17);
    expect(filter.lut.height).toBe(17);
  });

  test('colorSpace defaults to srgb', () => {
    const filter3d = new LutFilter();
    const filterRgb1d = new LutFilter({ mode: 'rgb1d' });

    expect(filter3d.colorSpace).toBe('srgb');
    expect(filterRgb1d.colorSpace).toBe('srgb');
  });

  test('colorSpace accepts linear-srgb and reaches the shader uniform', () => {
    const filter3d = new LutFilter({ colorSpace: 'linear-srgb' });
    const filterRgb1d = new LutFilter({ mode: 'rgb1d', colorSpace: 'linear-srgb' });

    expect(filter3d.colorSpace).toBe('linear-srgb');
    expect(uniformsOf(filter3d)['uDomain']?.value).toBe(0);
    expect(filterRgb1d.colorSpace).toBe('linear-srgb');
    expect(uniformsOf(filterRgb1d)['uDomain']?.value).toBe(0);
  });

  test('the srgb default writes uDomain as 1', () => {
    const filter3d = new LutFilter();
    const filterRgb1d = new LutFilter({ mode: 'rgb1d' });

    expect(uniformsOf(filter3d)['uDomain']?.value).toBe(1);
    expect(uniformsOf(filterRgb1d)['uDomain']?.value).toBe(1);
  });

  test('rgb1d mode builds a 1D identity LUT', () => {
    const filter = new LutFilter({ mode: 'rgb1d' });

    expect(filter.mode).toBe('rgb1d');
    expect(filter.lut.width).toBe(256);
    expect(filter.lut.height).toBe(1);
  });

  test('a fractional size is floored', () => {
    const filter = new LutFilter({ mode: '3d', size: 8.9 });

    expect(filter.size).toBe(8);
  });

  test('a size below 2 is clamped up to 2', () => {
    const filter = new LutFilter({ mode: '3d', size: 1 });

    expect(filter.size).toBe(2);
  });
});

/** The backend-neutral shader filter LutFilter delegates to. */
const shaderFilterOf = (filter: LutFilter): ShaderFilter => (filter as unknown as { _shaderFilter: ShaderFilter })._shaderFilter;

/** The declared uniform accessors, which differ per mode. */
const uniformsOf = (filter: LutFilter): Record<string, { readonly value: number } | undefined> =>
  shaderFilterOf(filter).uniforms as unknown as Record<string, { readonly value: number } | undefined>;

/** The textures the filter's passes bind, read live on every draw. */
const boundTexturesOf = (filter: LutFilter): Readonly<Record<string, Texture>> =>
  (shaderFilterOf(filter) as unknown as { _bindings: { textures: Record<string, Texture> } })._bindings.textures;

describe('LutFilter.setLut', () => {
  test('replaces the LUT texture', () => {
    const filter = new LutFilter();
    const custom = LutFilter.identityLut3D(5);

    const result = filter.setLut(custom);

    expect(result).toBe(filter);
    expect(filter.lut).toBe(custom);
  });

  test('rejects a texture that resolves to colorSpace srgb and keeps the current LUT', () => {
    const filter = new LutFilter();
    const before = filter.lut;
    const srgbLut = new Texture(document.createElement('canvas'), { colorSpace: 'srgb' });

    expect(() => filter.setLut(srgbLut)).toThrow(/colorSpace: 'srgb'/);
    expect(filter.lut).toBe(before);
  });

  test('rejects a linear-srgb texture and keeps the current LUT', () => {
    const filter = new LutFilter();
    const before = filter.lut;
    const linearLut = new Texture(document.createElement('canvas'), { colorSpace: 'linear-srgb' });

    expect(() => filter.setLut(linearLut)).toThrow(/colorSpace: 'linear-srgb'/);
    expect(filter.lut).toBe(before);
  });

  test('refuses to apply once the accepted LUT has been reinterpreted as colour', () => {
    const filter = new LutFilter();
    const reinterpreted = new Texture(document.createElement('canvas'), { colorSpace: 'none' });
    const input = new RenderTexture(16, 16);
    const output = new RenderTexture(16, 16);

    filter.setLut(reinterpreted);
    reinterpreted.colorSpace = 'srgb';

    expect(() => filter.apply(makeWebGl2Backend(), input, output)).toThrow(/LutFilter LUT resolved to colorSpace: 'srgb'/);

    filter.destroy();
    input.destroy();
    output.destroy();
  });

  test('accepts an image texture declared colorSpace none', () => {
    const filter = new LutFilter();
    const numeric = new Texture(document.createElement('canvas'), { colorSpace: 'none' });

    expect(filter.setLut(numeric).lut).toBe(numeric);
  });

  test('a 3D LUT of another cube size updates size and the uLutSize uniform', () => {
    const filter = new LutFilter({ mode: '3d', size: 17 });

    filter.setLut(LutFilter.identityLut3D(9));

    expect(filter.size).toBe(9);
    expect(uniformsOf(filter)['uLutSize']?.value).toBe(9);

    filter.destroy();
  });

  test('also updates the shader filter uniform', () => {
    const filter = new LutFilter({ mode: '3d' });
    const replacement = LutFilter.identityLut3D(9);

    filter.setLut(replacement);

    expect(boundTexturesOf(filter)['uLut']).toBe(replacement);

    filter.destroy();
  });
});

describe('LutFilter — source selection', () => {
  test('runs one ShaderFilter that carries both languages', () => {
    const filter = new LutFilter({ mode: '3d', size: 5 });
    const shaderFilter = shaderFilterOf(filter);

    expect(shaderFilter).toBeInstanceOf(ShaderFilter);
    expect(shaderFilter.supports(RenderBackendType.WebGl2)).toBe(true);
    expect(shaderFilter.supports(RenderBackendType.WebGpu)).toBe(true);
    expect(uniformsOf(filter)['uLutSize']?.value).toBe(5);

    filter.destroy();
  });

  test('rgb1d mode declares no uLutSize uniform', () => {
    const filter = new LutFilter({ mode: 'rgb1d' });
    const shaderFilter = shaderFilterOf(filter);

    expect(shaderFilter.supports(RenderBackendType.WebGl2)).toBe(true);
    expect(shaderFilter.supports(RenderBackendType.WebGpu)).toBe(true);
    expect(uniformsOf(filter)['uLutSize']).toBeUndefined();

    filter.destroy();
  });

  test('applies on the WebGL2 backend', () => {
    const filter = new LutFilter({ mode: '3d', size: 5 });
    const backend = makeWebGl2Backend();
    const input = new RenderTexture(16, 16);
    const output = new RenderTexture(16, 16);

    expect(() => filter.apply(backend, input, output)).not.toThrow();

    filter.destroy();
    input.destroy();
    output.destroy();
  });

  test('applies on the WebGPU backend', () => {
    const env = makeWebGpuEnv();

    try {
      const filter = new LutFilter({ mode: '3d', size: 9 });
      const backend = makeWebGpuBackend(env.device);
      const input = new RenderTexture(16, 16);
      const output = new RenderTexture(16, 16);

      expect(() => filter.apply(backend, input, output)).not.toThrow();

      filter.destroy();
      input.destroy();
      output.destroy();
    } finally {
      env.restore();
    }
  });

  test('reuses the already-built pass on a second apply()', () => {
    const filter = new LutFilter();
    const backend = makeWebGl2Backend();
    const input = new RenderTexture(16, 16);
    const output = new RenderTexture(16, 16);

    filter.apply(backend, input, output);
    const first = (shaderFilterOf(filter) as unknown as { _glslPass: unknown })._glslPass;

    filter.apply(backend, input, output);
    const second = (shaderFilterOf(filter) as unknown as { _glslPass: unknown })._glslPass;

    expect(second).toBe(first);
    expect(first).not.toBeNull();

    filter.destroy();
    input.destroy();
    output.destroy();
  });
});

describe('LutFilter.destroy', () => {
  test('is a no-op when the filter never rendered', () => {
    const filter = new LutFilter();

    expect(() => filter.destroy()).not.toThrow();
  });

  test('releases the shader filter', () => {
    const filter = new LutFilter();
    const backend = makeWebGl2Backend();
    const input = new RenderTexture(16, 16);
    const output = new RenderTexture(16, 16);

    filter.apply(backend, input, output);

    const shaderFilter = shaderFilterOf(filter);
    const destroySpy = vi.spyOn(shaderFilter, 'destroy');

    filter.destroy();

    expect(destroySpy).toHaveBeenCalledTimes(1);
    expect((shaderFilter as unknown as { _glslPass: unknown })._glslPass).toBeNull();

    input.destroy();
    output.destroy();
  });
});

test('setLut invalidates attached owners and preserves caller-owned textures', () => {
  const filter = new LutFilter();
  const lut = LutFilter.identityLut3D(2);
  const owner = { invalidateCache: vi.fn() };
  const destroy = vi.spyOn(lut, 'destroy');
  filter._attachOwner(owner);
  filter.setLut(lut);
  expect(owner.invalidateCache).toHaveBeenCalledTimes(1);
  filter._detachOwner(owner);
  filter.setLut(lut);
  expect(owner.invalidateCache).toHaveBeenCalledTimes(1);
  filter.destroy();
  expect(destroy).not.toHaveBeenCalled();
  lut.destroy();
});
