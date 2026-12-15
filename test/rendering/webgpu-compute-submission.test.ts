import { describe, expect, test, vi } from 'vitest';

import { MultiRenderTarget } from '#rendering/MultiRenderTarget';
import { RenderTexture } from '#rendering/texture/RenderTexture';
import { ScaleModes, TextureFormat } from '#rendering/types';

import { createMockBackend, createMockWebGpuEnvironment } from './webgpuMockEnvironment';

describe('WebGPU compute-only submission', () => {
  test.each(['root', 'texture', 'multiple'] as const)('counts work without declaring an unwritten %s target rendered', async kind => {
    const environment = createMockWebGpuEnvironment();
    const backend = await createMockBackend(environment);
    let target: RenderTexture | MultiRenderTarget | null = null;

    if (kind === 'texture') {
      target = new RenderTexture(16, 8);
    } else if (kind === 'multiple') {
      target = new MultiRenderTarget(16, 8, { formats: [TextureFormat.Rgba8, TextureFormat.Rgba8] });
    }

    try {
      backend.setRenderTarget(target);
      const current = backend.renderTarget;
      expect(backend._targetHasContent(current)).toBe(false);
      backend.resetStats();
      backend.submit(backend.device.createCommandEncoder().finish(), false);
      expect(backend.stats.queueSubmissions).toBe(1);
      expect(backend._targetHasContent(current)).toBe(false);
      // The default remains a rendering submission for every existing caller.
      backend.submit(backend.device.createCommandEncoder().finish());
      expect(backend.stats.queueSubmissions).toBe(2);
      expect(backend._targetHasContent(current)).toBe(true);
      backend.submit(backend.device.createCommandEncoder().finish(), false);
      expect(backend._targetHasContent(current)).toBe(true);
    } finally {
      backend.destroy();
      target?.destroy();
      environment.restore();
    }
  });

  test('leaves mip chains and a newly allocated target generation untouched', async () => {
    const environment = createMockWebGpuEnvironment();
    const backend = await createMockBackend(environment);
    const target = new RenderTexture(16, 8);
    target.generateMipMap = true;
    target.scaleMode = ScaleModes.LinearMipmapLinear;

    try {
      backend.setRenderTarget(target);
      const firstView = backend.getTextureBinding(target).view;
      expect(backend._targetHasContent(target)).toBe(false);
      const passes = environment.renderPassLabels().length;
      backend.resetStats();
      backend.submit(backend.device.createCommandEncoder().finish(), false);
      expect(environment.renderPassLabels()).toHaveLength(passes);
      expect(backend.stats.queueSubmissions).toBe(1);
      expect(backend._targetHasContent(target)).toBe(false);
      backend.submit(backend.device.createCommandEncoder().finish());
      expect(environment.renderPassLabels().length).toBeGreaterThan(passes);
      expect(backend._targetHasContent(target)).toBe(true);
      target.resize(32, 16);
      expect(backend.getTextureBinding(target).view).not.toBe(firstView);
      expect(backend._targetHasContent(target)).toBe(false);
      const resizedPasses = environment.renderPassLabels().length;
      const allocations = environment.textureDescriptors().length;
      const submissions = backend.stats.queueSubmissions!;
      backend.submit(backend.device.createCommandEncoder().finish(), false);
      expect(backend.stats.queueSubmissions).toBe(submissions + 1);
      expect(environment.renderPassLabels()).toHaveLength(resizedPasses);
      expect(environment.textureDescriptors()).toHaveLength(allocations);
      expect(backend._targetHasContent(target)).toBe(false);
    } finally {
      backend.destroy();
      target.destroy();
      environment.restore();
    }
  });

  test.each([false, true])('a rejected writesTarget=%s submission preserves content state and accounting', async writesTarget => {
    const environment = createMockWebGpuEnvironment();
    const backend = await createMockBackend(environment);
    const target = new RenderTexture(16, 8);

    try {
      backend.setRenderTarget(target);
      expect(backend._targetHasContent(target)).toBe(false);
      backend.resetStats();
      const submit = vi.spyOn(backend.device.queue, 'submit').mockImplementationOnce(() => {
        throw new Error('queue rejected');
      });
      expect(() => backend.submit(backend.device.createCommandEncoder().finish(), writesTarget)).toThrow('queue rejected');
      expect(backend.stats.queueSubmissions).toBe(0);
      expect(backend._targetHasContent(target)).toBe(false);
      submit.mockRestore();
    } finally {
      backend.destroy();
      target.destroy();
      environment.restore();
    }
  });
});
