import { TileMapNode } from '@codexo/exojs/tilemap';
import { particlesExtension, ParticleSystem } from '@codexo/exojs/vfx';

import { Color } from '#core/Color';
import { materializeRendererBindings } from '#core/extensions/materialize';
import { Matrix } from '#math/Matrix';
import { Rectangle } from '#math/Rectangle';
import { ColorMatrixFilter } from '#rendering/filters/ColorMatrixFilter';
import { Geometry } from '#rendering/geometry/Geometry';
import { Mesh } from '#rendering/mesh/Mesh';
import { OutputTransform } from '#rendering/OutputTransform';
import { NineSliceSprite } from '#rendering/sprite/NineSliceSprite';
import { RepeatingSprite } from '#rendering/sprite/RepeatingSprite';
import { Sprite } from '#rendering/sprite/Sprite';
import { BitmapText, type BmFontData } from '#rendering/text/BitmapText';
import { BmFont } from '#rendering/text/BmFont';
import { RenderTexture } from '#rendering/texture/RenderTexture';
import { Texture } from '#rendering/texture/Texture';
import { BlendModes, ScaleModes, TextureFormat } from '#rendering/types';
import type { WebGpuBackend } from '#rendering/webgpu/WebGpuBackend';

import { createWebGpuOffscreenBackend, createWebGpuTestBackend } from './_backendSetup';
import { singleTileMap, wireTilemapRenderers } from './_tilemapScene';

const size = 64;
const pixel = (data: Uint8ClampedArray, x: number, y: number, width = size): number[] =>
  Array.from(data.subarray((y * width + x) * 4, (y * width + x) * 4 + 4));

describe('WebGPU native multisample render targets', () => {
  let backend: WebGpuBackend;
  const resources: Array<{ destroy(): void }> = [];

  const own = <T extends { destroy(): void }>(resource: T): T => {
    resources.push(resource);

    return resource;
  };

  afterEach(() => {
    for (const resource of resources.splice(0).reverse()) {
      resource.destroy();
    }

    backend?.destroy();
  });

  const setup = async (offscreen = false): Promise<WebGpuBackend> => {
    backend = offscreen ? await createWebGpuOffscreenBackend(size) : await createWebGpuTestBackend(size);
    backend.device.pushErrorScope('validation');

    return backend;
  };

  const valid = async (): Promise<void> => {
    expect((await backend.device.popErrorScope())?.message ?? null).toBeNull();
  };

  const target = (format: TextureFormat.Rgba8 | TextureFormat.Rgba8Srgb | TextureFormat.Rgba16F = TextureFormat.Rgba8): RenderTexture => {
    const output = own(new RenderTexture(size, size, { format }));

    output.sampleCount = 4;

    return output;
  };

  const square = (color: Color, x: number, y: number, width: number, height = width): Sprite => {
    const sprite = own(new Sprite(Texture.white));

    sprite.tint = color;
    sprite.width = width;
    sprite.height = height;
    sprite.position.set(x, y);

    return sprite;
  };

  test.each([TextureFormat.Rgba8, TextureFormat.Rgba8Srgb, TextureFormat.Rgba16F] as const)(
    '%s resolves native edge coverage into the single-sample readback texture',
    async format => {
      await setup();
      const output = target(format);
      const triangle = own(new Mesh({ vertices: new Float32Array([6.25, 4.25, 56.25, 10.25, 12.25, 56.25]) }));
      const partial: number[] = [];

      for (const sampleCount of [1, 4]) {
        output.sampleCount = sampleCount;
        backend.setRenderTarget(output).clear(Color.transparentBlack);
        triangle.render(backend);
        const pixels = await backend.readPixels(output, 0, 0, size, size, format === TextureFormat.Rgba16F ? 'float32' : 'uint8');
        const opaque = format === TextureFormat.Rgba16F ? 1 : 255;
        let count = 0;

        for (let index = 3; index < pixels.length; index += 4) {
          if (pixels[index]! > 0 && pixels[index]! < opaque) {
            count++;
          }
        }

        partial.push(count);
      }

      expect(partial[0]).toBe(0);
      expect(partial[1]).toBeGreaterThan(30);
      expect(output.sampleCount).toBe(4);
      await valid();
    },
  );

  test('flushes batches under their original nested scissor without splitting the pass', async () => {
    await setup();
    const output = target();

    backend.setRenderTarget(output).clear(Color.black);

    // Grow the transform and instance buffers before measuring clip boundaries.
    for (let i = 0; i < 8; i++) {
      backend.draw(square(Color.white, 0, 0, size));
    }

    backend.flush().resetStats().clear(Color.black);
    backend.draw(square(Color.red, 0, 0, size));
    backend.pushScissorRect(new Rectangle(8, 0, 32, size));
    backend.draw(square(Color.green, 0, 0, size));
    backend.pushScissorRect(new Rectangle(24, 0, 32, size));
    backend.draw(square(Color.blue, 0, 0, size));
    backend.pushScissorRect(new Rectangle(0, 0, 4, size));
    backend.draw(square(Color.white, 0, 0, size));
    backend.popScissorRect().popScissorRect();
    backend.draw(square(Color.white, 0, 32, size));
    backend.popScissorRect();
    backend.draw(square(Color.blue, 48, 0, 16));
    backend.flush();

    const passes = backend.stats.encoderRenderPasses;
    const pixels = await backend.readPixels(output, 0, 0, size, size);

    expect(pixel(pixels, 4, 8)).toEqual([255, 0, 0, 255]);
    expect(pixel(pixels, 16, 8)).toEqual([0, 255, 0, 255]);
    expect(pixel(pixels, 32, 8)).toEqual([0, 0, 255, 255]);
    expect(pixel(pixels, 16, 48)).toEqual([255, 255, 255, 255]);
    expect(pixel(pixels, 44, 48)).toEqual([255, 0, 0, 255]);
    expect(pixel(pixels, 56, 8)).toEqual([0, 0, 255, 255]);
    expect(passes).toBe(1);
    await valid();
  });

  test('preserves earlier draws through scissor, sampling, and readback pass boundaries', async () => {
    await setup();
    const output = target();
    const red = square(Color.red, 4, 4, 16);
    const green = square(Color.green, 32, 4, 16);

    backend.setRenderTarget(output).clear(Color.black);
    red.render(backend);
    backend.pushScissorRect(new Rectangle(0, 0, size, size));
    green.render(backend);
    backend.popScissorRect();

    const before = await backend.readPixels(output, 0, 0, size, size);

    expect(pixel(before, 12, 12)).toEqual([255, 0, 0, 255]);
    expect(pixel(before, 40, 12)).toEqual([0, 255, 0, 255]);

    const copy = target();
    const shown = own(new Sprite(output));

    backend.setRenderTarget(copy).clear(Color.black);
    shown.render(backend);
    const sampled = await backend.readPixels(copy, 0, 0, size, size);

    expect(sampled).toEqual(before);
    await valid();
  });

  test('loads resolved contents when switching from one sample to four and back', async () => {
    await setup();
    const output = target();
    const red = square(Color.red, 4, 4, 16);
    const green = square(Color.green, 32, 4, 16);

    output.sampleCount = 1;
    backend.setRenderTarget(output).clear(Color.black);
    red.render(backend);
    backend.flushPending();

    output.sampleCount = 4;
    green.render(backend);
    let pixels = await backend.readPixels(output, 0, 0, size, size);

    expect(pixel(pixels, 12, 12)).toEqual([255, 0, 0, 255]);
    expect(pixel(pixels, 40, 12)).toEqual([0, 255, 0, 255]);

    output.sampleCount = 1;
    backend.passCoordinator.acquirePass();
    pixels = await backend.readPixels(output, 0, 0, size, size);
    expect(pixel(pixels, 12, 12)).toEqual([255, 0, 0, 255]);
    expect(pixel(pixels, 40, 12)).toEqual([0, 255, 0, 255]);
    await valid();
  });

  test('clips multisampled color using compatible stencil coverage', async () => {
    await setup();
    const output = target();
    const red = square(Color.red, 0, 0, size);
    const clip = own(
      new Geometry({
        attributes: [{ name: 'a_position', size: 2, type: 'f32', normalized: false, offset: 0 }],
        vertexData: new Float32Array([8, 8, 56, 8, 8, 56]),
        stride: 8,
      }),
    );

    backend.setRenderTarget(output).clear(Color.black);
    backend.pushStencilClip(clip, Matrix.identity);
    backend.draw(red);
    backend.popStencilClip();

    const pixels = await backend.readPixels(output, 0, 0, size, size);

    expect(pixel(pixels, 16, 16)).toEqual([255, 0, 0, 255]);
    expect(pixel(pixels, 48, 48)).toEqual([0, 0, 0, 255]);
    await valid();
  });

  for (const change of ['sample-count', 'size'] as const) {
    test(`restores nested active clips after a target ${change} change`, async () => {
      await setup();
      const output = target();
      const red = square(Color.red, 0, 0, size);
      const green = square(Color.green, 0, 0, size);
      const blue = square(Color.blue, 0, 0, size);
      const outer = own(
        new Geometry({
          attributes: [{ name: 'a_position', size: 2, type: 'f32', normalized: false, offset: 0 }],
          vertexData: new Float32Array([0, 0, 40, 0, 0, 64, 40, 0, 40, 64, 0, 64]),
          stride: 8,
        }),
      );
      const inner = own(
        new Geometry({
          attributes: [{ name: 'a_position', size: 2, type: 'f32', normalized: false, offset: 0 }],
          vertexData: new Float32Array([0, 0, 64, 0, 0, 24, 64, 0, 64, 24, 0, 24]),
          stride: 8,
        }),
      );

      backend.setRenderTarget(output).clear(Color.black);
      backend.pushStencilClip(outer, Matrix.identity);
      backend.pushStencilClip(inner, new Matrix(1, 0, 0, 0, 1, 12));
      backend.draw(red).flushPending();

      if (change === 'sample-count') {
        backend.pushScissorRect(new Rectangle(0, 12, 32, 12));
        output.sampleCount = 1;
      } else {
        output.setSize(80, 64);
      }

      backend.draw(green);
      let pixels = await backend.readPixels(output, 0, 0, output.width, output.height);

      expect(pixel(pixels, 24, 20, output.width)).toEqual([0, 255, 0, 255]);
      expect(pixel(pixels, 48, 20, output.width)).toEqual([0, 0, 0, 255]);
      expect(pixel(pixels, 24, 44, output.width)).toEqual([0, 0, 0, 255]);

      if (change === 'sample-count') {
        backend.popScissorRect();
        backend.draw(green);
        pixels = await backend.readPixels(output, 0, 0, output.width, output.height);
        expect(pixel(pixels, 24, 30, output.width)).toEqual([0, 255, 0, 255]);
      }

      backend.popStencilClip();
      backend.draw(blue);
      pixels = await backend.readPixels(output, 0, 0, output.width, output.height);
      expect(pixel(pixels, 24, 44, output.width)).toEqual([0, 0, 255, 255]);
      expect(pixel(pixels, 48, 20, output.width)).toEqual([0, 0, 0, 255]);
      backend.popStencilClip();
      await valid();
    });
  }

  test('supports filters, alpha masks, backdrop composition, and output transforms on four-sample destinations', async () => {
    await setup();
    const source = target();
    const output = target();
    const mask = target();
    const filter = own(new ColorMatrixFilter());
    const transform = own(new OutputTransform());

    backend.setRenderTarget(source).clear(Color.red).flushPending();
    filter.apply(backend, source, output);
    expect(pixel(await backend.readPixels(output, 0, 0, size, size), 32, 32)).toEqual([255, 0, 0, 255]);

    backend
      .setRenderTarget(mask)
      .clear(new Color(255, 255, 255, 0.5))
      .flushPending();
    backend.setRenderTarget(output).clear(Color.black);
    backend.composeWithAlphaMask(source, mask, 0, 0, size, size, BlendModes.Normal);
    const masked = pixel(await backend.readPixels(output, 0, 0, size, size), 32, 32);

    expect(masked[0]).toBeGreaterThanOrEqual(127);
    expect(masked[0]).toBeLessThanOrEqual(129);
    expect(masked.slice(1)).toEqual([0, 0, 255]);

    backend.setRenderTarget(output).clear(Color.green);
    backend.composeWithBackdropBlend(source, 0, 0, size, size, BlendModes.Darken);
    expect(pixel(await backend.readPixels(output, 0, 0, size, size), 32, 32)).toEqual([0, 0, 0, 255]);

    transform.present(backend, source, false, Color.black, output);
    expect(pixel(await backend.readPixels(output, 0, 0, size, size), 32, 32)).toEqual([255, 0, 0, 255]);
    await valid();
  });

  test('renders text, scalable sprites, particles, and tilemaps with matching pipelines', async () => {
    await setup();
    materializeRendererBindings(backend, particlesExtension.renderers!);
    wireTilemapRenderers(backend);
    const output = target();
    const texture = own(Texture.fromColor(Color.white, 16));
    const data: BmFontData = {
      pages: ['atlas'],
      chars: new Map([[65, { x: 0, y: 0, width: 16, height: 16, xOffset: 0, yOffset: 0, xAdvance: 16, page: 0 }]]),
      kernings: new Map(),
      lineHeight: 16,
      base: 16,
    };
    const text = own(new BitmapText('A', new BmFont(data, [texture])));
    const nine = own(new NineSliceSprite(texture, { slices: 4, width: 16, height: 16 }));
    const repeating = own(new RepeatingSprite(texture, { width: 16, height: 16 }));
    const particles = own(new ParticleSystem(texture, { capacity: 1 }));
    const tilemap = own(new TileMapNode(singleTileMap(texture)));

    nine.position.set(20, 0);
    repeating.position.set(40, 0);
    particles.emit();
    particles.position.set(8, 40);
    tilemap.position.set(24, 32);
    backend.setRenderTarget(output).clear(Color.black);

    for (const node of [text, nine, repeating, particles, tilemap]) {
      node.render(backend);
    }

    const pixels = await backend.readPixels(output, 0, 0, size, size);

    for (const [x, y] of [
      [8, 8],
      [28, 8],
      [48, 8],
      [8, 40],
      [32, 40],
    ]) {
      expect(pixel(pixels, x!, y!)).toEqual([255, 255, 255, 255]);
    }

    await valid();
  });

  test('resolves mip zero before generating mipmaps and recreates attachments on an offscreen surface', async () => {
    await setup(true);
    const mipmapped = own(new RenderTexture(size, size, { generateMipMap: true, scaleMode: ScaleModes.LinearMipmapLinear }));
    const output = target();

    mipmapped.sampleCount = 4;
    backend.setRenderTarget(mipmapped).clear(Color.red).flushPending();
    const shown = own(new Sprite(mipmapped));

    shown.width = 16;
    shown.height = 16;
    backend.setRenderTarget(output).clear(Color.black);
    shown.render(backend);
    expect(pixel(await backend.readPixels(output, 0, 0, size, size), 8, 8)).toEqual([255, 0, 0, 255]);

    mipmapped.setSize(32, 24);
    backend.setRenderTarget(mipmapped).clear(Color.green).flushPending();
    expect(pixel(await backend.readPixels(mipmapped, 0, 0, 32, 24), 16, 12, 32)).toEqual([0, 255, 0, 255]);
    await valid();
  });
});
