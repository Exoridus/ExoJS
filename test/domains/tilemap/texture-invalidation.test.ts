import { Container, RenderTexture, RetainedContainer, Texture, TextureRegion } from '@codexo/exojs/rendering';
import { describe, expect, test, vi } from 'vitest';

import { TileLayer } from '../../../src/tilemap/TileLayer';
import { TileLayerNode } from '../../../src/tilemap/TileLayerNode';
import { TileSet } from '../../../src/tilemap/TileSet';
import { TILE_TRANSFORM_IDENTITY } from '../../../src/tilemap/types';

const canvas = (): HTMLCanvasElement => {
  const source = document.createElement('canvas');

  source.width = 32;
  source.height = 32;

  return source;
};

describe('tileset texture invalidation', () => {
  test('an edit within one atlas skips rescanning the chunk and keeps observing the atlas', () => {
    const source = canvas();
    source.width = 64;
    const texture = new Texture(source);
    const atlas = new TileSet({ name: 'atlas', texture: new TextureRegion(texture), tileWidth: 32, tileHeight: 32, tileCount: 2 });
    const layer = new TileLayer({ id: 1, name: 'tiles', width: 32, height: 1, tileWidth: 32, tileHeight: 32, tilesets: [atlas] });
    const tile = { tileset: atlas, localTileId: 0, transform: TILE_TRANSFORM_IDENTITY };

    layer.setTileAt(0, 0, tile);
    const node = new TileLayerNode(layer);
    const chunk = node.chunkNodes[0]!;
    const reads = vi.spyOn(layer.getChunk(0, 0)!, 'getRawAt');
    const pixels = vi.spyOn(chunk, '_invalidateTexturePixels');

    try {
      expect(chunk.pages[0]?.quads[0]?.u0).toBe(0);
      reads.mockClear();
      const before = chunk._contentRevision;

      layer.setTileAt(0, 0, { ...tile, localTileId: 1 });
      texture.updateSource();

      expect(reads).not.toHaveBeenCalled();
      expect(pixels).toHaveBeenCalledTimes(1);
      expect(chunk._contentRevision).toBeGreaterThan(before);
      expect(chunk.pages[0]?.quads[0]?.u0).toBe(0.5);
    } finally {
      node.destroy();
      layer.destroy();
      texture.destroy();
    }
  });

  test('a reentrant edit observes a newly used texture before the outer notification continues', () => {
    const original = new Texture(canvas());
    const replacement = new Texture(canvas());
    const tileImages = [original, original, replacement].map(texture => new TextureRegion(texture));
    const tileset = new TileSet({ name: 'images', tileImages, tileWidth: 32, tileHeight: 32 });
    const layer = new TileLayer({ id: 1, name: 'tiles', width: 2, height: 1, tileWidth: 32, tileHeight: 32, tilesets: [tileset] });
    const tile = { tileset, localTileId: 0, transform: TILE_TRANSFORM_IDENTITY };

    layer.setTileAt(0, 0, tile);
    layer.setTileAt(1, 0, tile);
    const raw = layer._ensureChunk(0, 0);

    const listener = (): void => {
      raw._removeDirtyListener(listener);
      layer.setTileAt(1, 0, { ...tile, localTileId: 1 });
      replacement.updateSource();
      expect(pixels).toHaveBeenCalledTimes(1);
    };

    raw._addDirtyListener(listener);
    const node = new TileLayerNode(layer);
    const pixels = vi.spyOn(node.chunkNodes[0]!, '_invalidateTexturePixels');

    try {
      layer.setTileAt(0, 0, { ...tile, localTileId: 2 });
      expect(pixels).toHaveBeenCalledTimes(1);
    } finally {
      node.destroy();
      layer.destroy();
      original.destroy();
      replacement.destroy();
    }
  });

  test('an older notification cannot stamp a newer edit whose notification was interrupted', () => {
    const original = new Texture(canvas());
    const replacement = new Texture(canvas());
    const tileImages = [original, original, replacement].map(texture => new TextureRegion(texture));
    const tileset = new TileSet({ name: 'images', tileImages, tileWidth: 32, tileHeight: 32 });
    const layer = new TileLayer({ id: 1, name: 'tiles', width: 3, height: 1, tileWidth: 32, tileHeight: 32, tilesets: [tileset] });
    const tile = { tileset, localTileId: 0, transform: TILE_TRANSFORM_IDENTITY };

    layer.setTileAt(0, 0, tile);
    layer.setTileAt(1, 0, tile);
    layer.setTileAt(2, 0, tile);
    const raw = layer._ensureChunk(0, 0);
    const error = new Error('interrupted tile notification');
    let nested = false;
    let interrupt = false;

    raw._addDirtyListener(() => {
      if (interrupt) {
        throw error;
      }

      if (!nested) {
        nested = true;
        layer.setTileAt(1, 0, { ...tile, localTileId: 1 });
        interrupt = true;
        expect(() => layer.setTileAt(2, 0, { ...tile, localTileId: 2 })).toThrow(error);
        interrupt = false;
      }
    });
    const node = new TileLayerNode(layer);
    const pixels = vi.spyOn(node.chunkNodes[0]!, '_invalidateTexturePixels');

    try {
      layer.setTileAt(0, 0, { ...tile, localTileId: 1 });
      replacement.updateSource();
      expect(pixels).toHaveBeenCalledTimes(1);
    } finally {
      node.destroy();
      layer.destroy();
      original.destroy();
      replacement.destroy();
    }
  });

  test('shared atlas and collection textures invalidate each chunk once and remain borrowed after node destruction', () => {
    const texture = new Texture(canvas());
    const region = new TextureRegion(texture);
    const atlas = new TileSet({ name: 'atlas', texture: region, tileWidth: 32, tileHeight: 32, tileCount: 1 });
    const collection = new TileSet({ name: 'collection', tileImages: [region, null, region], tileWidth: 32, tileHeight: 32 });
    const layer = new TileLayer({
      id: 1,
      name: 'tiles',
      width: 2,
      height: 1,
      tileWidth: 32,
      tileHeight: 32,
      tilesets: [atlas, collection],
    });

    layer.setTileAt(0, 0, { tileset: atlas, localTileId: 0, transform: TILE_TRANSFORM_IDENTITY });
    layer.setTileAt(1, 0, { tileset: collection, localTileId: 2, transform: TILE_TRANSFORM_IDENTITY });

    const first = new TileLayerNode(layer);
    const second = new TileLayerNode(layer);
    const firstChunk = first.chunkNodes[0]!;
    const secondChunk = second.chunkNodes[0]!;
    const firstInvalidated = vi.spyOn(firstChunk, 'invalidateCache');
    const secondInvalidated = vi.spyOn(secondChunk, 'invalidateCache');
    const retained = new RetainedContainer().addChild(first);
    const cached = new Container().addChild(retained);

    cached.cacheAsTexture = true;
    cached._renderPlanStoreCacheTexture(new RenderTexture(64, 32), 0, 0, 64, 32, 1);

    try {
      const pages = firstChunk.pages;
      const before = retained._contentRevision;

      texture.setSource(canvas());

      expect.soft(firstInvalidated).toHaveBeenCalledTimes(1);
      expect.soft(secondInvalidated).toHaveBeenCalledTimes(1);
      expect.soft(retained._contentRevision).toBeGreaterThan(before);
      expect(cached._renderPlanCanReuseTextureCache(0, 0, 64, 32, 1)).toBe(false);
      expect(firstChunk.pages).toBe(pages);

      first.destroy();
      firstInvalidated.mockClear();
      secondInvalidated.mockClear();
      texture.setSource(canvas());

      expect(firstInvalidated).not.toHaveBeenCalled();
      expect(secondInvalidated).toHaveBeenCalledTimes(1);
      expect(texture.destroyed).toBe(false);
    } finally {
      cached.destroy();
      second.destroy();
      layer.destroy();
      expect(texture.destroyed).toBe(false);
      texture.destroy();
    }
  });

  test('an image collection subscribes before a missing image can produce a geometry page', () => {
    const texture = new Texture();
    const collection = new TileSet({
      name: 'collection',
      tileImages: [new TextureRegion(texture)],
      tileWidth: 32,
      tileHeight: 32,
    });
    const layer = new TileLayer({ id: 1, name: 'tiles', width: 1, height: 1, tileWidth: 32, tileHeight: 32, tilesets: [collection] });

    layer.setTileAt(0, 0, { tileset: collection, localTileId: 0, transform: TILE_TRANSFORM_IDENTITY });

    const node = new TileLayerNode(layer);
    const chunk = node.chunkNodes[0]!;

    try {
      expect(chunk.pages).toHaveLength(0);
      const before = chunk._contentRevision;

      texture.setSource(canvas());

      expect.soft(chunk._contentRevision).toBeGreaterThan(before);
      expect(chunk.pages).toHaveLength(1);
    } finally {
      node.destroy();
      layer.destroy();
      expect(texture.destroyed).toBe(false);
      texture.destroy();
    }
  });

  test('cell reassignment stops observing the old image and leaves unused collection images unsubscribed', () => {
    const previous = new Texture(canvas());
    const current = new Texture(canvas());
    const unused = new Texture(canvas());
    const collection = new TileSet({
      name: 'collection',
      tileImages: [previous, current, unused].map(texture => new TextureRegion(texture)),
      tileWidth: 32,
      tileHeight: 32,
    });
    const layer = new TileLayer({ id: 1, name: 'tiles', width: 1, height: 1, tileWidth: 32, tileHeight: 32, tilesets: [collection] });

    layer.setTileAt(0, 0, { tileset: collection, localTileId: 0, transform: TILE_TRANSFORM_IDENTITY });
    const node = new TileLayerNode(layer);
    const chunk = node.chunkNodes[0]!;
    const invalidate = vi.spyOn(chunk, 'invalidateCache');
    const pixels = vi.spyOn(chunk, '_invalidateTexturePixels');
    const retained = new RetainedContainer().addChild(node);
    const cached = new Container().addChild(retained);

    cached.cacheAsTexture = true;
    cached._renderPlanStoreCacheTexture(new RenderTexture(32, 32), 0, 0, 32, 32, 1);

    try {
      unused.updateSource();
      unused.setSource(canvas());
      expect(invalidate).not.toHaveBeenCalled();
      expect(pixels).not.toHaveBeenCalled();
      expect(cached._renderPlanCanReuseTextureCache(0, 0, 32, 32, 1)).toBe(true);

      layer.setTileAt(0, 0, { tileset: collection, localTileId: 1, transform: TILE_TRANSFORM_IDENTITY });
      invalidate.mockClear();
      pixels.mockClear();
      const pages = chunk.pages;
      const revisions = [chunk._contentRevision, retained._contentRevision];
      cached._renderPlanStoreCacheTexture(cached._renderPlanGetCacheTexture()!, 0, 0, 32, 32, 1);
      previous.updateSource();
      unused.updateSource();
      previous.setSource(canvas());
      unused.setSource(canvas());
      expect(invalidate).not.toHaveBeenCalled();
      expect(pixels).not.toHaveBeenCalled();
      expect(cached._renderPlanCanReuseTextureCache(0, 0, 32, 32, 1)).toBe(true);

      current.updateSource();

      expect(pixels).toHaveBeenCalledTimes(1);
      expect(invalidate).not.toHaveBeenCalled();
      expect([chunk._contentRevision, retained._contentRevision]).toEqual(revisions);
      expect(cached._renderPlanCanReuseTextureCache(0, 0, 32, 32, 1)).toBe(false);
      expect(chunk.pages).toBe(pages);
      expect(chunk.pages[0]?.texture).toBe(current);
      cached._renderPlanStoreCacheTexture(cached._renderPlanGetCacheTexture()!, 0, 0, 32, 32, 1);

      current.setSource(canvas());

      expect(invalidate).toHaveBeenCalledTimes(1);
      expect(pixels).toHaveBeenCalledTimes(1);
      expect(chunk._contentRevision).toBeGreaterThan(revisions[0]!);
      expect(retained._contentRevision).toBeGreaterThan(revisions[1]!);
      expect(cached._renderPlanCanReuseTextureCache(0, 0, 32, 32, 1)).toBe(false);
      expect(chunk.pages).toBe(pages);
      expect(chunk.pages[0]?.texture).toBe(current);
    } finally {
      cached.destroy();
      layer.destroy();
      previous.destroy();
      current.destroy();
      unused.destroy();
    }
  });
});
