import type { RendererBinding } from '#core/extensions/Extension';
import type { ReadonlyRectangle } from '#math/Rectangle';
import { Drawable } from '#rendering/Drawable';
import { observeTextureChanges } from '#rendering/texture/deferredTexture';
import type { Texture } from '#rendering/texture/Texture';

import type { ArtworkReach, ChunkPage } from './chunkGeometry';
import { artworkReach, buildChunkPages } from './chunkGeometry';
import { createTileChunkRenderer } from './createTileChunkRenderer';
import type { ReadonlyTileChunk } from './TileChunk';
import { TileChunk } from './TileChunk';
import { TileProjection } from './TileProjection';
import type { TileSet } from './TileSet';
import type { PackedTile } from './types';
import { unpackTile } from './types';

/**
 * A single renderable tile chunk. One `TileChunkNode` is a {@link Drawable}
 * that owns the batched quad geometry for exactly one {@link ReadonlyTileChunk}
 * of one {@link import('./TileLayer').TileLayer}. Orthogonal nodes draw the
 * whole chunk, or one of its rows, from the chunk's pixel origin; isometric
 * nodes draw one diagonal slice and share the projection origin to keep pixel
 * snapping independent of chunk layout.
 *
 * Geometry is built lazily and cached against the source chunk's `revision`:
 * the renderer reads {@link TileChunkNode.pages} on each visible frame, but a
 * rebuild only happens when the underlying chunk actually changed. Off-screen
 * chunks are culled by their accurate {@link getLocalBounds} before `render`
 * is ever called, so a camera pan rebuilds nothing.
 *
 * The node references - but never owns - the runtime chunk, tilesets, and
 * tileset textures. Destroying it releases only its cached CPU geometry; the
 * `TileMap`/`TileLayer` data and Loader-owned textures are untouched.
 *
 * @internal Package-internal render node; it brings its own renderer, which
 * each application creates on first draw. Applications use
 * {@link TileMapNode} / {@link TileLayerNode}.
 */
export class TileChunkNode extends Drawable {
  public static override readonly rendererBinding: RendererBinding = {
    targets: [TileChunkNode],
    create: createTileChunkRenderer,
  };

  private readonly _chunk: ReadonlyTileChunk;
  private readonly _tilesets: readonly TileSet[];
  private readonly _tileWidth: number;
  private readonly _tileHeight: number;
  private readonly _projection: TileProjection;
  private readonly _geometryX: number;
  private readonly _geometryY: number;
  private readonly _firstTileX: number;
  private readonly _firstTileY: number;
  /** Isometric diagonal, staggered/hexagonal band, or orthogonal row this node draws alone. */
  public readonly diagonal: number | undefined;
  public readonly depth: number;
  public readonly firstColumn: number;

  private _pages: ChunkPage[] = [];
  private _builtRevision = -1;
  private _reach: ArtworkReach | undefined;
  private readonly _textureSubscriptions = new Map<Texture, () => void>();
  private _observedRevision = -1;

  /**
   * Bound once so `TileChunk._addDirtyListener`/`_removeDirtyListener` add and
   * remove the SAME function reference. Pushes the chunk's revision bump onto
   * this node's own content revision (see `TileChunk._dirtyListeners`) so a
   * `RetainedContainer` ancestor - which skips walking a content-clean
   * subtree entirely - observes the mutation and re-collects instead of
   * replaying stale cached geometry.
   */
  private readonly _onChunkDirty = (written: PackedTile | undefined, previous: PackedTile | undefined, revision: number): void => {
    // A reentrant edit can supersede this notification before it reaches us.
    if (
      written !== undefined &&
      previous !== undefined &&
      this._observedRevision === revision - 1 &&
      this._textureForTile(written) === this._textureForTile(previous) &&
      this._chunk.revision === revision
    ) {
      this._observedRevision = revision;
    } else {
      this._syncTextureSubscriptions();
    }

    this.invalidateContent();
  };

  /**
   * @param chunk          The readonly chunk this node renders.
   * @param tilesets       The owning layer's tileset array.
   * @param tileWidth      Map/layer tile cell width in pixels.
   * @param tileHeight     Map/layer tile cell height in pixels.
   * @param chunkWidthTiles  The layer's (unclamped) chunk width in tiles, used
   *                         to compute the chunk's pixel origin. Edge chunks
   *                         report a smaller `chunk.width`, but always start at
   *                         `cx * chunkWidthTiles`.
   * @param chunkHeightTiles The layer's (unclamped) chunk height in tiles.
   * @param reach          How far the tilesets' artwork reaches past a cell; computed from
   *                       `tilesets` when omitted.
   */
  public constructor(
    chunk: ReadonlyTileChunk,
    tilesets: readonly TileSet[],
    tileWidth: number,
    tileHeight: number,
    chunkWidthTiles: number,
    chunkHeightTiles: number,
    projection = new TileProjection({ tileWidth, tileHeight }),
    diagonal?: number,
    reach?: ArtworkReach,
  ) {
    super();

    this._chunk = chunk;
    this._tilesets = tilesets;
    this._tileWidth = tileWidth;
    this._tileHeight = tileHeight;
    this._projection = projection;
    this.diagonal = diagonal;
    this._reach = reach;
    const tx = chunk.cx * chunkWidthTiles;
    const ty = chunk.cy * chunkHeightTiles;
    this._firstTileX = tx;
    this._firstTileY = ty;

    if (projection.staggered) {
      // Bands of every chunk interleave by their global index, so the
      // per-band nodes sort into the order Tiled draws the whole map in.
      this.depth = (projection.staggerAxis === 'x' ? ty * 2 : ty) + (diagonal ?? 0);
      this.firstColumn = tx;
    } else if (projection.orientation === 'isometric') {
      this.depth = tx + ty + (diagonal ?? 0);
      this.firstColumn = tx + Math.max(0, (diagonal ?? 0) - chunk.height + 1);
    } else {
      // Whole chunks sort row-major; per-row nodes interleave by grid row like staggered bands.
      this.depth = ty + (diagonal ?? 0);
      this.firstColumn = tx;
    }

    const position = projection.tileToPixel(tx, ty);
    // Isometric, staggered and hexagonal chunks place their cells relative to
    // the projection origin rather than to the chunk corner.
    const shared = projection.orientation !== 'orthogonal';
    this._geometryX = shared ? position.x - projection.originX : 0;
    this._geometryY = shared ? position.y - projection.originY : 0;
    // Shared origin keeps pixel snapping coherent when projected pitches are fractional.
    this.setPosition(shared ? projection.originX : position.x, shared ? projection.originY : position.y);

    // `loadedChunks()` always yields the concrete `TileChunk` behind the
    // readonly view (see TileLayer); the guard is defensive only.
    if (chunk instanceof TileChunk) {
      chunk._addDirtyListener(this._onChunkDirty);
    }

    this._syncTextureSubscriptions();
  }

  /** The signed chunk coordinates this node renders. */
  public get chunkX(): number {
    return this._chunk.cx;
  }

  public get chunkY(): number {
    return this._chunk.cy;
  }

  /**
   * The revision-cached per-tileset page geometry. Rebuilt only when the source
   * chunk's `revision` advances; otherwise the same arrays are returned.
   * @internal Read by the per-backend tile chunk renderer.
   */
  public get pages(): readonly ChunkPage[] {
    if (this._builtRevision !== this._chunk.revision) {
      this._syncTextureSubscriptions();
      this._pages = buildChunkPages(
        this._chunk,
        this._tilesets,
        this._tileWidth,
        this._tileHeight,
        this._projection,
        this.diagonal,
        this._geometryX,
        this._geometryY,
        this._firstTileX,
        this._firstTileY,
      );
      this._builtRevision = this._chunk.revision;
    }

    return this._pages;
  }

  /** `true` when the chunk has no drawable tiles (no geometry, no draw calls). */
  public get isEmpty(): boolean {
    return this.pages.length === 0;
  }

  /**
   * Recomputed lazily on read, so it writes `_localBounds` directly rather than
   * going through `setLocalBounds`: an invalidating write inside a getter
   * would re-dirty the node on every read.
   */
  public override getLocalBounds(): ReadonlyRectangle {
    if (this._projection.staggered) {
      return this._staggeredBounds();
    }

    const iso = this._projection.orientation === 'isometric';

    if (!iso) {
      const reach = (this._reach ??= artworkReach(this._tilesets, this._tileWidth, this._tileHeight));
      const top = (this.diagonal ?? 0) * this._tileHeight - reach.top;
      const rows = this.diagonal === undefined ? this._chunk.height : 1;

      return this._localBounds.set(
        -reach.left,
        top,
        this._chunk.width * this._tileWidth + reach.left + reach.right,
        rows * this._tileHeight + reach.top + reach.bottom,
      );
    }

    const d = this.diagonal;
    const minX = d === undefined ? 0 : Math.max(0, d - this._chunk.height + 1);
    const maxX = d === undefined ? this._chunk.width - 1 : Math.min(this._chunk.width - 1, d);
    const minY = d === undefined ? 0 : d - maxX;
    const maxY = d === undefined ? this._chunk.height - 1 : d - minX;
    let left = ((minX - maxY - 1) * this._tileWidth) / 2;
    let top = ((minX + maxY) * this._tileHeight) / 2;
    let right = ((maxX - minY + 1) * this._tileWidth) / 2;
    let bottom = ((maxX + minY) * this._tileHeight) / 2 + this._tileHeight;
    const baseLeft = left;
    const baseTop = top;
    const baseRight = right;
    const baseBottom = bottom;

    for (const tileset of this._tilesets) {
      left = Math.min(left, baseLeft + tileset.offsetX);
      top = Math.min(top, baseTop + this._tileHeight - tileset.tileHeight + tileset.offsetY);
      right = Math.max(right, baseRight + tileset.tileWidth - this._tileWidth + tileset.offsetX);
      bottom = Math.max(bottom, baseBottom + tileset.offsetY);
    }

    return this._localBounds.set(left + this._geometryX, top + this._geometryY, right - left, bottom - top);
  }

  /** The cells of this node's band (or the whole chunk), widened by every tileset's artwork overhang. */
  private _staggeredBounds(): ReadonlyRectangle {
    const projection = this._projection;
    const band = this.diagonal;
    let firstRow = 0;
    let rows = this._chunk.height;

    if (band !== undefined) {
      firstRow = projection.staggerAxis === 'x' ? Math.floor(band / 2) : band;
      rows = 1;
    }

    const cells = projection.getBounds(this._firstTileX, this._firstTileY + firstRow, this._chunk.width, rows);
    let left = cells.x - projection.originX;
    let top = cells.y - projection.originY;
    let right = left + cells.width;
    let bottom = top + cells.height;
    const baseLeft = left;
    const baseTop = top;
    const baseRight = right;
    const baseBottom = bottom;

    for (const tileset of this._tilesets) {
      left = Math.min(left, baseLeft + tileset.offsetX);
      top = Math.min(top, baseTop + projection._cellHeight - tileset.tileHeight + tileset.offsetY);
      right = Math.max(right, baseRight + tileset.tileWidth - projection._cellWidth + tileset.offsetX);
      bottom = Math.max(bottom, baseBottom + tileset.offsetY);
    }

    return this._localBounds.set(left, top, right - left, bottom - top);
  }

  public override destroy(): void {
    if (this.destroyed) {
      return;
    }

    if (this._chunk instanceof TileChunk) {
      this._chunk._removeDirtyListener(this._onChunkDirty);
    }

    for (const stop of this._textureSubscriptions.values()) {
      stop();
    }

    this._textureSubscriptions.clear();
    this._pages = [];
    this._builtRevision = -1;

    super.destroy();
  }

  private _textureForTile(packed: PackedTile): Texture | undefined {
    const tile = unpackTile(packed);

    return tile === null ? undefined : this._tilesets[tile.tilesetIndex]?.getTileTexture(tile.localTileId)?.texture;
  }

  private _syncTextureSubscriptions(): void {
    if (this.destroyed || this._observedRevision === this._chunk.revision) {
      return;
    }

    const textures = new Set<Texture>();

    // Read authored cells, not emitted pages: a still-empty image must notify
    // this node when it becomes drawable. Unused collection images cost no
    // subscriptions, and repeated cells/tilesets share one observer per texture.
    for (let y = 0; y < this._chunk.height; y++) {
      for (let x = 0; x < this._chunk.width; x++) {
        const texture = this._textureForTile(this._chunk.getRawAt(x, y));

        if (texture !== undefined) {
          textures.add(texture);
        }
      }
    }

    for (const [texture, stop] of this._textureSubscriptions) {
      if (!textures.has(texture)) {
        stop();
        this._textureSubscriptions.delete(texture);
      }
    }

    for (const texture of textures) {
      if (!this._textureSubscriptions.has(texture)) {
        let width = texture.width;
        let height = texture.height;
        const stop = observeTextureChanges(this, texture, () => {
          if (width !== texture.width || height !== texture.height) {
            width = texture.width;
            height = texture.height;
            this._builtRevision = -1;
            this._reach = undefined;
          }
        });

        this._textureSubscriptions.set(texture, stop);
      }
    }

    this._observedRevision = this._chunk.revision;
  }
}
