import { TextureRegion, View } from '@codexo/exojs/rendering';
import { type Texture } from '@codexo/exojs/rendering';
import { describe, expect, it, vi } from 'vitest';

import { ChunkStreamer } from '../../../../src/tilemap/ChunkStreamer';
import { TileLayer } from '../../../../src/tilemap/TileLayer';
import { TileSet } from '../../../../src/tilemap/TileSet';
import { createWorkerSampledChunkSource } from '../../../../src/tilemap/workerSampledChunkSource';
import sumSamplerWorkerSource from './fixtures/sum-sampler.worker.ts?worker';
import { packSampleValue } from './fixtures/sum-sampler-math';

const fakeTexture = (): Texture =>
  ({
    width: 512,
    height: 512,
    uid: 0,
    label: 'test',
    destroy: vi.fn(),
    destroyed: false,
  }) as unknown as Texture;

const makeTileset = (): TileSet =>
  new TileSet({
    name: 'tiles',
    texture: new TextureRegion(fakeTexture(), { x: 0, y: 0, width: 512, height: 512 }),
    tileWidth: 32,
    tileHeight: 32,
    tileCount: 16,
  });

describe('createWorkerSampledChunkSource — real Worker', () => {
  it('tiles installed via ChunkStreamer are readable through TileLayer.getTileAt', async () => {
    const tileset = makeTileset();
    const layer = new TileLayer({
      id: 0,
      name: 'l',
      tileWidth: 16,
      tileHeight: 16,
      tilesets: [tileset],
      chunkWidth: 4,
      chunkHeight: 4,
    });
    const source = createWorkerSampledChunkSource(layer, {
      workerSource: sumSamplerWorkerSource,
      mapValueToTile: value =>
        value % 2 === 0 ? { tileset, localTileId: 1, transform: { flipX: false, flipY: false, diagonal: false } } : null,
    });
    const view = new View(0, 0, 32, 32);
    const streamer = new ChunkStreamer(layer, source, view);

    try {
      streamer.update();
      // ChunkStreamer's async branch installs on a later microtask/message-event
      // tick, not synchronously - wait for the worker round trip to actually
      // complete before asserting.
      await vi.waitFor(
        () => {
          expect(layer.getTileAt(0, 0)).not.toBeNull();
        },
        { timeout: 5000 },
      );

      // Even samples resolve to a tile, odd ones stay empty. The expectation is
      // derived from the same helper the worker bundled, so a build that dropped
      // that import fails here rather than agreeing by coincidence.
      expect(packSampleValue(0, 0) % 2).toBe(0);
      expect(layer.getTileAt(0, 0)).toEqual({ tileset, localTileId: 1, transform: { flipX: false, flipY: false, diagonal: false } });
      expect(packSampleValue(1, 0) % 2).toBe(1);
      expect(layer.getTileAt(1, 0)).toBeNull();
      expect(packSampleValue(2, 0) % 2).toBe(0);
      expect(layer.getTileAt(2, 0)).toEqual({ tileset, localTileId: 1, transform: { flipX: false, flipY: false, diagonal: false } });
    } finally {
      streamer.destroy();
      source.destroy();
    }
  });
});
