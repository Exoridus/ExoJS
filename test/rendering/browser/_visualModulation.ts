import { Color } from '#core/Color';
import { Rectangle } from '#math/Rectangle';
import { Container } from '#rendering/Container';
import { ColorMatrixFilter } from '#rendering/filters/ColorMatrixFilter';
import { SpriteMaterial } from '#rendering/material/SpriteMaterial';
import { Graphics } from '#rendering/primitives/Graphics';
import type { RenderBackend } from '#rendering/RenderBackend';
import { RenderingContext } from '#rendering/RenderingContext';
import { RetainedContainer } from '#rendering/RetainedContainer';
import { Shader } from '#rendering/shader/Shader';
import { Sprite } from '#rendering/sprite/Sprite';
import { RenderTexture } from '#rendering/texture/RenderTexture';
import { Texture } from '#rendering/texture/Texture';
import { BlendModes } from '#rendering/types';

const whiteTexture = (): Texture =>
  Texture.fromPixels({
    colorSpace: 'linear-srgb',
    alphaMode: 'straight',
    levels: [{ width: 16, height: 16, data: new Uint8Array(16 * 16 * 4).fill(255) }],
  });

const passThroughMaterial = (): SpriteMaterial =>
  new SpriteMaterial({
    shader: new Shader({
      glsl: {
        fragment: `#version 300 es
precision highp float;
in vec2 v_texcoord;
in vec4 v_color;
out vec4 fragColor;
void main() { fragColor = sampleBase(v_textureSlot, v_texcoord) * v_color; }`,
      },
      wgsl: `@fragment fn fragmentMain(input: VertexOutput) -> @location(0) vec4<f32> {
  return sampleBase(input.textureSlot, input.texcoord) * input.color;
}`,
    }),
  });

const nearPixel = (actual: Uint8ClampedArray, expected: readonly number[], tolerance = 1): void => {
  expect(actual).toHaveLength(4);

  for (let channel = 0; channel < 4; channel++) {
    expect(Math.abs(actual[channel]! - expected[channel]!)).toBeLessThanOrEqual(tolerance);
  }
};

/** Analytical premultiplied-alpha equations, independent of engine blend helpers. */
export const visualModulationSuite = (createBackend: () => Promise<RenderBackend>): void => {
  test.each([
    ['none', 1],
    ['rectangle', 1],
    ['alpha', 1],
    ['none', 0.5],
    ['rectangle', 0.5],
    ['alpha', 0.5],
  ] as const)('backdrop composition preserves %s masking (opacity=%s)', async (maskKind, opacity) => {
    const backend = await createBackend();
    const context = new RenderingContext(backend);
    const target = new RenderTexture(32, 32);
    const white = whiteTexture();
    const grayBytes = new Uint8Array(32 * 32 * 4).fill(128);

    for (let index = 3; index < grayBytes.length; index += 4) {
      grayBytes[index] = 255;
    }

    const gray = Texture.fromPixels({
      colorSpace: 'linear-srgb',
      alphaMode: 'straight',
      levels: [{ width: 32, height: 32, data: grayBytes }],
    });
    const root = new Container();
    const group = new Sprite(white).setTint(Color.blue);
    let mask: Rectangle | Texture | null = null;

    if (maskKind === 'rectangle') {
      mask = new Rectangle(0, 0, 8, 16);
    } else if (maskKind === 'alpha') {
      const coverage = new Uint8Array(16 * 16 * 4).fill(255);

      for (let index = 3; index < coverage.length; index += 4) {
        coverage[index] = 128;
      }

      mask = Texture.fromPixels({ colorSpace: 'linear-srgb', alphaMode: 'straight', levels: [{ width: 16, height: 16, data: coverage }] });
    }

    group.blendMode = BlendModes.Darken;
    group.groupOpacity = opacity;
    group.cacheAsTexture = true;
    group.mask = mask;
    root.addChild(new Sprite(gray), group);

    try {
      for (let frame = 0; frame < 3; frame++) {
        context.renderTo(root, { target, clear: Color.transparentBlack });
        backend.flush();
        // B(Cs,Cd)=min(Cs,Cd); C=A*B+(1-A)*Cd over an opaque backdrop.
        // Coverage multiplies the source alpha before this blend operation.
        const coverage = opacity * (maskKind === 'alpha' ? 128 / 255 : 1);
        const attenuated = Math.round(128 * (1 - coverage));
        const expected = [attenuated, attenuated, 128, 255];
        nearPixel(await backend.readPixels(target, 4, 8, 1, 1), expected);
        nearPixel(await backend.readPixels(target, 12, 8, 1, 1), maskKind === 'rectangle' ? [128, 128, 128, 255] : expected);
      }
    } finally {
      root.destroy();
      mask?.destroy();
      white.destroy();
      gray.destroy();
      target.destroy();
      context.destroy();
      backend.destroy();
    }
  });

  test.each([false, true])('translated retained owner preserves world-space masking (opacity=%s)', async composed => {
    const backend = await createBackend();
    const context = new RenderingContext(backend);
    const target = new RenderTexture(128, 64);
    const texture = whiteTexture();
    const root = new Container();
    const group = new RetainedContainer().setPosition(40, 20);
    const mask = new Rectangle(42, 22, 12, 12);
    group.mask = mask;
    group.groupOpacity = composed ? 0.5 : 1;
    group.addChild(new Sprite(texture));
    root.addChild(group);

    try {
      for (let frame = 0; frame < 3; frame++) {
        context.renderTo(root, { target, clear: Color.transparentBlack });
        backend.flush();
        const coverage = composed ? 128 : 255;
        nearPixel(await backend.readPixels(target, 44, 24, 1, 1), [coverage, coverage, coverage, coverage]);
        nearPixel(await backend.readPixels(target, 40, 20, 1, 1), [0, 0, 0, 0]);
      }
    } finally {
      root.destroy();
      mask.destroy();
      texture.destroy();
      target.destroy();
      context.destroy();
      backend.destroy();
    }
  });

  test.each([false, true])('inherited alpha and composite opacity differ at overlap (cached=%s)', async cached => {
    const backend = await createBackend();
    const context = new RenderingContext(backend);
    const target = new RenderTexture(32, 32);
    const texture = whiteTexture();
    const group = new Container();
    group.cacheAsTexture = cached;
    group.addChild(new Sprite(texture).setTint(Color.red), new Sprite(texture).setPosition(8, 0).setTint(Color.blue));

    const pixel = async (x: number): Promise<Uint8ClampedArray> => {
      context.renderTo(group, { target, clear: Color.transparentBlack });
      backend.flush();

      return backend.readPixels(target, x, 8, 1, 1);
    };

    try {
      group.alpha = 0.5;

      // Blue over red: C=(.25,0,.5), A=.5+.5*(1-.5)=.75.
      for (let frame = 0; frame < 5; frame++) {
        nearPixel(await pixel(12), [64, 0, 128, 192]);
      }

      nearPixel(await pixel(4), [128, 0, 0, 128]);
      group.alpha = 1;
      group.groupOpacity = 0.5;

      // The opaque composite is blue at the overlap, faded only once.
      for (let frame = 0; frame < 5; frame++) {
        nearPixel(await pixel(12), [0, 0, 128, 128]);
      }

      nearPixel(await pixel(4), [128, 0, 0, 128]);
      group.groupOpacity = 0.25;
      nearPixel(await pixel(12), [0, 0, 64, 64]);
    } finally {
      group.destroy();
      texture.destroy();
      target.destroy();
      context.destroy();
      backend.destroy();
    }
  });

  test('nested retained modulation reaches native meshes and custom sprite materials after sparse changes', async () => {
    const backend = await createBackend();
    const context = new RenderingContext(backend);
    const target = new RenderTexture(32, 32);
    const texture = whiteTexture();
    const material = passThroughMaterial();
    const root = new RetainedContainer();
    const parent = new Sprite(texture);
    parent.material = material;
    const shape = new Graphics();
    shape.fillColor = Color.white;
    shape.drawRectangle(0, 0, 16, 16);
    shape.setPosition(16, 0);
    parent.addChild(shape);
    root.addChild(parent);

    const check = async (expected: readonly number[]): Promise<void> => {
      context.renderTo(root, { target, clear: Color.transparentBlack });
      backend.flush();
      nearPixel(await backend.readPixels(target, 8, 8, 1, 1), expected);
      nearPixel(await backend.readPixels(target, 24, 8, 1, 1), expected);
    };

    try {
      for (let frame = 0; frame < 4; frame++) {
        await check([255, 255, 255, 255]);
      }

      root.modulate = Color.red;
      parent.alpha = 0.5;

      for (let frame = 0; frame < 3; frame++) {
        await check([128, 0, 0, 128]);
      }

      root.modulate = new Color(128, 128, 128);
      parent.modulate = new Color(128, 128, 128);
      parent.alpha = 1;
      // sRGB 128 -> linear .2158605; squared -> .0465958 -> UNORM byte12.
      await check([12, 12, 12, 255]);
    } finally {
      root.destroy();
      material.destroy();
      texture.destroy();
      target.destroy();
      context.destroy();
      backend.destroy();
    }
  });

  test.each(['rectangle', 'alpha'] as const)('composite opacity follows filters and respects %s masks', async maskKind => {
    const backend = await createBackend();
    const context = new RenderingContext(backend);
    const target = new RenderTexture(32, 32);
    const texture = whiteTexture();
    const group = new Container();
    const filter = new ColorMatrixFilter().tint(Color.green);
    const mask = maskKind === 'rectangle' ? new Rectangle(0, 0, 8, 16) : whiteTexture();
    group.addChild(new Sprite(texture), new Sprite(texture).setPosition(8, 0));
    group.filters = [filter];
    group.mask = mask;
    group.alpha = 0.5;
    group.groupOpacity = 0.5;

    try {
      context.renderTo(group, { target, clear: Color.transparentBlack });
      backend.flush();
      nearPixel(await backend.readPixels(target, 4, 8, 1, 1), [0, 64, 0, 64]);

      if (maskKind === 'rectangle') {
        nearPixel(await backend.readPixels(target, 12, 8, 1, 1), [0, 0, 0, 0]);
      } else {
        nearPixel(await backend.readPixels(target, 12, 8, 1, 1), [0, 96, 0, 96]);
      }
    } finally {
      group.destroy();
      mask.destroy();
      filter.destroy();
      texture.destroy();
      target.destroy();
      context.destroy();
      backend.destroy();
    }
  });
};
