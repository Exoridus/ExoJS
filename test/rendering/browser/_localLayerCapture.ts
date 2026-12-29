import { type Application, Color, Signal } from '@codexo/exojs';
import { Rectangle } from '@codexo/exojs/math';
import { BlurFilter, Container, Graphics, Mesh, RenderingContext, RenderTexture, Sprite, TextureFormat } from '@codexo/exojs/rendering';

import type { RenderBackend } from '#rendering/RenderBackend';

import { LocalLayerCapture } from '../../../examples/guides/render-targets/local-layer-capture';

export const localCaptureSize = 192;
export const localCaptureCases = ['translucent order', 'fractional placement', 'mirrored placement', 'masked blur'] as const;

type CaptureCase = (typeof localCaptureCases)[number];

export const createLocalCaptureFixture = (backend: RenderBackend, kind: CaptureCase = 'translucent order', app?: Application) => {
  const context = app?.rendering ?? new RenderingContext(backend);
  const owner = app ?? { rendering: context, onBackendLost: new Signal(), onBackendRestored: new Signal() };
  const source = new Container();
  const shapes = new Graphics();
  const bounds = { x: -17, y: 9, width: 130, height: 40 };
  const blur = kind === 'masked blur' ? new BlurFilter({ strength: 1.5 }) : null;
  const mask = kind === 'masked blur' ? new Rectangle(-13, 11, 122, 36) : null;

  source.preserveDrawOrder = true;
  shapes.fillColor = new Color(0x365a7b, 0.65);
  shapes.drawRectangle(-21, 5, 138, 48);
  shapes.fillColor = new Color(0xed9a48, 0.4);
  shapes.drawRectangle(9, 15, 86, 28);
  shapes.fillColor = new Color(0x89d3b4, 0.75);
  shapes.drawRectangle(44, 7, 7, 45);
  shapes.drawRectangle(108, 7, 7, 45);
  source.addChild(shapes);

  if (blur !== null) {
    shapes.filters = [blur];
    shapes.mask = mask;
  }

  const capture = new LocalLayerCapture(owner, source, {
    bounds,
    tileWidth: 64,
    maxTextureBytes: 24 * 1024,
    sourceOwnership: 'borrowed',
  });
  // Capture the source once, independently of the recipe. A monolithic
  // display quad cannot be a byte-level reference for several transformed
  // quads: fixed-point edge coverage and interpolation change when an edge
  // is subdivided. Sample this one texture through the fixture's explicit
  // strip layout so the frame comparison uses equivalent raster geometry.
  const referenceTarget = new RenderTexture(132, 42, { format: TextureFormat.Rgba8Srgb });
  const reference = new Container();
  const strips = [
    { offset: 0, width: 64 },
    { offset: 64, width: 64 },
    { offset: 128, width: 2 },
  ] as const;

  referenceTarget.view.setCenter(48, 29);

  for (const { offset, width } of strips) {
    const display = new Sprite(referenceTarget);

    display.setTextureFrame(new Rectangle(offset + 1, 1, width, 40)).setPosition(-17 + offset, 9);
    reference.addChild(display);
  }

  for (const node of [capture.node, reference]) {
    if (kind === 'fractional placement' || kind === 'masked blur') {
      node.setPosition(35.25, 50.625).setScale(1.1, 1.05);
    } else if (kind === 'mirrored placement') {
      node.setPosition(160.25, 20.5).setScale(-0.85, 1.2).setRotation(3);
    } else {
      node.setPosition(35, 50);
    }
  }

  return {
    owner,
    context,
    source,
    capture,
    reference,
    retint(color: Color): void {
      for (const child of shapes.children) {
        if (child instanceof Mesh) {
          child.tint = color;
        }
      }
    },
    prepare(): void {
      context.renderTo(source, { target: referenceTarget, clear: Color.transparentBlack });

      expect(capture.prepare(context)).toBe(true);
    },
    async expectCapturedPixels(): Promise<void> {
      const full = await context.readPixels(referenceTarget);

      expect(capture.node.children).toHaveLength(strips.length);

      for (const [index, { offset, width }] of strips.entries()) {
        const captured = (capture.node.children[index] as Sprite).texture as RenderTexture;
        const expected = new Uint8ClampedArray((width + 2) * 42 * 4);

        for (let row = 0; row < 42; row++) {
          const start = (row * full.width + offset) * 4;

          expected.set(full.data.subarray(start, start + (width + 2) * 4), row * (width + 2) * 4);
        }

        // The raw comparison includes every gutter pixel. It establishes
        // capture fidelity independently of display tessellation and the
        // different texture extents used by the frame reference.
        const actual = await context.readPixels(captured);

        expect(actual.width).toBe(width + 2);
        expect(actual.height).toBe(42);
        expectLocalCapturePixels(actual.data, expected, width + 2);
      }
    },
    destroy(): void {
      capture.destroy();
      reference.destroy();
      referenceTarget.destroy();
      source.destroy();
      blur?.destroy();
      mask?.destroy();

      if (app === undefined) {
        context.destroy();
        owner.onBackendLost.destroy();
        owner.onBackendRestored.destroy();
      }
    },
  };
};

const expectLocalCapturePixels = (
  actual: Uint8Array | Uint8ClampedArray,
  expected: Uint8Array | Uint8ClampedArray,
  width: number,
): void => {
  expect(actual.length).toBe(expected.length);
  let largestError = 0;
  let worstIndex = 0;
  let differingChannels = 0;

  for (let index = 0; index < actual.length; index++) {
    const error = Math.abs(actual[index]! - expected[index]!);

    if (error > largestError) {
      largestError = error;
      worstIndex = index;
    }

    if (error > 2) {
      differingChannels++;
    }
  }

  // At most two encoded byte values accommodate backend UNORM rounding;
  // every pixel, including both internal strip seams, participates.
  const pixelStart = worstIndex - (worstIndex % 4);
  const pixel = pixelStart / 4;

  if (largestError > 2) {
    console.info('Local capture pixel difference', {
      differingChannels,
      pixel: [pixel % width, Math.floor(pixel / width)],
      actual: Array.from(actual.subarray(pixelStart, pixelStart + 4)),
      expected: Array.from(expected.subarray(pixelStart, pixelStart + 4)),
    });
  }

  expect(largestError).toBeLessThanOrEqual(2);
};

export const expectLocalCaptureFrame = (actual: Uint8Array | Uint8ClampedArray, expected: Uint8Array | Uint8ClampedArray): void => {
  let coloured = 0;

  for (let index = 0; index < expected.length; index++) {
    if (index % 4 !== 3 && expected[index]! > 10) {
      coloured++;
    }
  }

  expect(coloured).toBeGreaterThan(1000);
  expectLocalCapturePixels(actual, expected, localCaptureSize);
};
