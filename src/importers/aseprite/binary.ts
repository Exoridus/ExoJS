import { Codec } from '#core/Codec';
import type { AssetFactory } from '#assets/AssetFactory';
import { type AssetSourceCodec, binarySourceCodec } from '#assets/AssetSourceCodec';
import { AssetType } from '#assets/AssetType';
import type { Extension } from '#core/extensions/Extension';
import type { Rgba8TextureLevel } from '#rendering/texture/pixelPayload';
import { Texture } from '#rendering/texture/Texture';

import type { AsepriteFrameData, AsepriteMeta } from './AsepriteData';
import { asepriteBinaryFormat } from './asepriteFormat';
import { AsepriteFormatError } from './AsepriteFormatError';
import { AsepriteSheet } from './AsepriteSheet';
import { blendAseprite } from './blendAseprite';
import { type AsepriteDocument, readAsepriteDocument } from './readAsepriteDocument';

/** A native document flattened to one straight-alpha sRGB atlas, with untrimmed frame rectangles. */
export interface AsepriteBinarySource {
  readonly atlas: Rgba8TextureLevel;
  readonly frames: AsepriteFrameData[];
  readonly meta: Pick<AsepriteMeta, 'frameTags' | 'slices' | 'layers'>;
}

type Frame = AsepriteDocument['frames'][number];

const composite = (doc: AsepriteDocument, frame: Frame, layers: AsepriteDocument['roots'], target: Uint8Array): void => {
  const { w, h, stride, transparent } = doc;
  const { cels, palette } = frame;
  const ordered = layers.some(layer => (cels.get(layer.index)?.z ?? 0) !== 0)
    ? [...layers].sort((a, b) => {
        const az = cels.get(a.index)?.z ?? 0;
        const bz = cels.get(b.index)?.z ?? 0;

        return a.index + az - b.index - bz || az - bz;
      })
    : layers;

  for (const layer of ordered) {
    if (!layer.visible || !layer.opacity) {
      continue;
    }

    if (layer.children) {
      const group = new Uint8Array(w * h * 4);
      composite(doc, frame, layer.children, group);

      for (let i = 0; i < group.length; i += 4) {
        blendAseprite(target, i, layer.mode, layer.opacity, group, i);
      }

      continue;
    }

    const cel = cels.get(layer.index);

    if (!cel) {
      continue;
    }

    const { x, y, image } = cel;
    const opacity = Math.round((layer.opacity * cel.opacity) / 255);
    const right = Math.min(w, x + image.w);
    const bottom = Math.min(h, y + image.h);

    for (let row = Math.max(0, y); row < bottom; row++) {
      for (let column = Math.max(0, x); column < right; column++) {
        const dest = (row * w + column) * 4;
        const pos = ((row - y) * image.w + column - x) * stride;

        if (stride === 1) {
          const index = image.bytes[pos] ?? 0;

          if (index !== transparent || layer.background) {
            blendAseprite(target, dest, layer.mode, opacity, palette.rgba, index * 4);
          }
        } else {
          blendAseprite(target, dest, layer.mode, opacity, image.bytes, pos, stride === 2);
        }
      }
    }
  }
};

const codec: AssetSourceCodec<AsepriteBinarySource, ArrayBuffer> = {
  ...binarySourceCodec,
  async decode(bytes, context) {
    const { locator, signal } = context;
    signal?.throwIfAborted();
    const document = readAsepriteDocument(new Uint8Array(bytes), locator);
    const { width, height, w, h, columns, meta } = document;
    const data = new Uint8Array(width * height * 4);
    const canvas = new Uint8Array(w * h * 4);
    const frames: AsepriteFrameData[] = [];

    for (const [index, frame] of document.frames.entries()) {
      for (const { image, background } of frame.cels.values()) {
        if (image.compressed) {
          const expected = image.w * image.h * document.stride;

          try {
            image.bytes = await Codec.decompress(image.bytes, 'deflate', expected);
          } catch (error) {
            signal?.throwIfAborted();

            throw new AsepriteFormatError(locator, `invalid compressed cel at frame ${index}: ${String(error)}`);
          }

          signal?.throwIfAborted();

          if (image.bytes.byteLength !== expected) {
            throw new AsepriteFormatError(locator, `truncated compressed cel at frame ${index}`);
          }

          // Linked cels share the image even when their positions and palettes change.
          image.compressed = false;
        }

        if (
          document.stride === 1 &&
          image.bytes.some(value => (background || value !== document.transparent) && frame.palette.defined[value] !== 1)
        ) {
          throw new AsepriteFormatError(locator, `missing or out-of-range palette entry at frame ${index}`);
        }
      }

      canvas.fill(0);
      composite(document, frame, document.roots, canvas);
      const x = (index % columns) * w;
      const y = Math.floor(index / columns) * h;

      for (let row = 0; row < h; row++) {
        data.set(canvas.subarray(row * w * 4, (row + 1) * w * 4), ((y + row) * width + x) * 4);
      }

      frames.push({
        frame: { x, y, w, h },
        duration: frame.duration,
        rotated: false,
        trimmed: false,
        spriteSourceSize: { x: 0, y: 0, w, h },
        sourceSize: { w, h },
      });
    }

    return { atlas: { width, height, data }, frames, meta };
  },
};

/**
 * Loads native `.ase` and `.aseprite` documents as Aseprite sheets.
 * Compressed cels require the platform's DecompressionStream. The generated
 * atlas is owned by the loaded sheet and released on eviction.
 */
export class AsepriteBinaryAssetType extends AssetType<AsepriteBinarySource, AsepriteSheet, undefined, ArrayBuffer> {
  public readonly id = asepriteBinaryFormat.id;
  public override readonly extensions = asepriteBinaryFormat.extensions;
  public override readonly _token = AsepriteSheet;
  public override readonly codec = codec;

  public createFactory(): AssetFactory<AsepriteBinarySource, AsepriteSheet> {
    return {
      create({ atlas, frames, meta }) {
        const texture = Texture.fromPixels({ levels: [atlas], alphaMode: 'straight', colorSpace: 'srgb' });

        try {
          return Promise.resolve(AsepriteSheet._fromFrames(frames, meta, texture));
        } catch (error) {
          texture.destroy();

          throw error;
        }
      },
      dispose(sheet) {
        sheet.destroy();
        sheet.spritesheet.texture.destroy();
      },
    };
  }
}

/** Native Aseprite asset type for explicit loader descriptors. */
export const asepriteBinaryType = new AsepriteBinaryAssetType();

/** Installs native Aseprite suffix and id dispatch on an application. */
export const asepriteBinaryExtension: Extension = Object.freeze({
  id: '@codexo/exojs/aseprite',
  assets: [asepriteBinaryType],
});

declare module '#assets/AssetDefinitions' {
  interface AssetDefinitions {
    asepriteBinary: {
      resource: AsepriteSheet;
      config: { source: string };
      isValue: true;
    };
  }
}
