import { afterEach, describe, expect, test, vi } from 'vitest';

import { Color } from '#core/Color';
import type { Drawable } from '#rendering/Drawable';
import { ColorMatrixFilter } from '#rendering/filters/ColorMatrixFilter';
import { Mesh } from '#rendering/mesh/Mesh';
import { OutputTransform } from '#rendering/OutputTransform';
import { NineSliceSprite } from '#rendering/sprite/NineSliceSprite';
import { RepeatingSprite } from '#rendering/sprite/RepeatingSprite';
import { Sprite } from '#rendering/sprite/Sprite';
import { RenderTexture } from '#rendering/texture/RenderTexture';
import { Texture } from '#rendering/texture/Texture';
import { BlendModes } from '#rendering/types';
import type { WebGpuBackend } from '#rendering/webgpu/WebGpuBackend';

import { createMockBackend, createMockWebGpuEnvironment, type MockWebGpuEnvironment } from './webgpuMockEnvironment';

describe('WebGPU multisample pipeline selection', () => {
  let environment: MockWebGpuEnvironment | null = null;
  let backend: WebGpuBackend | null = null;
  const disposers: Array<() => void> = [];

  afterEach(() => {
    backend?.destroy();

    for (const dispose of disposers.splice(0)) {
      dispose();
    }

    environment?.restore();
  });

  const setup = async () => {
    environment = createMockWebGpuEnvironment();
    backend = await createMockBackend(environment);
    const output = new RenderTexture(32, 32);
    const input = new RenderTexture(32, 32);
    const pipeline = vi.spyOn(backend.device, 'createRenderPipeline');

    output.sampleCount = 4;
    disposers.push(
      () => output.destroy(),
      () => input.destroy(),
    );

    return { gpu: backend, output, input, pipeline };
  };

  const drawers: Array<[string, (texture: Texture) => Drawable]> = [
    ['sprite', texture => new Sprite(texture)],
    ['mesh', texture => new Mesh({ vertices: new Float32Array([0, 0, 16, 0, 0, 16]), texture })],
    ['nine-slice', texture => new NineSliceSprite(texture, { slices: 0, width: 16, height: 16 })],
    ['repeating sprite', texture => new RepeatingSprite(texture, { width: 16, height: 16 })],
  ];

  test.each(drawers)('%s uses and reuses a four-sample pipeline independently of prewarmed pipelines', async (_name, create) => {
    const { gpu, output, pipeline } = await setup();
    const sprite = create(Texture.white);

    disposers.push(() => sprite.destroy());

    const render = (): void => {
      gpu.setRenderTarget(output).clear();
      sprite.render(gpu);
      gpu.flushPending();
    };

    render();
    expect(pipeline.mock.calls.some(([descriptor]) => descriptor.multisample?.count === 4)).toBe(true);
    const count = pipeline.mock.calls.length;

    output.sampleCount = 1;
    render();
    output.sampleCount = 4;
    render();

    expect(pipeline.mock.calls.filter(([descriptor]) => descriptor.multisample?.count === 4)).toHaveLength(1);
    expect(pipeline.mock.calls.length).toBeGreaterThanOrEqual(count);
  });

  test('filter output caches the destination format and sample count together', async () => {
    const { gpu, input, output, pipeline } = await setup();
    const filter = new ColorMatrixFilter();

    disposers.push(() => filter.destroy());
    filter.apply(gpu, input, output);
    expect(pipeline.mock.calls.at(-1)?.[0].multisample?.count).toBe(4);

    output.sampleCount = 1;
    filter.apply(gpu, input, output);
    expect(pipeline.mock.calls.at(-1)?.[0].multisample?.count ?? 1).toBe(1);

    output.sampleCount = 4;
    filter.apply(gpu, input, output);
    expect(pipeline.mock.calls).toHaveLength(2);
  });

  test('the output transform compiles for the explicitly requested destination sample count', async () => {
    const { gpu, input, output, pipeline } = await setup();
    const transform = new OutputTransform();

    disposers.push(() => transform.destroy());
    transform.present(gpu, input, false, Color.black, output);
    expect(pipeline.mock.calls.at(-1)?.[0].multisample?.count).toBe(4);

    transform.present(gpu, input, false, Color.black);
    expect(pipeline.mock.calls.at(-1)?.[0].multisample?.count ?? 1).toBe(1);
  });

  test('alpha-mask composition uses a sample-compatible pipeline on its destination', async () => {
    const { gpu, input, output, pipeline } = await setup();

    gpu.setRenderTarget(output).clear();
    gpu.composeWithAlphaMask(input, input, 0, 0, 32, 32, BlendModes.Normal);
    expect(pipeline.mock.calls.at(-1)?.[0].multisample?.count).toBe(4);
  });
});
