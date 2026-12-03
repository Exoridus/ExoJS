import {
  type Application,
  BlurFilter,
  Color,
  Container,
  Graphics,
  Mesh,
  Rectangle,
  RenderingContext,
  RenderTexture,
  Signal,
  Sprite,
  TextureFormat,
} from '@codexo/exojs';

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
  // Independent native reference: one target, the same local view and one
  // cropped Sprite. No recipe code generates this expected image.
  const referenceTarget = new RenderTexture(132, 42, { format: TextureFormat.Rgba8Srgb });
  const reference = new Container();
  const display = new Sprite(referenceTarget);

  referenceTarget.view.setCenter(48, 29);
  display.setTextureFrame(new Rectangle(1, 1, 130, 40)).setPosition(-17, 9);
  reference.addChild(display);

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

export const expectLocalCaptureFrame = (actual: Uint8Array | Uint8ClampedArray, expected: Uint8Array | Uint8ClampedArray): void => {
  expect(actual.length).toBe(expected.length);
  let largestError = 0;
  let worstIndex = 0;
  let differingChannels = 0;
  let coloured = 0;

  for (let index = 0; index < actual.length; index++) {
    const error = Math.abs(actual[index]! - expected[index]!);

    if (error > largestError) {
      largestError = error;
      worstIndex = index;
    }

    if (error > 2) {
      differingChannels++;
    }

    if (index % 4 !== 3 && expected[index]! > 10) {
      coloured++;
    }
  }

  expect(coloured).toBeGreaterThan(1000);
  // At most two encoded byte values accommodate backend UNORM rounding;
  // every pixel, including both internal strip seams, participates.
  const pixelStart = worstIndex - (worstIndex % 4);
  const pixel = pixelStart / 4;

  if (largestError > 2) {
    console.info('Local capture pixel difference', {
      differingChannels,
      pixel: [pixel % localCaptureSize, Math.floor(pixel / localCaptureSize)],
      actual: Array.from(actual.subarray(pixelStart, pixelStart + 4)),
      expected: Array.from(expected.subarray(pixelStart, pixelStart + 4)),
    });
  }

  expect(largestError).toBeLessThanOrEqual(2);
};
