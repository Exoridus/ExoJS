import { afterEach, describe, expect, test, vi } from 'vitest';

import { Color } from '#core/Color';
import { Matrix } from '#math/Matrix';
import { Geometry } from '#rendering/geometry/Geometry';
import { MultiRenderTarget } from '#rendering/MultiRenderTarget';
import { RenderError } from '#rendering/RenderError';
import { RenderTexture } from '#rendering/texture/RenderTexture';
import { TextureFormat } from '#rendering/types';
import type { WebGpuBackend } from '#rendering/webgpu/WebGpuBackend';

import { createMockBackend, createMockWebGpuEnvironment, type MockWebGpuEnvironment } from './webgpuMockEnvironment';

describe('WebGPU multisampled render targets', () => {
  let environment: MockWebGpuEnvironment | null = null;
  let backend: WebGpuBackend | null = null;
  const targets: RenderTexture[] = [];

  afterEach(() => {
    backend?.destroy();

    for (const target of targets) {
      target.destroy();
    }

    targets.length = 0;
    environment?.restore();
    backend = null;
    environment = null;
  });

  const setup = async () => {
    environment = createMockWebGpuEnvironment();
    backend = await createMockBackend(environment);
    const gpu = backend;
    const textures: Array<{ descriptor: GPUTextureDescriptor; texture: GPUTexture; destroy: ReturnType<typeof vi.spyOn> }> = [];
    const createTexture = gpu.device.createTexture.bind(gpu.device);

    vi.spyOn(gpu.device, 'createTexture').mockImplementation(descriptor => {
      const texture = createTexture(descriptor);
      const destroy = vi.spyOn(texture, 'destroy');

      textures.push({ descriptor, texture, destroy });

      return texture;
    });

    const passes: GPURenderPassColorAttachment[] = [];
    const stencilAttachments: GPURenderPassDepthStencilAttachment[] = [];
    const encoder = gpu.device.createCommandEncoder();
    const beginRenderPass = encoder.beginRenderPass.bind(encoder);

    vi.spyOn(encoder, 'beginRenderPass').mockImplementation(descriptor => {
      const first = [...descriptor.colorAttachments][0];

      if (first != null) {
        passes.push({ ...first });
      }

      if (descriptor.depthStencilAttachment !== undefined) {
        stencilAttachments.push({ ...descriptor.depthStencilAttachment });
      }

      return beginRenderPass(descriptor);
    });

    return { gpu, textures, passes, stencilAttachments };
  };

  const target = (
    format: TextureFormat.Rgba8 | TextureFormat.Rgba8Srgb | TextureFormat.Rgba16F | TextureFormat.Rgba32F = TextureFormat.Rgba8,
  ) => {
    const value = new RenderTexture(16, 8, { format });

    value.sampleCount = 4;
    targets.push(value);

    return value;
  };

  test('reports native 1x and 4x support only for color formats that can resolve', async () => {
    const { gpu } = await setup();

    for (const format of [TextureFormat.Rgba8, TextureFormat.Rgba8Srgb, TextureFormat.Rgba16F] as const) {
      expect(gpu.getColorFormatCapabilities(format).sampleCounts).toEqual([1, 4]);
    }

    expect(gpu.getColorFormatCapabilities(TextureFormat.Rgba32F).sampleCounts).toEqual([1]);
  });

  test('renders to a distinct four-sample attachment and resolves into the sampled texture', async () => {
    const { gpu, textures, passes } = await setup();
    const output = target(TextureFormat.Rgba8Srgb);
    const sampledView = gpu.getTextureBinding(output).view;

    gpu.setRenderTarget(output).clear(Color.transparentBlack).flushPending();

    expect(textures.some(entry => entry.descriptor.sampleCount === 4 && entry.descriptor.format === 'rgba8unorm-srgb')).toBe(true);
    expect(passes[0]?.view).not.toBe(sampledView);
    expect(passes[0]?.resolveTarget).toBe(sampledView);
    expect(passes[0]?.storeOp).toBe('store');
    expect(gpu.getTextureBinding(output).view).toBe(sampledView);

    gpu.resolveRenderTarget(output);
    expect(output.sampleCount).toBe(4);
  });

  test('stores coverage across interrupted passes and resolves each completed pass', async () => {
    const { gpu, passes } = await setup();
    const output = target();

    gpu.setRenderTarget(output).clear(Color.red).flushPending();
    const firstView = passes[0]!.view;
    const resolveTarget = passes[0]!.resolveTarget;

    gpu.passCoordinator.acquirePass();
    gpu.resolveRenderTarget(output);

    expect(gpu.passCoordinator.hasActivePass).toBe(false);
    expect(passes).toHaveLength(2);
    expect(passes.map(pass => pass.loadOp)).toEqual(['clear', 'load']);
    expect(passes[1]).toMatchObject({ view: firstView, resolveTarget, storeOp: 'store' });
    expect(resolveTarget).toBeDefined();
  });

  test('recreates both color allocations on resize and frees their accounted bytes on destruction', async () => {
    const { gpu, textures, passes } = await setup();
    const baseline = gpu.stats.gpuMemoryBytes;
    const output = target();

    gpu.setRenderTarget(output).clear().flushPending();
    expect(gpu.stats.gpuMemoryBytes - baseline).toBe(16 * 8 * 4 * 5);
    const original = textures.slice();

    output.setSize(32, 24);
    gpu.passCoordinator.acquirePass();
    gpu.flushPending();

    expect(original.every(entry => entry.destroy.mock.calls.length === 1)).toBe(true);
    expect(gpu.stats.gpuMemoryBytes - baseline).toBe(32 * 24 * 4 * 5);
    expect(passes.at(-1)?.loadOp).toBe('clear');

    output.destroy();
    expect(gpu.stats.gpuMemoryBytes).toBe(baseline);
    expect(textures.every(entry => entry.destroy.mock.calls.length === 1)).toBe(true);
  });

  test('returns to single-sample rendering without retaining a stale resolve target', async () => {
    const { gpu, textures, passes } = await setup();
    const output = target();

    gpu.setRenderTarget(output).clear().flushPending();
    const multisample = textures.find(entry => entry.descriptor.sampleCount === 4);
    const resolved = passes[0]!.resolveTarget;

    output.sampleCount = 1;
    gpu.passCoordinator.acquirePass();
    gpu.flushPending();

    expect(multisample).toBeDefined();
    expect(multisample!.destroy).toHaveBeenCalledOnce();
    expect(passes.at(-1)?.view).toBe(resolved);
    expect(passes.at(-1)?.resolveTarget).toBeUndefined();
    expect(passes.at(-1)?.loadOp).toBe('load');
  });

  test('ends an open pass before changing its sample count', async () => {
    const { gpu, passes } = await setup();
    const output = target();

    gpu.setRenderTarget(output).clear();
    const first = gpu.passCoordinator.acquirePass();

    output.sampleCount = 1;
    const second = gpu.passCoordinator.acquirePass();

    expect(second).not.toBe(first);
    expect(first.sampleCount).toBe(4);
    expect(second.sampleCount).toBe(1);
    expect(passes).toHaveLength(2);
  });

  test('ends an open pass before replacing resized attachments and clears their new storage', async () => {
    const { gpu, passes } = await setup();
    const output = target();

    gpu.setRenderTarget(output).clear();
    const first = gpu.passCoordinator.acquirePass();

    output.setSize(32, 24);
    const second = gpu.passCoordinator.acquirePass();

    expect(second).not.toBe(first);
    expect(passes.at(-1)?.view).not.toBe(passes[0]?.view);
    expect(passes.at(-1)?.loadOp).toBe('clear');
    expect(passes).toHaveLength(2);
  });

  test('recreates multisample storage and restarts its content after device teardown', async () => {
    const { gpu, passes, textures } = await setup();
    const output = target();

    gpu.setRenderTarget(output).clear().flushPending();
    const first = textures.find(entry => entry.descriptor.sampleCount === 4)!.texture;

    (gpu as unknown as { _teardownDeviceState(): void })._teardownDeviceState();
    await gpu.initialize();
    gpu.passCoordinator.acquirePass();
    gpu.flushPending();

    expect(textures.filter(entry => entry.descriptor.sampleCount === 4)).toHaveLength(2);
    expect(textures.filter(entry => entry.descriptor.sampleCount === 4).at(-1)?.texture).not.toBe(first);
    expect(passes.at(-1)?.loadOp).toBe('clear');
    expect(output.sampleCount).toBe(4);
  });

  test('uses matching four-sample stencil storage and pipeline variants', async () => {
    const { gpu, textures } = await setup();
    const output = target();
    const pipelines = vi.spyOn(gpu.device, 'createRenderPipeline');
    const shape = new Geometry({
      attributes: [{ name: 'a_position', size: 2, type: 'f32', normalized: false, offset: 0 }],
      vertexData: new Float32Array([0, 0, 16, 0, 0, 8]),
      stride: 8,
    });

    try {
      gpu.setRenderTarget(output);
      gpu.pushStencilClip(shape, Matrix.identity);
      gpu.popStencilClip();

      expect(textures.find(entry => entry.descriptor.format === 'depth24plus-stencil8')?.descriptor.sampleCount).toBe(4);
      expect(pipelines.mock.calls.map(([descriptor]) => descriptor.multisample?.count)).toEqual([4, 4]);

      output.sampleCount = 1;
      gpu.pushStencilClip(shape, Matrix.identity);
      gpu.popStencilClip();
      expect(pipelines.mock.calls.map(([descriptor]) => descriptor.multisample?.count ?? 1)).toEqual([4, 4, 1, 1]);
    } finally {
      shape.destroy();
    }
  });

  test.each(['sample-count', 'size'])('restores nested clips after a target %s change with ordered stencil uploads', async change => {
    const { gpu, stencilAttachments } = await setup();
    const output = target();
    const shape = new Geometry({
      attributes: [{ name: 'a_position', size: 2, type: 'f32', normalized: false, offset: 0 }],
      vertexData: new Float32Array([0, 0, 16, 0, 0, 8]),
      stride: 8,
    });
    const writes = vi.spyOn(gpu.device.queue, 'writeBuffer');
    const submits = vi.spyOn(gpu.device.queue, 'submit');

    try {
      gpu.setRenderTarget(output);
      gpu.pushStencilClip(shape, Matrix.identity);
      gpu.pushStencilClip(shape, new Matrix(1, 0, 2, 0, 1, 1));
      writes.mockClear();
      submits.mockClear();

      if (change === 'sample-count') {
        output.sampleCount = 1;
      } else {
        output.setSize(32, 24);
      }

      const active = gpu.passCoordinator.acquirePass();

      expect(active.stencilRef).toBe(2);
      expect(writes).toHaveBeenCalledTimes(4);
      expect(submits).toHaveBeenCalledTimes(2);
      expect(writes.mock.invocationCallOrder[1]).toBeLessThan(submits.mock.invocationCallOrder[0]!);
      expect(submits.mock.invocationCallOrder[0]).toBeLessThan(writes.mock.invocationCallOrder[2]!);
      expect(writes.mock.invocationCallOrder[3]).toBeLessThan(submits.mock.invocationCallOrder[1]!);
      expect(stencilAttachments.slice(-3).map(attachment => attachment.stencilLoadOp)).toEqual(['clear', 'load', 'load']);
      expect(gpu.passCoordinator.unbalancedStencilClips()).toBe(2);
      gpu.popStencilClip();
      gpu.popStencilClip();
      expect(gpu.passCoordinator.unbalancedStencilClips()).toBe(0);
    } finally {
      shape.destroy();
    }
  });

  test('keeps sampleable depth and the browser-owned root single-sample', async () => {
    const { gpu, textures } = await setup();
    const output = new RenderTexture(16, 8, { depth: true });

    output.sampleCount = 4;
    targets.push(output);
    gpu.renderTarget.sampleCount = 4;
    expect(gpu.renderTargetSampleCount).toBe(1);

    gpu.setRenderTarget(output).clear().flushPending();
    expect(gpu.renderTargetSampleCount).toBe(1);
    expect(textures.every(entry => (entry.descriptor.sampleCount ?? 1) === 1)).toBe(true);
    expect(gpu.getTextureBinding(output.depthTexture!).view).toBeDefined();
  });

  test('keeps multi-attachment targets single-sample', async () => {
    const { gpu, textures } = await setup();
    const output = new MultiRenderTarget(16, 8, { formats: [TextureFormat.Rgba8, TextureFormat.Rgba16F] });

    try {
      output.sampleCount = 4;
      gpu.setRenderTarget(output).clear().flushPending();
      expect(gpu.renderTargetSampleCount).toBe(1);
      expect(textures.every(entry => (entry.descriptor.sampleCount ?? 1) === 1)).toBe(true);
    } finally {
      output.destroy();
    }
  });

  test('rejects unsupported sample counts and float32 multisampling before opening a pass', async () => {
    const { gpu } = await setup();
    const output = target();

    output.sampleCount = 2;
    gpu.setRenderTarget(output);
    expect(() => gpu.passCoordinator.acquirePass()).toThrow(RenderError);

    output.sampleCount = 1;
    const full = target(TextureFormat.Rgba32F);

    gpu.setRenderTarget(full);
    expect(() => gpu.passCoordinator.acquirePass()).toThrow(/does not support 4x multisampling/);
  });
});
