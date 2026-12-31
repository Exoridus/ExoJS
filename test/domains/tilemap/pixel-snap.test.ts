import { PixelSnapMode } from '@codexo/exojs/rendering';
import { TextureRegion } from '@codexo/exojs/rendering';
import { type Texture } from '@codexo/exojs/rendering';
import { describe, expect, it, vi } from 'vitest';

import { type ImageLayerNode } from '../../../src/tilemap/ImageLayerNode';
import { TileLayer } from '../../../src/tilemap/TileLayer';
import { TileLayerNode } from '../../../src/tilemap/TileLayerNode';
import { TileMap } from '../../../src/tilemap/TileMap';
import { TileMapNode } from '../../../src/tilemap/TileMapNode';
import { TileMapView } from '../../../src/tilemap/TileMapView';
import { TileSet } from '../../../src/tilemap/TileSet';

/**
 * Narrow a band's layer-node union to the tile-layer case: these fixtures build
 * tile layers only, so an image-layer node means the fixture drifted.
 */
const asTileLayerNode = (node: ImageLayerNode | TileLayerNode): TileLayerNode => {
  if (!(node instanceof TileLayerNode)) {
    throw new Error('expected a TileLayerNode');
  }

  return node;
};

import { TILE_TRANSFORM_IDENTITY } from '../../../src/tilemap/types';

// ── helpers (conventions shared with nodes.test.ts / view.test.ts) ─────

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

const makeTileset = (name = 'tiles'): TileSet =>
  new TileSet({
    name,
    texture: new TextureRegion(fakeTexture(), { x: 0, y: 0, width: 512, height: 512 }),
    tileWidth: 32,
    tileHeight: 32,
    tileCount: 16,
  });

interface BoundaryLayerOpts {
  readonly id?: number;
  readonly name?: string;
  readonly offsetX?: number;
  readonly offsetY?: number;
}

/**
 * A 40×8 layer (default 32-tile chunks) with tiles written on BOTH sides of
 * the chunk-x boundary: chunks (0,0) and (1,0) are non-empty and loaded, and
 * the tiles at x = 31 / x = 32 are direct neighbours across the seam.
 */
const makeBoundaryLayer = (tileset: TileSet, opts: BoundaryLayerOpts = {}): TileLayer => {
  const layer = new TileLayer({
    id: opts.id ?? 1,
    name: opts.name ?? 'ground',
    width: 40,
    height: 8,
    tileWidth: 32,
    tileHeight: 32,
    tilesets: [tileset],
    ...(opts.offsetX === undefined ? {} : { offsetX: opts.offsetX }),
    ...(opts.offsetY === undefined ? {} : { offsetY: opts.offsetY }),
  });
  const ref = { tileset, localTileId: 0, transform: TILE_TRANSFORM_IDENTITY };

  layer.setTileAt(31, 0, ref); // last column of chunk (0,0)
  layer.setTileAt(32, 0, ref); // first column of chunk (1,0) — across the seam
  layer.setTileAt(0, 7, ref);
  layer.setTileAt(39, 7, ref);

  return layer;
};

/** An empty 4×4 layer - constructible, but produces zero chunk nodes. */
const makeEmptyLayer = (tileset: TileSet, id = 1, name = 'empty'): TileLayer =>
  new TileLayer({ id, name, width: 4, height: 4, tileWidth: 32, tileHeight: 32, tilesets: [tileset] });

/** A 40×8 map with two boundary-spanning layers: background (1), ground (2). */
const makeBoundaryMap = (): { map: TileMap; tileset: TileSet } => {
  const tileset = makeTileset();
  const map = new TileMap({
    name: 'world',
    width: 40,
    height: 8,
    tileWidth: 32,
    tileHeight: 32,
    tilesets: [tileset],
    layers: [makeBoundaryLayer(tileset, { id: 1, name: 'background' }), makeBoundaryLayer(tileset, { id: 2, name: 'ground' })],
  });

  return { map, tileset };
};

/** The pixel-snap mode of every chunk drawable, in build order. */
const chunkModes = (node: TileLayerNode): PixelSnapMode[] => node.chunkNodes.map(chunk => chunk.pixelSnapMode);

// ═══════════════════════════════════════════════════════════════════════
// Defaults
// ═══════════════════════════════════════════════════════════════════════

describe('pixelSnapMode defaults', () => {
  it('defaults to geometry on a fresh TileLayerNode and its chunk drawables', () => {
    const node = new TileLayerNode(makeBoundaryLayer(makeTileset()));

    expect(node.pixelSnapMode).toBe(PixelSnapMode.Geometry);
    expect(node.chunkNodes).toHaveLength(2); // sanity: spans a chunk boundary
    expect(chunkModes(node)).toEqual([PixelSnapMode.Geometry, PixelSnapMode.Geometry]);
  });

  it('defaults to geometry on a fresh TileMapNode and all descendants', () => {
    const { map } = makeBoundaryMap();
    const node = new TileMapNode(map);

    expect(node.pixelSnapMode).toBe(PixelSnapMode.Geometry);
    expect(node.layerNodes).toHaveLength(2);

    for (const layerNode of node.layerNodes) {
      expect(layerNode.pixelSnapMode).toBe(PixelSnapMode.Geometry);
      expect(chunkModes(asTileLayerNode(layerNode))).toEqual([PixelSnapMode.Geometry, PixelSnapMode.Geometry]);
    }
  });

  it('defaults to geometry on a fresh TileMapView and all descendants', () => {
    const { map } = makeBoundaryMap();
    const view = map.createView();

    expect(view.pixelSnapMode).toBe(PixelSnapMode.Geometry);
    expect(view.layers).toHaveLength(2);

    for (const layerNode of view.layers) {
      expect(layerNode.pixelSnapMode).toBe(PixelSnapMode.Geometry);
      expect(chunkModes(asTileLayerNode(layerNode))).toEqual([PixelSnapMode.Geometry, PixelSnapMode.Geometry]);
    }
  });
});

// ═══════════════════════════════════════════════════════════════════════
// TileLayerNode
// ═══════════════════════════════════════════════════════════════════════

describe('TileLayerNode.pixelSnapMode', () => {
  it('cascades geometry and position to every chunk node across the chunk boundary', () => {
    const node = new TileLayerNode(makeBoundaryLayer(makeTileset()));

    expect(node.chunkNodes).toHaveLength(2);

    for (const mode of [PixelSnapMode.Geometry, PixelSnapMode.Position] as const) {
      node.pixelSnapMode = mode;

      expect(node.pixelSnapMode).toBe(mode);
      expect(chunkModes(node)).toEqual([mode, mode]);
    }
  });

  it('throws on an invalid value and atomically keeps the prior mode', () => {
    const node = new TileLayerNode(makeBoundaryLayer(makeTileset()));

    expect(() => {
      node.pixelSnapMode = 99 as PixelSnapMode;
    }).toThrow(/pixelSnapMode/);
    expect(node.pixelSnapMode).toBe(PixelSnapMode.Geometry);
    expect(chunkModes(node)).toEqual([PixelSnapMode.Geometry, PixelSnapMode.Geometry]);

    node.pixelSnapMode = PixelSnapMode.None;

    expect(() => {
      node.pixelSnapMode = 99 as PixelSnapMode;
    }).toThrow(/pixelSnapMode/);
    expect(node.pixelSnapMode).toBe(PixelSnapMode.None);
    expect(chunkModes(node)).toEqual([PixelSnapMode.None, PixelSnapMode.None]);
  });

  it('validates even for an empty layer with no chunk drawables to delegate to', () => {
    const node = new TileLayerNode(makeEmptyLayer(makeTileset()));

    expect(node.chunkNodes).toHaveLength(0);
    expect(node.pixelSnapMode).toBe(PixelSnapMode.Geometry);

    expect(() => {
      node.pixelSnapMode = 99 as PixelSnapMode;
    }).toThrow(/pixelSnapMode/);
    expect(node.pixelSnapMode).toBe(PixelSnapMode.Geometry);

    node.pixelSnapMode = PixelSnapMode.None;
    expect(node.pixelSnapMode).toBe(PixelSnapMode.None);
  });

  it('setting the same value twice is a no-op (no throw, no re-propagation)', () => {
    const node = new TileLayerNode(makeBoundaryLayer(makeTileset()));

    expect(() => {
      node.pixelSnapMode = PixelSnapMode.Geometry; // same as the default
    }).not.toThrow();
    expect(node.pixelSnapMode).toBe(PixelSnapMode.Geometry);

    // Diverge one chunk on purpose, then re-set the same node value: the
    // no-op must not touch the chunk drawables again.
    node.chunkNodes[0].pixelSnapMode = PixelSnapMode.None;
    node.pixelSnapMode = PixelSnapMode.Geometry;

    expect(node.pixelSnapMode).toBe(PixelSnapMode.Geometry);
    expect(chunkModes(node)).toEqual([PixelSnapMode.None, PixelSnapMode.Geometry]);

    // A real change re-propagates to every chunk.
    node.pixelSnapMode = PixelSnapMode.Position;
    expect(chunkModes(node)).toEqual([PixelSnapMode.Position, PixelSnapMode.Position]);
  });

  it('refresh() applies the mode to newly built chunk nodes', () => {
    const tileset = makeTileset();
    const layer = new TileLayer({ id: 1, name: 'l', width: 40, height: 8, tileWidth: 32, tileHeight: 32, tilesets: [tileset] });
    layer.setTileAt(0, 0, { tileset, localTileId: 0, transform: TILE_TRANSFORM_IDENTITY });

    const node = new TileLayerNode(layer);

    node.pixelSnapMode = PixelSnapMode.Geometry;
    expect(node.chunkNodes).toHaveLength(1);

    // A tile in a previously-empty chunk is reflected only after refresh().
    layer.setTileAt(32, 0, { tileset, localTileId: 0, transform: TILE_TRANSFORM_IDENTITY });
    node.refresh();

    expect(node.chunkNodes).toHaveLength(2);
    expect(node.pixelSnapMode).toBe(PixelSnapMode.Geometry);
    expect(chunkModes(node)).toEqual([PixelSnapMode.Geometry, PixelSnapMode.Geometry]);
  });
});

// ═══════════════════════════════════════════════════════════════════════
// TileMapNode
// ═══════════════════════════════════════════════════════════════════════

describe('TileMapNode.pixelSnapMode', () => {
  it('cascades to every layer node and every chunk drawable', () => {
    const { map } = makeBoundaryMap();
    const node = new TileMapNode(map);

    expect(node.layerNodes).toHaveLength(2);

    for (const mode of [PixelSnapMode.Geometry, PixelSnapMode.Position] as const) {
      node.pixelSnapMode = mode;

      expect(node.pixelSnapMode).toBe(mode);

      for (const layerNode of node.layerNodes) {
        expect(layerNode.pixelSnapMode).toBe(mode);
        expect(chunkModes(asTileLayerNode(layerNode))).toEqual([mode, mode]);
      }
    }
  });

  it('throws on an invalid value and atomically keeps the prior mode', () => {
    const { map } = makeBoundaryMap();
    const node = new TileMapNode(map);

    node.pixelSnapMode = PixelSnapMode.Position;

    expect(() => {
      node.pixelSnapMode = 99 as PixelSnapMode;
    }).toThrow(/pixelSnapMode/);
    expect(node.pixelSnapMode).toBe(PixelSnapMode.Position);

    for (const layerNode of node.layerNodes) {
      expect(layerNode.pixelSnapMode).toBe(PixelSnapMode.Position);
      expect(chunkModes(asTileLayerNode(layerNode))).toEqual([PixelSnapMode.Position, PixelSnapMode.Position]);
    }
  });

  it('validates on a map with no layers', () => {
    const map = new TileMap({ name: 'empty', width: 4, height: 4, tileWidth: 32, tileHeight: 32 });
    const node = new TileMapNode(map);

    expect(node.layerNodes).toHaveLength(0);

    expect(() => {
      node.pixelSnapMode = 99 as PixelSnapMode;
    }).toThrow(/pixelSnapMode/);
    expect(node.pixelSnapMode).toBe(PixelSnapMode.Geometry);

    node.pixelSnapMode = PixelSnapMode.None;
    expect(node.pixelSnapMode).toBe(PixelSnapMode.None);
  });

  it('setting the same value twice is a no-op', () => {
    const { map } = makeBoundaryMap();
    const node = new TileMapNode(map);

    node.pixelSnapMode = PixelSnapMode.Geometry;

    expect(() => {
      node.pixelSnapMode = PixelSnapMode.Geometry;
    }).not.toThrow();
    expect(node.pixelSnapMode).toBe(PixelSnapMode.Geometry);
  });

  it('refreshLayers() re-applies the mode to rebuilt and newly added layers', () => {
    const { map, tileset } = makeBoundaryMap();
    const node = new TileMapNode(map);

    node.pixelSnapMode = PixelSnapMode.Geometry;

    map.addLayer(makeBoundaryLayer(tileset, { id: 3, name: 'roofs' }));
    node.refreshLayers();

    expect(node.layerNodes).toHaveLength(3);

    for (const layerNode of node.layerNodes) {
      expect(layerNode.pixelSnapMode).toBe(PixelSnapMode.Geometry);
      expect(chunkModes(asTileLayerNode(layerNode))).toEqual([PixelSnapMode.Geometry, PixelSnapMode.Geometry]);
    }
  });
});

// ═══════════════════════════════════════════════════════════════════════
// TileMapView
// ═══════════════════════════════════════════════════════════════════════

describe('TileMapView.pixelSnapMode', () => {
  it('cascades to every layer node and chunk drawable, banded or not', () => {
    const { map } = makeBoundaryMap();
    // 'background' is banded; 'ground' stays view-owned (unbanded).
    const view = map.createView({ bands: { lower: ['background'] } });

    view.pixelSnapMode = PixelSnapMode.Geometry;

    expect(view.pixelSnapMode).toBe(PixelSnapMode.Geometry);
    expect(view.layers).toHaveLength(2);

    for (const layerNode of view.layers) {
      expect(layerNode.pixelSnapMode).toBe(PixelSnapMode.Geometry);
      expect(chunkModes(asTileLayerNode(layerNode))).toEqual([PixelSnapMode.Geometry, PixelSnapMode.Geometry]);
    }

    view.pixelSnapMode = PixelSnapMode.Position;

    for (const layerNode of view.layers) {
      expect(chunkModes(asTileLayerNode(layerNode))).toEqual([PixelSnapMode.Position, PixelSnapMode.Position]);
    }
  });

  it('throws on an invalid value and atomically keeps the prior mode', () => {
    const { map } = makeBoundaryMap();
    const view = map.createView();

    view.pixelSnapMode = PixelSnapMode.Geometry;

    expect(() => {
      view.pixelSnapMode = 99 as PixelSnapMode;
    }).toThrow(/pixelSnapMode/);
    expect(view.pixelSnapMode).toBe(PixelSnapMode.Geometry);

    for (const layerNode of view.layers) {
      expect(layerNode.pixelSnapMode).toBe(PixelSnapMode.Geometry);
      expect(chunkModes(asTileLayerNode(layerNode))).toEqual([PixelSnapMode.Geometry, PixelSnapMode.Geometry]);
    }
  });

  it('validates on a view over a map with no layers', () => {
    const map = new TileMap({ name: 'empty', width: 4, height: 4, tileWidth: 32, tileHeight: 32 });
    const view = new TileMapView(map);

    expect(view.layers).toHaveLength(0);

    expect(() => {
      view.pixelSnapMode = 99 as PixelSnapMode;
    }).toThrow(/pixelSnapMode/);
    expect(view.pixelSnapMode).toBe(PixelSnapMode.Geometry);

    view.pixelSnapMode = PixelSnapMode.Position;
    expect(view.pixelSnapMode).toBe(PixelSnapMode.Position);
  });

  it('setting the same value twice is a no-op', () => {
    const { map } = makeBoundaryMap();
    const view = map.createView();

    view.pixelSnapMode = PixelSnapMode.Geometry;

    expect(() => {
      view.pixelSnapMode = PixelSnapMode.Geometry;
    }).not.toThrow();
    expect(view.pixelSnapMode).toBe(PixelSnapMode.Geometry);
  });

  it('refreshLayers() applies the mode to nodes built for added layers', () => {
    const { map, tileset } = makeBoundaryMap();
    const view = map.createView();
    const existing = view.getLayerNodeById(1)!;

    view.pixelSnapMode = PixelSnapMode.Geometry;

    map.addLayer(makeBoundaryLayer(tileset, { id: 9, name: 'extra' }));
    view.refreshLayers();

    const added = view.getLayerNodeById(9)!;

    expect(view.getLayerNodeById(1)).toBe(existing); // identity retained
    expect(added.pixelSnapMode).toBe(PixelSnapMode.Geometry);
    expect(chunkModes(added)).toEqual([PixelSnapMode.Geometry, PixelSnapMode.Geometry]);

    for (const layerNode of view.layers) {
      expect(layerNode.pixelSnapMode).toBe(PixelSnapMode.Geometry);
    }
  });
});

// ═══════════════════════════════════════════════════════════════════════
// Render-only contract - purely visual, never a data/geometry mutation
// ═══════════════════════════════════════════════════════════════════════

describe('pixelSnapMode render-only contract', () => {
  it('toggling never rebuilds chunk geometry: pages keep the same reference', () => {
    const node = new TileLayerNode(makeBoundaryLayer(makeTileset()));
    const [first, second] = [node.chunkNodes[0], node.chunkNodes[1]];
    const firstPages = first.pages; // builds + caches against the chunk revision
    const secondPages = second.pages;
    const revisionBefore = node.layer.revision;

    node.pixelSnapMode = PixelSnapMode.Geometry;

    expect(first.pages).toBe(firstPages);
    expect(second.pages).toBe(secondPages);

    node.pixelSnapMode = PixelSnapMode.Position;
    node.pixelSnapMode = PixelSnapMode.None;

    expect(first.pages).toBe(firstPages);
    expect(second.pages).toBe(secondPages);
    expect(node.layer.revision).toBe(revisionBefore); // no revision bump
  });

  it('leaves layer offsets, node transforms, tile data, and bounds untouched', () => {
    const tileset = makeTileset();
    const layer = makeBoundaryLayer(tileset, { offsetX: 64, offsetY: -32 });
    const map = new TileMap({
      name: 'm',
      width: 40,
      height: 8,
      tileWidth: 32,
      tileHeight: 32,
      tilesets: [tileset],
      layers: [layer],
    });
    const view = map.createView();
    const node = view.getLayerNodeById(1)!;
    const seamChunk = node.chunkNodes[1]; // chunk (1,0), origin x = 32 tiles
    const pagesBefore = seamChunk.pages;
    const tileBefore = layer.getTileAt(32, 0)!;
    const rawBefore = layer.getRawTileAt(31, 0);
    const revisionBefore = layer.revision;

    view.pixelSnapMode = PixelSnapMode.Geometry;

    // Layer data and offsets are untouched ...
    expect(layer.offsetX).toBe(64);
    expect(layer.offsetY).toBe(-32);
    expect(layer.getRawTileAt(31, 0)).toBe(rawBefore);
    expect(layer.revision).toBe(revisionBefore);

    const tileAfter = layer.getTileAt(32, 0)!;

    expect(tileAfter.tileset).toBe(tileBefore.tileset);
    expect(tileAfter.localTileId).toBe(tileBefore.localTileId);

    // ... logical node transforms stay logical ...
    expect(node.x).toBe(64);
    expect(node.y).toBe(-32);
    expect(seamChunk.x).toBe(1024); // 1 chunk × 32 tiles × 32 px
    expect(seamChunk.y).toBe(0);

    // ... and the cached geometry plus culling bounds are unchanged.
    expect(seamChunk.pages).toBe(pagesBefore);

    const layerBounds = node.getLocalBounds();

    expect(layerBounds.width).toBe(40 * 32);
    expect(layerBounds.height).toBe(8 * 32);

    const chunkBounds = seamChunk.getLocalBounds();

    expect(chunkBounds.width).toBe(8 * 32); // clamped edge chunk: 8 tiles wide
    expect(chunkBounds.height).toBe(8 * 32);
  });
});
