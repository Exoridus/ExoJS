import { Container, PixelSnapMode, TextureRegion } from '@codexo/exojs/rendering';
import { type Texture } from '@codexo/exojs/rendering';
import { describe, expect, it, vi } from 'vitest';

import { ImageLayer, type ImageLayerOptions } from '../../../src/tilemap/ImageLayer';
import { ImageLayerNode } from '../../../src/tilemap/ImageLayerNode';
import { TileLayer } from '../../../src/tilemap/TileLayer';
import { TileLayerNode } from '../../../src/tilemap/TileLayerNode';
import { TileMap } from '../../../src/tilemap/TileMap';
import { TileMapNode } from '../../../src/tilemap/TileMapNode';
import { TileSet } from '../../../src/tilemap/TileSet';
import { packTile, TILE_TRANSFORM_IDENTITY } from '../../../src/tilemap/types';

// ── helpers ────────────────────────────────────────────────────────────

const fakeTexture = (width = 512, height = 512): Texture =>
  ({
    width,
    height,
    flipY: false,
    uid: 0,
    label: 'test',
    destroy: vi.fn(),
    destroyed: false,
  }) as unknown as Texture;

// Tiles of the grid's own size stay inside their cells, so node bounds and node
// counts below are the plain cell layout rather than artwork overhang.
const makeTileset = (name = 'tiles', size = 32): TileSet =>
  new TileSet({
    name,
    texture: new TextureRegion(fakeTexture(), { x: 0, y: 0, width: 512, height: 512 }),
    tileWidth: size,
    tileHeight: size,
    tileCount: 16,
  });

interface LayerOpts {
  readonly id?: number;
  readonly name?: string;
  readonly width?: number;
  readonly height?: number;
  readonly visible?: boolean;
  readonly opacity?: number;
  readonly offsetX?: number;
  readonly offsetY?: number;
}

const makeLayer = (tileset: TileSet, opts: LayerOpts = {}): TileLayer => {
  const layer = new TileLayer({
    id: opts.id ?? 1,
    name: opts.name ?? 'ground',
    width: opts.width ?? 4,
    height: opts.height ?? 4,
    tileWidth: 32,
    tileHeight: 32,
    tilesets: [tileset],
    ...(opts.visible === undefined ? {} : { visible: opts.visible }),
    ...(opts.opacity === undefined ? {} : { opacity: opts.opacity }),
    ...(opts.offsetX === undefined ? {} : { offsetX: opts.offsetX }),
    ...(opts.offsetY === undefined ? {} : { offsetY: opts.offsetY }),
  });

  return layer;
};

const fillLayer = (layer: TileLayer, tileset: TileSet): TileLayer => {
  // Only finite layers can be filled exhaustively; an infinite one would make
  // the sweep silently do nothing.
  if (layer.width === undefined || layer.height === undefined) {
    throw new Error('fillLayer needs a finite layer');
  }

  for (let ty = 0; ty < layer.height; ty++) {
    for (let tx = 0; tx < layer.width; tx++) {
      layer.setTileAt(tx, ty, { tileset, localTileId: 0, transform: TILE_TRANSFORM_IDENTITY });
    }
  }

  return layer;
};

const makeImageLayer = (opts: Partial<ImageLayerOptions> = {}): ImageLayer =>
  new ImageLayer({
    id: opts.id ?? 100,
    image: opts.image ?? 'bg.png',
    texture: opts.texture === undefined ? fakeTexture() : opts.texture,
    ...opts,
  });

// ═══════════════════════════════════════════════════════════════════════
// TileLayerNode
// ═══════════════════════════════════════════════════════════════════════

describe('TileLayerNode', () => {
  it('builds one chunk node per non-empty loaded chunk', () => {
    const tileset = makeTileset();
    // 40×40 map, chunk size 32 → chunks (0,0) and (1,1) once both are touched.
    const layer = new TileLayer({ id: 1, name: 'l', width: 40, height: 40, tileWidth: 32, tileHeight: 32, tilesets: [tileset] });
    layer.setTileAt(0, 0, { tileset, localTileId: 0, transform: TILE_TRANSFORM_IDENTITY });
    layer.setTileAt(33, 33, { tileset, localTileId: 0, transform: TILE_TRANSFORM_IDENTITY });

    const node = new TileLayerNode(layer);

    expect(node.chunkNodes).toHaveLength(2);
    expect(node.children).toHaveLength(2);
  });

  it('drops its chunk nodes and subscription when the layer is destroyed', () => {
    const tileset = makeTileset();
    const layer = makeLayer(tileset);
    layer.setTileAt(0, 0, { tileset, localTileId: 0, transform: TILE_TRANSFORM_IDENTITY });

    const node = new TileLayerNode(layer);

    expect(node.chunkNodes).toHaveLength(1);

    layer.destroy();

    expect(node.chunkNodes).toHaveLength(0);
    expect(node.children).toHaveLength(0);
    expect((layer as unknown as { _structuralListeners: unknown })._structuralListeners).toBeNull();
  });

  it('skips empty chunks', () => {
    const tileset = makeTileset();
    const layer = makeLayer(tileset);
    layer.setTileAt(0, 0, { tileset, localTileId: 0, transform: TILE_TRANSFORM_IDENTITY });
    layer.clearTileAt(0, 0); // chunk materialised but now empty

    const node = new TileLayerNode(layer);

    expect(node.chunkNodes).toHaveLength(0);
  });

  it('positions the node at the layer pixel offset', () => {
    const tileset = makeTileset();
    const layer = makeLayer(tileset, { offsetX: 64, offsetY: -32 });
    const node = new TileLayerNode(layer);

    expect(node.x).toBe(64);
    expect(node.y).toBe(-32);
  });

  it('parallax layer: initial position is the base offset (not parallax-shifted)', () => {
    const tileset = makeTileset();
    const layer = new TileLayer({
      id: 1,
      name: 'bg',
      width: 4,
      height: 4,
      tileWidth: 32,
      tileHeight: 32,
      tilesets: [tileset],
      offsetX: 10,
      offsetY: 20,
      parallaxX: 0.5,
      parallaxY: 0.5,
    });
    const node = new TileLayerNode(layer);

    // Construction must NOT apply a parallax shift - the shift is render-time only.
    expect(node.x).toBe(10);
    expect(node.y).toBe(20);
  });

  it('parallax layer: position is restored to base offset after _collectContent', () => {
    const tileset = makeTileset();
    const layer = new TileLayer({
      id: 1,
      name: 'bg',
      width: 4,
      height: 4,
      tileWidth: 32,
      tileHeight: 32,
      tilesets: [tileset],
      offsetX: 10,
      offsetY: 20,
      parallaxX: 0.5,
      parallaxY: 0.5,
    });
    const node = new TileLayerNode(layer);

    // Simulate the render-plan builder with a view whose center is at (100, 200).
    const mockBuilder = {
      view: { center: { x: 100, y: 200 } },
    };

    // Invoke the protected _collectContent via cast; it must not throw and
    // must restore the position even though children don't exist (empty layer).
    (node as unknown as { _collectContent(b: unknown): void })._collectContent(mockBuilder);

    // After the call the node position must be restored to the base offset.
    expect(node.x).toBe(10);
    expect(node.y).toBe(20);
  });

  it('parallax scale is applied during collection and restores a caller scale afterwards', () => {
    const tileset = makeTileset();
    const layer = new TileLayer({
      id: 1,
      name: 'bg',
      width: 4,
      height: 4,
      tileWidth: 32,
      tileHeight: 32,
      tilesets: [tileset],
      parallaxScale: 0.5,
    });
    const node = new TileLayerNode(layer).setScale(2, 3);
    const setScale = vi.spyOn(node, 'setScale');

    (node as unknown as { _collectContent(b: unknown): void })._collectContent({ view: { center: { x: 0, y: 0 } } });

    expect(setScale).toHaveBeenNthCalledWith(1, 1, 1.5);
    expect(setScale).toHaveBeenLastCalledWith(2, 3);
    expect(node.scale.x).toBe(2);
    expect(node.scale.y).toBe(3);
    expect(node.cullable).toBe(false);
  });

  it('bounded parallax layer opts out of static-bounds culling', () => {
    const tileset = makeTileset();
    const layer = new TileLayer({
      id: 1,
      name: 'bg',
      width: 4,
      height: 4,
      tileWidth: 32,
      tileHeight: 32,
      tilesets: [tileset],
      parallaxX: 0.5,
    });
    const node = new TileLayerNode(layer);

    // The cull test runs before the collect-time parallax patch, so a bounded
    // parallax layer's static bounds no longer match its render-time position
    // - it must opt out of culling entirely, exactly like an unbounded layer.
    expect(node.cullable).toBe(false);
  });

  it('follows a layer offset mutated after construction (non-parallax)', () => {
    const tileset = makeTileset();
    const layer = makeLayer(tileset, { offsetX: 64, offsetY: -32 });
    const node = new TileLayerNode(layer);

    layer.offsetX = 128;
    layer.offsetY = 40;

    const mockBuilder = { view: { center: { x: 0, y: 0 } } };
    (node as unknown as { _collectContent(b: unknown): void })._collectContent(mockBuilder);

    expect(node.x).toBe(128);
    expect(node.y).toBe(40);
  });

  it('follows a layer offset mutated after construction (parallax)', () => {
    const tileset = makeTileset();
    const layer = new TileLayer({
      id: 1,
      name: 'bg',
      width: 4,
      height: 4,
      tileWidth: 32,
      tileHeight: 32,
      tilesets: [tileset],
      offsetX: 10,
      offsetY: 20,
      parallaxX: 0.5,
      parallaxY: 0.5,
    });
    const node = new TileLayerNode(layer);

    layer.offsetX = 100;
    layer.offsetY = 200;

    // View center at the origin, so the render-time position is exactly the
    // (now moved) base offset regardless of the parallax factor.
    const mockBuilder = { view: { center: { x: 0, y: 0 } } };
    (node as unknown as { _collectContent(b: unknown): void })._collectContent(mockBuilder);

    expect(node.x).toBe(100);
    expect(node.y).toBe(200);
  });

  it('reports local bounds as the layer pixel rect (even when empty)', () => {
    const tileset = makeTileset();
    const layer = makeLayer(tileset, { width: 5, height: 3 });
    const node = new TileLayerNode(layer);

    const bounds = node.getLocalBounds();
    expect(bounds.width).toBe(5 * 32);
    expect(bounds.height).toBe(3 * 32);
  });

  it('synchronises the layer opacity onto chunk tints at construction', () => {
    const tileset = makeTileset();
    const layer = fillLayer(makeLayer(tileset, { opacity: 0.5 }), tileset);
    const node = new TileLayerNode(layer);

    expect(node.chunkNodes.length).toBeGreaterThan(0);

    for (const chunk of node.chunkNodes) {
      expect(chunk.tint.a).toBeCloseTo(0.5, 6);
    }
  });

  it('refresh() picks up chunks created after construction', () => {
    const tileset = makeTileset();
    // 40-wide map so a second chunk can appear later.
    const layer = new TileLayer({ id: 1, name: 'l', width: 40, height: 8, tileWidth: 32, tileHeight: 32, tilesets: [tileset] });
    layer.setTileAt(0, 0, { tileset, localTileId: 0, transform: TILE_TRANSFORM_IDENTITY });

    const node = new TileLayerNode(layer);
    expect(node.chunkNodes).toHaveLength(1);

    layer.setTileAt(33, 0, { tileset, localTileId: 0, transform: TILE_TRANSFORM_IDENTITY });
    expect(node.chunkNodes).toHaveLength(1); // not auto-reflected

    node.refresh();
    expect(node.chunkNodes).toHaveLength(2);
  });

  it('_collectContent is a no-op (skips super call) when the layer is invisible', () => {
    const tileset = makeTileset();
    const layer = makeLayer(tileset, { visible: false });
    const node = new TileLayerNode(layer);

    const mockBuilder = { view: { center: { x: 0, y: 0 } } };

    expect(() => (node as unknown as { _collectContent(b: unknown): void })._collectContent(mockBuilder)).not.toThrow();
  });

  it('propagates a non-null tintColor onto chunk tints (RGB channels extracted from the packed color)', () => {
    const tileset = makeTileset();
    const layer = fillLayer(
      new TileLayer({
        id: 1,
        name: 'tinted',
        width: 4,
        height: 4,
        tileWidth: 32,
        tileHeight: 32,
        tilesets: [tileset],
        tintColor: 0x336699,
      }),
      tileset,
    );
    const node = new TileLayerNode(layer);

    expect(node.chunkNodes.length).toBeGreaterThan(0);

    for (const chunk of node.chunkNodes) {
      expect(chunk.tint.r).toBe(0x33);
      expect(chunk.tint.g).toBe(0x66);
      expect(chunk.tint.b).toBe(0x99);
    }
  });

  it('destroy() frees chunk nodes but not the layer', () => {
    const tileset = makeTileset();
    const layer = fillLayer(makeLayer(tileset), tileset);
    const node = new TileLayerNode(layer);

    node.destroy();

    expect(node.chunkNodes).toHaveLength(0);
    expect(node.children).toHaveLength(0);
    expect(layer.destroyed).toBe(false);
  });
});

// ═══════════════════════════════════════════════════════════════════════
// TileChunkNode revision cache + culling bounds
// ═══════════════════════════════════════════════════════════════════════

describe('TileChunkNode geometry cache', () => {
  it('returns the same page geometry until the chunk revision changes', () => {
    const tileset = makeTileset();
    const layer = makeLayer(tileset);
    layer.setTileAt(0, 0, { tileset, localTileId: 0, transform: TILE_TRANSFORM_IDENTITY });

    const node = new TileLayerNode(layer).chunkNodes[0];

    const first = node.pages;
    expect(node.pages).toBe(first); // cached, no rebuild

    layer.setTileAt(1, 1, { tileset, localTileId: 1, transform: TILE_TRANSFORM_IDENTITY });

    const second = node.pages;
    expect(second).not.toBe(first); // rebuilt after revision bump
    expect(second[0].quads).toHaveLength(2);
  });

  it('does not rebuild geometry on a no-op tile write', () => {
    const tileset = makeTileset();
    const layer = makeLayer(tileset);
    layer.setTileAt(0, 0, { tileset, localTileId: 0, transform: TILE_TRANSFORM_IDENTITY });

    const node = new TileLayerNode(layer).chunkNodes[0];
    const first = node.pages;

    // Writing the identical value is a no-op → revision unchanged → no rebuild.
    layer.setTileAt(0, 0, { tileset, localTileId: 0, transform: TILE_TRANSFORM_IDENTITY });

    expect(node.pages).toBe(first);
  });

  it('does not rebuild geometry when only the node transform changes', () => {
    const tileset = makeTileset();
    const layer = makeLayer(tileset);
    layer.setTileAt(0, 0, { tileset, localTileId: 0, transform: TILE_TRANSFORM_IDENTITY });

    const node = new TileLayerNode(layer).chunkNodes[0];
    const first = node.pages;

    node.setPosition(123, 456);

    expect(node.pages).toBe(first); // geometry is transform-independent
  });

  it('exposes its chunk coordinates and empty status', () => {
    const tileset = makeTileset();
    // 40-wide map so chunk (1,1) is distinct from (0,0).
    const layer = new TileLayer({ id: 1, name: 'l', width: 40, height: 40, tileWidth: 32, tileHeight: 32, tilesets: [tileset] });
    layer.setTileAt(0, 0, { tileset, localTileId: 0, transform: TILE_TRANSFORM_IDENTITY });
    layer.setTileAt(33, 33, { tileset, localTileId: 0, transform: TILE_TRANSFORM_IDENTITY });

    const [first, second] = new TileLayerNode(layer).chunkNodes;

    expect(first!.chunkX).toBe(0);
    expect(first!.chunkY).toBe(0);
    expect(first!.isEmpty).toBe(false);

    expect(second!.chunkX).toBe(1);
    expect(second!.chunkY).toBe(1);
    expect(second!.isEmpty).toBe(false);
  });

  it('isEmpty reflects the built page geometry (recomputed lazily via pages)', () => {
    const tileset = makeTileset();
    const layer = makeLayer(tileset);
    layer.setTileAt(0, 0, { tileset, localTileId: 0, transform: TILE_TRANSFORM_IDENTITY });

    const node = new TileLayerNode(layer).chunkNodes[0];
    expect(node.isEmpty).toBe(false);

    layer.clearTileAt(0, 0);
    // The chunk still exists (materialised) but its geometry is now empty.
    expect(node.isEmpty).toBe(true);
  });

  it('exposes accurate local bounds for culling (clamped edge chunk)', () => {
    const tileset = makeTileset();
    // 3×3 map, single chunk clamped to 3×3 tiles.
    const layer = makeLayer(tileset, { width: 3, height: 3 });
    layer.setTileAt(0, 0, { tileset, localTileId: 0, transform: TILE_TRANSFORM_IDENTITY });

    const node = new TileLayerNode(layer).chunkNodes[0];
    const bounds = node.getLocalBounds();

    expect(bounds.width).toBe(3 * 32);
    expect(bounds.height).toBe(3 * 32);
  });
});

// ═══════════════════════════════════════════════════════════════════════
// TileMapNode
// ═══════════════════════════════════════════════════════════════════════

describe('TileMapNode', () => {
  const makeMap = (): { map: TileMap; tileset: TileSet } => {
    const tileset = makeTileset();
    const background = fillLayer(makeLayer(tileset, { id: 1, name: 'background' }), tileset);
    const foreground = fillLayer(makeLayer(tileset, { id: 2, name: 'foreground' }), tileset);
    const map = new TileMap({
      name: 'm',
      width: 4,
      height: 4,
      tileWidth: 32,
      tileHeight: 32,
      tilesets: [tileset],
      layers: [background, foreground],
    });

    return { map, tileset };
  };

  it('builds one layer node per map layer, preserving order', () => {
    const { map } = makeMap();
    const node = new TileMapNode(map);

    expect(node.layerNodes).toHaveLength(2);
    expect(node.layerNodes[0].layer.name).toBe('background');
    expect(node.layerNodes[1].layer.name).toBe('foreground');
    expect(node.children).toHaveLength(2);
  });

  it('resolves layer nodes by name', () => {
    const { map } = makeMap();
    const node = new TileMapNode(map);

    expect(node.getLayerNode('foreground')).toBe(node.layerNodes[1]);
    expect(node.getLayerNode('missing')).toBeUndefined();
  });

  it('reports local bounds covering the whole map (including an empty map)', () => {
    const { map } = makeMap();
    expect(new TileMapNode(map).getLocalBounds().width).toBe(4 * 32);

    const emptyMap = new TileMap({ name: 'e', width: 6, height: 2, tileWidth: 32, tileHeight: 32 });
    const emptyBounds = new TileMapNode(emptyMap).getLocalBounds();
    expect(emptyBounds.width).toBe(6 * 32);
    expect(emptyBounds.height).toBe(2 * 32);
  });

  it('destroy() frees layer/chunk nodes but never the map or its textures', () => {
    const { map, tileset } = makeMap();
    const node = new TileMapNode(map);

    node.destroy();

    expect(node.layerNodes).toHaveLength(0);
    expect(node.children).toHaveLength(0);
    expect(map.destroyed).toBe(false);
    expect(map.layers[0].destroyed).toBe(false);
    expect(tileset.texture!.texture.destroy).not.toHaveBeenCalled();
  });

  it('does not own the map lifetime — the map survives node disposal', () => {
    const { map } = makeMap();
    const node = new TileMapNode(map);
    node.destroy();

    // The map is still fully usable.
    expect(map.getTileAt(1, 0, 0)).not.toBeNull();
  });

  it('keeps a detached node subscribed to its layers until it is destroyed', () => {
    const structuralListeners = (map: TileMap): number =>
      (map.layers[0] as unknown as { _structuralListeners: Set<unknown> | null })._structuralListeners?.size ?? 0;
    const detached = makeMap().map;
    const destroyed = makeMap().map;
    const parent = new Container();

    for (let rebuild = 0; rebuild < 10; rebuild++) {
      parent.removeChildren();
      parent.addChild(new TileMapNode(detached));
    }

    expect(structuralListeners(detached)).toBe(10);

    parent.removeChildren();

    for (let rebuild = 0; rebuild < 10; rebuild++) {
      const previous = [...parent.children];

      parent.removeChildren();

      for (const child of previous) {
        child.destroy();
      }

      parent.addChild(new TileMapNode(destroyed));
      expect(structuralListeners(destroyed)).toBe(1);
    }

    parent.children[0]!.destroy();

    expect(structuralListeners(destroyed)).toBe(0);
  });
});

// ═══════════════════════════════════════════════════════════════════════
// TileMapNode - interleaved image layers
// ═══════════════════════════════════════════════════════════════════════

describe('TileMapNode interleaved image layers', () => {
  /** bg image (10) → ground (1) → fg image (11) → roofs (2), via documentOrder. */
  const makeInterleavedMap = (): { map: TileMap; tileset: TileSet } => {
    const tileset = makeTileset();
    const map = new TileMap({
      name: 'interleaved',
      width: 4,
      height: 4,
      tileWidth: 32,
      tileHeight: 32,
      tilesets: [tileset],
      layers: [
        fillLayer(makeLayer(tileset, { id: 1, name: 'ground' }), tileset),
        fillLayer(makeLayer(tileset, { id: 2, name: 'roofs' }), tileset),
      ],
      imageLayers: [makeImageLayer({ id: 10, name: 'bg' }), makeImageLayer({ id: 11, name: 'fg' })],
      documentOrder: [10, 1, 11, 2],
    });

    return { map, tileset };
  };

  it('builds one node per renderable layer, interleaved in document order', () => {
    const { map } = makeInterleavedMap();
    const node = new TileMapNode(map);

    expect(node.layerNodes).toHaveLength(4);
    expect(node.layerNodes.map(child => child.layer.id)).toEqual([10, 1, 11, 2]);
    expect(node.layerNodes[0]).toBeInstanceOf(ImageLayerNode);
    expect(node.layerNodes[1]).toBeInstanceOf(TileLayerNode);
    expect(node.layerNodes[2]).toBeInstanceOf(ImageLayerNode);
    expect(node.layerNodes[3]).toBeInstanceOf(TileLayerNode);
    expect([...node.children]).toEqual([...node.layerNodes]);
  });

  it('falls back to tile layers then image layers when documentOrder is omitted', () => {
    const tileset = makeTileset();
    const map = new TileMap({
      name: 'fallback',
      width: 4,
      height: 4,
      tileWidth: 32,
      tileHeight: 32,
      tilesets: [tileset],
      layers: [fillLayer(makeLayer(tileset, { id: 1, name: 'ground' }), tileset)],
      imageLayers: [makeImageLayer({ id: 10, name: 'bg' })],
    });
    const node = new TileMapNode(map);

    expect(node.layerNodes.map(child => child.layer.id)).toEqual([1, 10]);
    expect(node.layerNodes[0]).toBeInstanceOf(TileLayerNode);
    expect(node.layerNodes[1]).toBeInstanceOf(ImageLayerNode);
  });

  it('refreshLayers rebuilds the interleaved children after image-layer changes', () => {
    const { map } = makeInterleavedMap();
    const node = new TileMapNode(map);
    const before = [...node.layerNodes];

    map.removeImageLayer(10);
    map.addImageLayer(makeImageLayer({ id: 12, name: 'clouds' }));
    node.refreshLayers();

    expect(node.layerNodes.map(child => child.layer.id)).toEqual([1, 11, 2, 12]);
    expect(node.children).toHaveLength(4);

    for (const old of before) {
      expect(old.destroyed).toBe(true);
    }
  });

  it('pixelSnapMode cascades to image layer nodes', () => {
    const { map } = makeInterleavedMap();
    const node = new TileMapNode(map);

    node.pixelSnapMode = PixelSnapMode.Geometry;

    expect(node.layerNodes[0]!.pixelSnapMode).toBe(PixelSnapMode.Geometry);

    // Nodes rebuilt by refreshLayers inherit the mode too.
    node.refreshLayers();

    expect(node.layerNodes[0]!.pixelSnapMode).toBe(PixelSnapMode.Geometry);
  });

  it('destroy() frees image layer nodes but never the map or its layers', () => {
    const { map } = makeInterleavedMap();
    const node = new TileMapNode(map);
    const imageNode = node.layerNodes[0]!;

    node.destroy();

    expect(node.layerNodes).toHaveLength(0);
    expect(node.children).toHaveLength(0);
    expect(imageNode.destroyed).toBe(true);
    expect(map.destroyed).toBe(false);
    expect(map.imageLayers).toHaveLength(2);
  });
});

// ═══════════════════════════════════════════════════════════════════════
// Unbounded layer/map nodes
// ═══════════════════════════════════════════════════════════════════════

describe('unbounded layer/map nodes', () => {
  it('TileLayerNode.getLocalBounds() falls back to children aggregate when unbounded, and is not cullable', () => {
    const tileset = makeTileset('tiles', 16);
    const layer = new TileLayer({
      id: 1,
      name: 'l',
      tileWidth: 16,
      tileHeight: 16,
      tilesets: [tileset],
      chunkWidth: 4,
      chunkHeight: 4,
    });
    layer._adoptChunk(2, 3, {
      width: 4,
      height: 4,
      tiles: new Uint32Array([packTile(0, 0, TILE_TRANSFORM_IDENTITY), ...new Array(15).fill(0)]),
    });

    const node = new TileLayerNode(layer);
    node.refresh();

    expect(node.cullable).toBe(false);
    const bounds = node.getLocalBounds();
    // Chunk (2,3) at 4x4 tiles of 16px starts at (2*4*16, 3*4*16) = (128, 192).
    expect(bounds.x).toBe(128);
    expect(bounds.y).toBe(192);
    expect(bounds.width).toBe(64);
    expect(bounds.height).toBe(64);
    expect(Number.isFinite(bounds.x)).toBe(true);
    expect(Number.isFinite(bounds.y)).toBe(true);
  });

  it('TileLayerNode.getLocalBounds() keeps the fixed-rect override when bounded', () => {
    const tileset = makeTileset();
    const layer = makeLayer(tileset, { width: 10, height: 10 });
    const node = new TileLayerNode(layer);
    expect(node.cullable).toBe(true);
    const bounds = node.getLocalBounds();
    expect(bounds.x).toBe(0);
    expect(bounds.y).toBe(0);
    expect(bounds.width).toBe(320);
    expect(bounds.height).toBe(320);
  });

  it('TileMapNode.getLocalBounds() falls back to children aggregate when the map is unbounded', () => {
    const tileset = makeTileset('tiles', 16);
    const layer = new TileLayer({
      id: 1,
      name: 'l',
      tileWidth: 16,
      tileHeight: 16,
      tilesets: [tileset],
      chunkWidth: 4,
      chunkHeight: 4,
    });
    layer._adoptChunk(0, 0, {
      width: 4,
      height: 4,
      tiles: new Uint32Array([packTile(0, 0, TILE_TRANSFORM_IDENTITY), ...new Array(15).fill(0)]),
    });
    const map = new TileMap({
      name: 'm',
      tileWidth: 16,
      tileHeight: 16,
      layers: [layer],
    });

    const node = new TileMapNode(map);
    const bounds = node.getLocalBounds();
    expect(Number.isFinite(bounds.x)).toBe(true);
    expect(Number.isFinite(bounds.y)).toBe(true);
    expect(Number.isFinite(bounds.width)).toBe(true);
    expect(Number.isFinite(bounds.height)).toBe(true);
    // Single layer, single chunk (0,0) at 4x4 tiles of 16px → (0, 0, 64, 64).
    expect(bounds.x).toBe(0);
    expect(bounds.y).toBe(0);
    expect(bounds.width).toBe(64);
    expect(bounds.height).toBe(64);
  });

  it('TileMapNode.getLocalBounds() resets once the last layer is removed', () => {
    const tileset = makeTileset('tiles', 16);
    const layer = new TileLayer({
      id: 1,
      name: 'l',
      tileWidth: 16,
      tileHeight: 16,
      tilesets: [tileset],
      chunkWidth: 4,
      chunkHeight: 4,
    });
    layer._adoptChunk(0, 0, {
      width: 4,
      height: 4,
      tiles: new Uint32Array([packTile(0, 0, TILE_TRANSFORM_IDENTITY), ...new Array(15).fill(0)]),
    });
    const map = new TileMap({ name: 'm', tileWidth: 16, tileHeight: 16, layers: [layer] });
    const node = new TileMapNode(map);

    expect(node.getLocalBounds().width).toBe(64);

    map.removeLayer(1);
    node.refreshLayers();

    expect(node.getLocalBounds().width).toBe(0);
    expect(node.getLocalBounds().height).toBe(0);
  });

  it('TileMapNode is not cullable when the map is unbounded, and cullable when bounded', () => {
    const tileset = makeTileset('tiles', 16);
    const unboundedLayer = new TileLayer({
      id: 1,
      name: 'l',
      tileWidth: 16,
      tileHeight: 16,
      tilesets: [tileset],
    });
    const unboundedMap = new TileMap({
      name: 'm',
      tileWidth: 16,
      tileHeight: 16,
      layers: [unboundedLayer],
    });
    expect(new TileMapNode(unboundedMap).cullable).toBe(false);

    const boundedLayer = new TileLayer({
      id: 1,
      name: 'l',
      width: 10,
      height: 10,
      tileWidth: 16,
      tileHeight: 16,
      tilesets: [tileset],
    });
    const boundedMap = new TileMap({
      name: 'm',
      width: 10,
      height: 10,
      tileWidth: 16,
      tileHeight: 16,
      layers: [boundedLayer],
    });
    expect(new TileMapNode(boundedMap).cullable).toBe(true);
  });

  it('TileLayerNode.getLocalBounds() excludes chunk nodes hidden via visible = false', () => {
    const tileset = makeTileset('tiles', 16);
    const layer = new TileLayer({
      id: 1,
      name: 'l',
      tileWidth: 16,
      tileHeight: 16,
      tilesets: [tileset],
      chunkWidth: 4,
      chunkHeight: 4,
    });
    // Visible chunk at (0,0) → (0, 0, 64, 64).
    layer._adoptChunk(0, 0, {
      width: 4,
      height: 4,
      tiles: new Uint32Array([packTile(0, 0, TILE_TRANSFORM_IDENTITY), ...new Array(15).fill(0)]),
    });
    // Far-away chunk at (10,10) that will be hidden; if it leaked into the
    // aggregate, bounds would grow far past (0, 0, 64, 64).
    layer._adoptChunk(10, 10, {
      width: 4,
      height: 4,
      tiles: new Uint32Array([packTile(0, 0, TILE_TRANSFORM_IDENTITY), ...new Array(15).fill(0)]),
    });

    const node = new TileLayerNode(layer);
    node.refresh();

    expect(node.chunkNodes).toHaveLength(2);
    node.chunkNodes[1]!.visible = false;

    const bounds = node.getLocalBounds();
    expect(bounds.x).toBe(0);
    expect(bounds.y).toBe(0);
    expect(bounds.width).toBe(64);
    expect(bounds.height).toBe(64);
  });

  it('TileMapNode.getLocalBounds() excludes layer nodes hidden via visible = false', () => {
    const tileset = makeTileset('tiles', 16);
    const layerA = new TileLayer({
      id: 1,
      name: 'a',
      tileWidth: 16,
      tileHeight: 16,
      tilesets: [tileset],
      chunkWidth: 4,
      chunkHeight: 4,
    });
    layerA._adoptChunk(0, 0, {
      width: 4,
      height: 4,
      tiles: new Uint32Array([packTile(0, 0, TILE_TRANSFORM_IDENTITY), ...new Array(15).fill(0)]),
    });
    const layerB = new TileLayer({
      id: 2,
      name: 'b',
      tileWidth: 16,
      tileHeight: 16,
      tilesets: [tileset],
      chunkWidth: 4,
      chunkHeight: 4,
    });
    // Far-away chunk on a second layer that will be hidden entirely.
    layerB._adoptChunk(10, 10, {
      width: 4,
      height: 4,
      tiles: new Uint32Array([packTile(0, 0, TILE_TRANSFORM_IDENTITY), ...new Array(15).fill(0)]),
    });
    const map = new TileMap({
      name: 'm',
      tileWidth: 16,
      tileHeight: 16,
      layers: [layerA, layerB],
    });

    const node = new TileMapNode(map);
    expect(node.layerNodes).toHaveLength(2);
    node.layerNodes[1]!.visible = false;

    const bounds = node.getLocalBounds();
    // Only layerA's chunk (0,0) contributes → (0, 0, 64, 64), matching the
    // bounds as if layerB didn't exist at all.
    expect(bounds.x).toBe(0);
    expect(bounds.y).toBe(0);
    expect(bounds.width).toBe(64);
    expect(bounds.height).toBe(64);
  });

  it('TileLayerNode.getLocalBounds() aggregates a chunk at negative coordinates', () => {
    const tileset = makeTileset('tiles', 16);
    const layer = new TileLayer({
      id: 1,
      name: 'l',
      tileWidth: 16,
      tileHeight: 16,
      tilesets: [tileset],
      chunkWidth: 4,
      chunkHeight: 4,
    });
    layer._adoptChunk(-3, -2, {
      width: 4,
      height: 4,
      tiles: new Uint32Array([packTile(0, 0, TILE_TRANSFORM_IDENTITY), ...new Array(15).fill(0)]),
    });

    const node = new TileLayerNode(layer);
    node.refresh();

    const bounds = node.getLocalBounds();
    // Chunk (-3,-2) at 4x4 tiles of 16px starts at (-3*4*16, -2*4*16) = (-192, -128).
    expect(bounds.x).toBe(-192);
    expect(bounds.y).toBe(-128);
    expect(bounds.width).toBe(64);
    expect(bounds.height).toBe(64);
  });
});

describe('TileLayerNode structural-listener reaction', () => {
  it('adopting a new non-empty chunk adds exactly one TileChunkNode, without touching other chunk nodes', () => {
    const tileset = makeTileset('tiles', 16);
    const layer = new TileLayer({
      id: 1,
      name: 'l',
      tileWidth: 16,
      tileHeight: 16,
      tilesets: [tileset],
      chunkWidth: 4,
      chunkHeight: 4,
    });
    layer._adoptChunk(0, 0, {
      width: 4,
      height: 4,
      tiles: new Uint32Array([packTile(0, 0, TILE_TRANSFORM_IDENTITY), ...new Array(15).fill(0)]),
    });

    const node = new TileLayerNode(layer);
    node.refresh();
    expect(node.chunkNodes).toHaveLength(1);
    const originalNode = node.chunkNodes[0];

    layer._adoptChunk(5, 5, {
      width: 4,
      height: 4,
      tiles: new Uint32Array([packTile(0, 0, TILE_TRANSFORM_IDENTITY), ...new Array(15).fill(0)]),
    });

    expect(node.chunkNodes).toHaveLength(2);
    expect(node.chunkNodes[0]).toBe(originalNode); // untouched, same object identity — no refresh happened
    expect(node.chunkNodes[1]!.chunkX).toBe(5);
    expect(node.chunkNodes[1]!.chunkY).toBe(5);
  });

  it('adopting an empty chunk does not add a TileChunkNode', () => {
    const tileset = makeTileset('tiles', 16);
    const layer = new TileLayer({
      id: 1,
      name: 'l',
      tileWidth: 16,
      tileHeight: 16,
      tilesets: [tileset],
      chunkWidth: 4,
      chunkHeight: 4,
    });
    const node = new TileLayerNode(layer);

    layer._adoptChunk(0, 0, { width: 4, height: 4, tiles: new Uint32Array(16) }); // all-zero = empty

    expect(node.chunkNodes).toHaveLength(0);
  });

  it('evicting a chunk removes and destroys its TileChunkNode', () => {
    const tileset = makeTileset('tiles', 16);
    const layer = new TileLayer({
      id: 1,
      name: 'l',
      tileWidth: 16,
      tileHeight: 16,
      tilesets: [tileset],
      chunkWidth: 4,
      chunkHeight: 4,
    });
    layer._adoptChunk(0, 0, {
      width: 4,
      height: 4,
      tiles: new Uint32Array([packTile(0, 0, TILE_TRANSFORM_IDENTITY), ...new Array(15).fill(0)]),
    });
    const node = new TileLayerNode(layer);
    node.refresh();
    expect(node.chunkNodes).toHaveLength(1);
    expect(node.getLocalBounds().width).toBe(64);
    const removedNode = node.chunkNodes[0]!;
    const destroySpy = vi.spyOn(removedNode, 'destroy');

    layer._evictChunk(0, 0);

    expect(node.chunkNodes).toHaveLength(0);
    expect(destroySpy).toHaveBeenCalledOnce();
    expect(node.getLocalBounds().width).toBe(0);
    expect(node.getLocalBounds().height).toBe(0);
  });

  it('evicting a coordinate with no chunk node is a no-op that does not affect other nodes', () => {
    const tileset = makeTileset('tiles', 16);
    const layer = new TileLayer({
      id: 1,
      name: 'l',
      tileWidth: 16,
      tileHeight: 16,
      tilesets: [tileset],
      chunkWidth: 4,
      chunkHeight: 4,
    });
    layer._adoptChunk(0, 0, {
      width: 4,
      height: 4,
      tiles: new Uint32Array([packTile(0, 0, TILE_TRANSFORM_IDENTITY), ...new Array(15).fill(0)]),
    });
    const node = new TileLayerNode(layer);
    node.refresh();

    layer._evictChunk(9, 9); // never had a node (empty chunk, never adopted)

    expect(node.chunkNodes).toHaveLength(1);
  });

  it('re-adopting at an already-resident coordinate replaces the node with fresh content', () => {
    const tileset = makeTileset('tiles', 16);
    const layer = new TileLayer({
      id: 1,
      name: 'l',
      tileWidth: 16,
      tileHeight: 16,
      tilesets: [tileset],
      chunkWidth: 4,
      chunkHeight: 4,
    });
    layer._adoptChunk(0, 0, {
      width: 4,
      height: 4,
      tiles: new Uint32Array([packTile(0, 0, TILE_TRANSFORM_IDENTITY), ...new Array(15).fill(0)]),
    });
    const node = new TileLayerNode(layer);
    node.refresh();
    const staleNode = node.chunkNodes[0]!;

    layer._adoptChunk(0, 0, {
      width: 4,
      height: 4,
      tiles: new Uint32Array([packTile(0, 1, TILE_TRANSFORM_IDENTITY), ...new Array(15).fill(0)]),
    });

    expect(node.chunkNodes).toHaveLength(1);
    expect(node.chunkNodes[0]).not.toBe(staleNode);
  });

  it("a freshly-adopted chunk node gets the layer's current tint even when opacity/tint have not changed since the last full sync", () => {
    const tileset = makeTileset('tiles', 16);
    const layer = new TileLayer({
      id: 1,
      name: 'l',
      tileWidth: 16,
      tileHeight: 16,
      tilesets: [tileset],
      chunkWidth: 4,
      chunkHeight: 4,
      opacity: 0.5,
      tintColor: 0x00ff00,
    });
    layer._adoptChunk(0, 0, {
      width: 4,
      height: 4,
      tiles: new Uint32Array([packTile(0, 0, TILE_TRANSFORM_IDENTITY), ...new Array(15).fill(0)]),
    });
    const node = new TileLayerNode(layer);
    node.refresh(); // establishes _syncedOpacity=0.5/_syncedTint=0x00ff00 via the initial build's _syncTint()

    // Opacity/tint are unchanged since the initial sync - a naive `_syncTint()`
    // call would short-circuit on its own change-detection guard and skip the
    // newly-added node entirely.
    layer._adoptChunk(1, 0, {
      width: 4,
      height: 4,
      tiles: new Uint32Array([packTile(0, 0, TILE_TRANSFORM_IDENTITY), ...new Array(15).fill(0)]),
    });

    const freshNode = node.chunkNodes.find(n => n.chunkX === 1 && n.chunkY === 0)!;
    expect(freshNode.tint.r).toBe(0);
    expect(freshNode.tint.g).toBe(255);
    expect(freshNode.tint.b).toBe(0);
    expect(freshNode.tint.a).toBe(0.5);
  });

  it('destroy() unsubscribes from the layer — further layer mutation does not affect the destroyed node', () => {
    const tileset = makeTileset('tiles', 16);
    const layer = new TileLayer({
      id: 1,
      name: 'l',
      tileWidth: 16,
      tileHeight: 16,
      tilesets: [tileset],
      chunkWidth: 4,
      chunkHeight: 4,
    });
    const node = new TileLayerNode(layer);
    node.destroy();

    layer._adoptChunk(0, 0, {
      width: 4,
      height: 4,
      tiles: new Uint32Array([packTile(0, 0, TILE_TRANSFORM_IDENTITY), ...new Array(15).fill(0)]),
    });

    expect(node.chunkNodes).toHaveLength(0);
  });
});
