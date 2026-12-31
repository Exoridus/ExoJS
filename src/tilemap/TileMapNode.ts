import type { NodeSerializer } from '#core/serialization/NodeSerializer';
import type { SerializerBinding } from '#core/extensions/Extension';
import type { ReadonlyRectangle } from '#math/Rectangle';
import { Container } from '#rendering/Container';
import { PixelSnapMode } from '#rendering/pixelSnap';

import { ImageLayer } from './ImageLayer';
import { ImageLayerNode } from './ImageLayerNode';
import { aggregateChildLocalBounds } from './nodeBounds';
import { assertPixelSnapMode } from './pixelSnap';
import { TileLayerNode } from './TileLayerNode';
import { TileMap } from './TileMap';

/**
 * Options for a {@link TileMapNode}.
 * @advanced
 */
export interface TileMapNodeOptions {
  /**
   * Whether the map's chunk nodes participate in per-chunk view culling.
   * Forwarded to every {@link TileLayerNode}. Defaults to `true`.
   */
  readonly cullable?: boolean;
}

// On-disk format: the mode is persisted as its NAME (readable JSON, robust
// against enum renumbering), mapped to/from the numeric enum here.
const pixelSnapModeNames: Record<PixelSnapMode, string> = {
  [PixelSnapMode.None]: 'none',
  [PixelSnapMode.Position]: 'position',
  [PixelSnapMode.Geometry]: 'geometry',
};

const pixelSnapModeFromName: Record<string, PixelSnapMode> = {
  none: PixelSnapMode.None,
  position: PixelSnapMode.Position,
  geometry: PixelSnapMode.Geometry,
};

/**
 * Scene serializer for {@link TileMapNode} - the convenience node that renders a
 * whole {@link TileMap}.
 *
 * Captures the **map reference** (its Loader source key) plus the render-only
 * `pixelSnapMode`; the per-layer / per-chunk nodes are derived from the map and
 * rebuilt on construction, so they are never written. The referenced `TileMap`
 * must be pre-loaded into the target Loader (e.g. `loader.load({ type: 'tileMap', source: 'world.tmj' })`)
 * before deserialize - procedurally-built maps have no source key and cannot be
 * referenced.
 *
 * Standalone `TileLayerNode` / `TileMapBand` placement (the actor-interleaving
 * cases) is not yet covered.
 *
 * @internal - adopted through {@link TileMapNode.serializerBinding}.
 */
export const tileMapNodeSerializer: NodeSerializer<TileMapNode> = {
  write(node, ctx) {
    const out: Record<string, unknown> = {};
    const source = ctx.keyFor(node.map);

    if (source !== null) {
      out.map = source;
    }

    if (node.pixelSnapMode !== PixelSnapMode.None) {
      out.pixelSnapMode = pixelSnapModeNames[node.pixelSnapMode];
    }

    return out;
  },
  read(data, ctx) {
    const map = ctx.resolveAsset(data.map, TileMap);

    if (map === null) {
      throw new Error(
        'TileMapNode deserialize requires its TileMap to be pre-loaded into the Loader (procedural maps have no source key).',
      );
    }

    const node = new TileMapNode(map);

    if (typeof data.pixelSnapMode === 'string') {
      const mode = pixelSnapModeFromName[data.pixelSnapMode];

      if (mode !== undefined) {
        node.pixelSnapMode = mode;
      }
    }

    return node;
  },
};

/**
 * A convenience scene node that renders a whole {@link TileMap} as a
 * {@link Container} of one node per renderable layer - a {@link TileLayerNode}
 * per tile layer and an {@link ImageLayerNode} per image layer, interleaved
 * back-to-front by the map's combined document order
 * ({@link import('./TileMap').TileMap.renderableLayers}).
 *
 * `TileMapNode` owns **only** its layer nodes - never application actors. Use
 * it for the simple, non-interleaved case (no actors between layers); for
 * actor interleaving, place individual `TileLayerNode`s / `ImageLayerNode`s
 * into your own scene graph instead (see `TileMapView`).
 *
 * The node references - but never owns - the {@link TileMap}: destroying the
 * node frees its layer/chunk nodes and their cached GPU geometry, while the
 * `TileMap` data and Loader-owned textures survive (free them via
 * `TileMap.destroy()` / `Loader.destroy()` respectively).
 *
 * Layers added to or removed from the map after construction are reflected only
 * after {@link TileMapNode.refreshLayers}.
 *
 * @advanced
 */
export class TileMapNode extends Container {
  /** Scene serializer for the map reference and pixel-snap mode; the layer nodes are rebuilt from the map. @advanced */
  public static override readonly serializerBinding: SerializerBinding<TileMapNode> = {
    typeName: 'TileMapNode',
    target: TileMapNode,
    serializer: tileMapNodeSerializer,
  };

  private readonly _map: TileMap;
  private readonly _cullChunks: boolean;
  private readonly _layerNodes: Array<TileLayerNode | ImageLayerNode> = [];
  private _pixelSnapMode: PixelSnapMode = PixelSnapMode.Geometry;

  public constructor(map: TileMap, options?: TileMapNodeOptions) {
    super();

    this._map = map;
    this._cullChunks = options?.cullable ?? true;

    this._buildLayerNodes();

    if (!this._map.bounded) {
      this.cullable = false;
    }
  }

  /** The runtime map this node renders. */
  public get map(): TileMap {
    return this._map;
  }

  /**
   * Render-only pixel-snap mode applied to every layer (and forwarded to every
   * chunk node, current and rebuilt). Snaps tile chunk origins to the active
   * render target's device-pixel grid for crisp tiles; with integer tile pitch
   * the grid stays exact and adjacent chunks/layers cannot drift apart. Purely
   * visual - tile data, layer offsets, chunk revisions, and culling are
   * unchanged. Setting the current value is a no-op; an invalid value throws and
   * leaves the prior mode unchanged.
   *
   * Defaults to `Geometry` because a tile grid is made of quads that share
   * their edges: left unsnapped, a boundary landing between two device pixels
   * is sampled across both, so the seams blur and shimmer as the view moves.
   * Set `None` to opt out.
   *
   * @default PixelSnapMode.Geometry
   * @stable
   */
  public get pixelSnapMode(): PixelSnapMode {
    return this._pixelSnapMode;
  }

  public set pixelSnapMode(mode: PixelSnapMode) {
    if (mode === this._pixelSnapMode) {
      return;
    }

    assertPixelSnapMode(mode);
    this._pixelSnapMode = mode;

    for (const node of this._layerNodes) {
      node.pixelSnapMode = mode;
    }
  }

  /**
   * The layer render nodes - tile and image alike - in the map's combined
   * document order.
   */
  public get layerNodes(): ReadonlyArray<TileLayerNode | ImageLayerNode> {
    return this._layerNodes;
  }

  /**
   * Find the layer node rendering the named layer (tile or image; first match
   * in document order), or `undefined`.
   */
  public getLayerNode(name: string): TileLayerNode | ImageLayerNode | undefined {
    return this._layerNodes.find(node => node.layer.name === name);
  }

  /**
   * Rebuild the layer-node children from the map's current renderable layers.
   * Call after tile or image layers are structurally added to or removed from
   * the map.
   */
  public refreshLayers(): this {
    const previous = [...this._layerNodes];

    this.removeChildren();
    this._layerNodes.length = 0;

    for (const node of previous) {
      node.destroy();
    }

    this._buildLayerNodes();

    return this;
  }

  /**
   * Recomputed lazily on read, so it writes `_localBounds` directly rather than
   * going through `setLocalBounds`: an invalidating write inside a getter
   * would re-dirty the node on every read.
   */
  public override getLocalBounds(): ReadonlyRectangle {
    const bounds = this._localBounds;

    // Reading the pixel extents directly (rather than gating on `bounded`)
    // is what narrows them to numbers - `bounded` is a plain boolean getter.
    const { pixelHeight, pixelWidth } = this._map;

    bounds.set(0, 0, 0, 0);

    if (this._map.projection.orientation !== 'orthogonal') {
      aggregateChildLocalBounds(this._layerNodes, bounds);
    } else if (pixelWidth !== undefined && pixelHeight !== undefined) {
      bounds.set(this._map.projection.originX, this._map.projection.originY, pixelWidth, pixelHeight);
    } else if (this._layerNodes.length > 0) {
      aggregateChildLocalBounds(this._layerNodes, bounds);
    }

    return bounds;
  }

  public override destroy(): void {
    const layerNodes = [...this._layerNodes];

    this._layerNodes.length = 0;

    super.destroy();

    for (const node of layerNodes) {
      node.destroy();
    }
  }

  private _buildLayerNodes(): void {
    for (const layer of this._map.renderableLayers) {
      const node = layer instanceof ImageLayer ? new ImageLayerNode(layer) : new TileLayerNode(layer, { cullable: this._cullChunks });

      // Unconditional: a node built after the map was set to `None` has to
      // inherit that too, not just a non-default mode.
      node.pixelSnapMode = this._pixelSnapMode;

      this._layerNodes.push(node);
      this.addChild(node);
    }
  }
}
