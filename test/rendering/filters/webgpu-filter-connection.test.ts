import { afterEach, describe, expect, test } from 'vitest';

import { ColorMatrixFilter } from '#rendering/filters/ColorMatrixFilter';
import { ShaderFilter } from '#rendering/filters/ShaderFilter';
import { RenderTexture } from '#rendering/texture/RenderTexture';
import { type ColorTextureFormat, TextureFormat } from '#rendering/types';
import type { WebGpuBackend } from '#rendering/webgpu/WebGpuBackend';

import { createMockBackend, createMockWebGpuEnvironment, type MockWebGpuEnvironment } from '../webgpuMockEnvironment';

describe('WebGpuShaderFilterPass connection', () => {
  const disposers: Array<() => void> = [];

  afterEach(() => {
    while (disposers.length > 0) {
      disposers.pop()!();
    }
  });

  const open = async (): Promise<{ environment: MockWebGpuEnvironment; backend: WebGpuBackend }> => {
    const environment = createMockWebGpuEnvironment();
    const backend = await createMockBackend(environment);

    disposers.push(() => {
      backend.destroy();
      environment.restore();
    });

    return { environment, backend };
  };

  const targets = (format: ColorTextureFormat): { input: RenderTexture; output: RenderTexture } => {
    const input = new RenderTexture(8, 8, { format });
    const output = new RenderTexture(8, 8, { format });

    disposers.push(() => {
      input.destroy();
      output.destroy();
    });

    return { input, output };
  };

  test('one filter instance gets one pipeline per target format, reused on return', async () => {
    const { environment, backend } = await open();
    const filter = new ColorMatrixFilter();

    disposers.push(() => filter.destroy());

    const run = (format: ColorTextureFormat): void => {
      const { input, output } = targets(format);

      filter.apply(backend, input, output);
    };

    run(TextureFormat.Rgba8Srgb);
    const first = environment.syncPipelineCount();

    run(TextureFormat.Rgba8Srgb);
    expect(environment.syncPipelineCount()).toBe(first);

    run(TextureFormat.Rgba16F);
    expect(environment.syncPipelineCount()).toBe(first + 1);

    run(TextureFormat.Rgba8);
    expect(environment.syncPipelineCount()).toBe(first + 2);

    run(TextureFormat.Rgba8Srgb);
    run(TextureFormat.Rgba16F);
    expect(environment.syncPipelineCount()).toBe(first + 2);
  });

  test('a filter moved to a backend on another device rebuilds its device-owned state', async () => {
    const one = await open();
    const two = await open();
    const filter = new ColorMatrixFilter();

    disposers.push(() => filter.destroy());

    const { input, output } = targets(TextureFormat.Rgba8Srgb);

    filter.apply(one.backend, input, output);

    const beforeSecondDevice = two.environment.syncPipelineCount();

    filter.apply(two.backend, input, output);

    expect(one.environment.syncPipelineCount()).toBe(1);
    expect(two.environment.syncPipelineCount()).toBe(beforeSecondDevice + 1);
  });

  test('a warm filter pass reuses its bind groups instead of building new ones', async () => {
    const { environment, backend } = await open();
    const filter = new ColorMatrixFilter();
    const { input, output } = targets(TextureFormat.Rgba8Srgb);

    disposers.push(() => filter.destroy());

    filter.apply(backend, input, output);

    const warm = environment.bindGroupCount();

    filter.apply(backend, input, output);
    filter.apply(backend, input, output);

    expect(environment.bindGroupCount()).toBe(warm);
  });

  test('a filter pass rebuilds its bind group when the input view changes', async () => {
    const { environment, backend } = await open();
    const filter = new ColorMatrixFilter();
    const { input, output } = targets(TextureFormat.Rgba8Srgb);
    const other = new RenderTexture(8, 8, { format: TextureFormat.Rgba8Srgb });

    disposers.push(
      () => filter.destroy(),
      () => other.destroy(),
    );

    filter.apply(backend, input, output);

    const warm = environment.bindGroupCount();

    filter.apply(backend, other, output);

    expect(environment.bindGroupCount()).toBeGreaterThan(warm);
  });

  test('a filter alternating between two inputs keeps a bind group for each', async () => {
    const { environment, backend } = await open();
    const filter = new ColorMatrixFilter();
    const { input, output } = targets(TextureFormat.Rgba8Srgb);

    disposers.push(() => filter.destroy());

    filter.apply(backend, input, output);
    filter.apply(backend, output, input);

    const warm = environment.bindGroupCount();

    filter.apply(backend, input, output);
    filter.apply(backend, output, input);

    expect(environment.bindGroupCount()).toBe(warm);
  });

  test('a filter alternating a bound texture keeps recent bind groups, but not without limit', async () => {
    const { environment, backend } = await open();
    const { input, output } = targets(TextureFormat.Rgba8Srgb);
    const filter = new ShaderFilter({ wgsl: 'fn main() {}', uniforms: { uSource: input } });
    const sources = Array.from({ length: 40 }, () => new RenderTexture(8, 8, { format: TextureFormat.Rgba8Srgb }));

    disposers.push(
      () => filter.destroy(),
      () => sources.forEach(source => source.destroy()),
    );

    const run = (count: number): number => {
      const before = environment.bindGroupCount();

      for (const source of sources.slice(0, count)) {
        filter.setUniform('uSource', source);
        filter.apply(backend, input, output);
      }

      return environment.bindGroupCount() - before;
    };

    run(2);
    expect(run(2)).toBe(0);

    run(40);
    expect(run(1)).toBe(1);
  });
});
