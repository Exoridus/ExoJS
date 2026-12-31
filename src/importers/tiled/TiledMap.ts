import type { AssetFactory } from '#assets/AssetFactory';
import type { AssetSourceCodec } from '#assets/AssetSourceCodec';
import { type AssetRequest, AssetType } from '#assets/AssetType';
import { binarySourceCodec } from '#assets/AssetSourceCodec';
import type { Texture } from '#rendering/texture/Texture';
import { TextureRegion } from '#rendering/texture/TextureRegion';
import type { ChunkPayload, ChunkSource } from '#tilemap/ChunkSource';
import type { ObjectPoint, TileMapObject, TextStyle } from '#tilemap/ObjectLayer';
import type { ResolvedTile, TileAnimationFrame, TileDefinition, TileProperties, TilePropertyValue, TileTransform } from '#tilemap/types';
import { ImageLayer } from '#tilemap/ImageLayer';
import { ObjectLayer } from '#tilemap/ObjectLayer';
import { packTile, TilePropertyKind } from '#tilemap/types';
import { TileLayer } from '#tilemap/TileLayer';
import { TileMap } from '#tilemap/TileMap';
import { TileProjection } from '#tilemap/TileProjection';
import { TileSet } from '#tilemap/TileSet';

import type {
  TiledChunkData,
  TiledClassPropertyValueData,
  TiledMapData,
  TiledObjectData,
  TiledOrientation,
  TiledPropertyData,
  TiledRenderOrder,
  TiledTileData,
} from './data';
import { decodeTiledLayerData } from './decodeLayerData';
import {
  maskTiledGid,
  TILED_FLIPPED_DIAGONALLY_FLAG,
  TILED_FLIPPED_HORIZONTALLY_FLAG,
  TILED_FLIPPED_VERTICALLY_FLAG,
  TILED_ROTATED_HEXAGONAL_120_FLAG,
} from './gid';
import { loadTiledMap } from './loadTiledMap';
import { getTiledObjectAnchorOffset, resolveTiledObjectAlignment } from './objectAlignment';
import { isJsonMap, tiledSourceFormat } from './tiledFormat';
import { jsonStringCodec } from './tiledJsonCodec';
import { createTiledLayer, TiledGroupLayer, TiledImageLayer, type TiledLayer, TiledObjectLayer, TiledTileLayer } from './TiledLayer';
import type { TiledObject } from './TiledObject';
import { resolveTiledOptions, type TiledLoadOptions } from './tiledOptions';
import type { TiledTileset } from './TiledTileset';
import { acquireXmlText, tiledUtf8, XML_BYTES } from './tiledUtf8';
import type { XmlReader } from './tiledXml';
import { resolveTiledUrl } from './url';
import { checkImageCollectionSize, TiledFormatError, validateTiledMapData } from './validate';

/**
 * A parsed and validated Tiled map (`.tmj` or `.tmx`).
 *
 * `TiledMap` represents the parsed Tiled source format. `TileMap` is the
 * format-independent ExoJS runtime map used for rendering, queries, and
 * mutation.
 *
 * Construction validates that {@link tilesets} cover a non-overlapping,
 * duplicate-free range of global tile ids, and that every GID referenced by
 * {@link layers} (tile layer cells, infinite-map chunks, and tile object
 * `gid`s) falls within one of those ranges. Both checks throw
 * {@link TiledFormatError} on failure.
 */
export class TiledMap {
  /**
   * The asset type that loads the raw Tiled source model. Naming the class in
   * a descriptor is enough to load one; no extension is needed:
   * `load({ type: TiledMap, source: 'world.tmj' })`.
   */
  public static get assetType(): TiledSourceAssetType {
    return tiledSourceType;
  }

  /** Resolved URL this map was loaded from. */
  public readonly source: string;
  /** The validated raw map data this instance was built from. */
  public readonly data: TiledMapData;

  public readonly orientation: TiledOrientation;
  public readonly renderOrder?: TiledRenderOrder | undefined;
  public readonly class: string;
  /** Map width in tiles. */
  public readonly width: number;
  /** Map height in tiles. */
  public readonly height: number;
  /** Tile grid cell width in pixels. */
  public readonly tileWidth: number;
  /** Tile grid cell height in pixels. */
  public readonly tileHeight: number;
  public readonly infinite: boolean;
  /** Staggered and hexagonal maps: the shifted axis. Tiled's default `'y'` when the file leaves it out. */
  public readonly staggerAxis: 'x' | 'y';
  /** Staggered and hexagonal maps: which rows or columns are shifted. Tiled's default `'odd'` when the file leaves it out. */
  public readonly staggerIndex: 'odd' | 'even';
  /** Hexagonal maps: length of the straight sides along the stagger axis; `0` otherwise. */
  public readonly hexSideLength: number;
  public readonly backgroundColor?: string | undefined;
  public readonly layers: readonly TiledLayer[];
  /** Tilesets used by this map, sorted by {@link TiledTileset.firstGid} ascending. */
  public readonly tilesets: readonly TiledTileset[];
  public readonly properties: readonly TiledPropertyData[];

  private readonly _imageTextures: ReadonlyMap<number, Texture>;
  private _chunkSources = new Map<number, ChunkSource>();

  public constructor(
    source: string,
    data: TiledMapData,
    tilesets: readonly TiledTileset[],
    imageTextures: ReadonlyMap<number, Texture> = new Map(),
  ) {
    this.source = source;
    this.data = data;
    this.orientation = data.orientation;
    this.renderOrder = data.renderorder;
    this.class = data.class ?? '';
    this.width = data.width;
    this.height = data.height;
    this.tileWidth = data.tilewidth;
    this.tileHeight = data.tileheight;
    this.infinite = data.infinite;
    this.staggerAxis = data.staggeraxis ?? 'y';
    this.staggerIndex = data.staggerindex ?? 'odd';
    this.hexSideLength = data.orientation === 'hexagonal' ? (data.hexsidelength ?? 0) : 0;
    this.backgroundColor = data.backgroundcolor;
    this.properties = data.properties ?? [];
    this._imageTextures = imageTextures;
    this.layers = data.layers.map(createTiledLayer);
    this.tilesets = sortAndValidateTilesetRanges(tilesets, source);

    checkGidCoverage(this, source);
  }

  /**
   * Returns the tileset that owns `gid`, or `undefined` if `gid` is `0`
   * (the empty-cell sentinel) or is not covered by any tileset.
   *
   * Flip/rotation flag bits are masked off before the range lookup, so the
   * raw GID values found in {@link TiledTileLayer.data}/`chunks` and
   * {@link TiledObject.gid} can be passed directly.
   */
  public findTilesetForGid(gid: number): TiledTileset | undefined {
    const id = maskTiledGid(gid);

    if (id === 0) {
      return undefined;
    }

    for (const tileset of this.tilesets) {
      if (id >= tileset.firstGid && id <= tileset.lastGid) {
        return tileset;
      }
    }

    return undefined;
  }

  /** Looks up a custom property by name. */
  public getProperty(name: string): TiledPropertyData | undefined {
    return this.properties.find(property => property.name === name);
  }

  /**
   * Convert this parsed Tiled source model into a format-independent runtime
   * {@link TileMap} from `@codexo/exojs/tilemap`.
   *
   * Orthogonal, isometric, staggered and hexagonal maps with atlas and
   * collection-of-images tilesets are supported. A tileset with no image at
   * all, or a hexagonal tile rotated by 60 or 120 degrees, throws
   * {@link TiledFormatError} rather than silently producing wrong (misplaced)
   * or empty geometry. Tile layers become renderable `TileLayer`s, object groups become data-only
   * `ObjectLayer`s, and image layers become data-only `ImageLayer`s; group
   * layer children are flattened in document order.
   *
   * The runtime map has no group node, so each group's own style is baked into
   * its children as Tiled composes it: `visible` ANDs, `opacity` and the
   * parallax factors multiply, the offsets add, and tint colours multiply per
   * colour channel. Object layers carry that same composed style; they are
   * data-only, so applying it is the consumer's job.
   *
   * An `infinite: true` (chunked) tile layer converts to an **unbounded**
   * runtime `TileLayer` with no tiles populated eagerly - its data streams in
   * on demand via the {@link ChunkSource} built for it, retrievable with
   * {@link getChunkSource} after this call returns.
   *
   * The returned `TileMap` does **not** own the tileset textures - they remain
   * in the Loader cache. Destroying the returned map does not unload textures.
   */
  public toTileMap(): TileMap {
    // Build into a fresh map: a conversion that throws must leave the
    // providers of the previous conversion intact.
    const chunkSources = new Map<number, ChunkSource>();

    if (this.orientation === 'hexagonal') {
      rejectHexagonalRotations(this.layers, this.source);
    }

    walkLayers(this.layers, 'layers', (layer, layerPath) => {
      const pending = layer instanceof TiledObjectLayer ? layer.objects.find(object => object.templatePending) : undefined;

      if (pending !== undefined) {
        throw new TiledFormatError(
          this.source,
          layerPath,
          `object ${pending.id} is placed from template "${pending.template ?? ''}", which is merged in only when the map is loaded through the Loader`,
        );
      }
    });

    const projection = new TileProjection({
      orientation: this.orientation,
      tileWidth: this.tileWidth,
      tileHeight: this.tileHeight,
      originX: this.orientation === 'isometric' ? (this.height * this.tileWidth) / 2 : 0,
      staggerAxis: this.staggerAxis,
      staggerIndex: this.staggerIndex,
      hexSideLength: this.hexSideLength,
    });

    // Build runtime tilesets: an atlas texture, or one texture per tile for a
    // collection of images. A tileset with neither is unusable and throws
    // TiledFormatError rather than being dropped - a skipped tileset makes every
    // cell and tile object that references it disappear without a diagnostic.
    const runtimeTilesets: TileSet[] = [];
    // indexToRuntime[i] = runtime TileSet for tilesets[i], or null for a hole in
    // the (caller-supplied) tilesets array.
    const indexToRuntime: Array<TileSet | null> = [];

    for (let i = 0; i < this.tilesets.length; i++) {
      const tiledTs = this.tilesets[i];

      if (!tiledTs) {
        indexToRuntime.push(null);
        continue;
      }

      if (!tiledTs.texture && tiledTs.tileTextures.size > 0) {
        const rts = buildCollectionTileSet(tiledTs, this.source);

        runtimeTilesets.push(rts);
        indexToRuntime.push(rts);
        continue;
      }

      if (!tiledTs.texture) {
        throw new TiledFormatError(
          this.source,
          `tilesets/${tiledTs.name}`,
          `tileset "${tiledTs.name}" has no image; an atlas tileset needs an ` + `"image" that resolves to a loaded texture`,
        );
      }

      const tw = tiledTs.imageWidth ?? tiledTs.texture.width;
      const th = tiledTs.imageHeight ?? tiledTs.texture.height;
      const region = new TextureRegion(tiledTs.texture, { x: 0, y: 0, width: tw, height: th });
      const rts = new TileSet({
        name: tiledTs.name,
        texture: region,
        tileWidth: tiledTs.tileWidth,
        tileHeight: tiledTs.tileHeight,
        tileCount: tiledTs.tileCount,
        columns: tiledTs.columns,
        spacing: tiledTs.spacing,
        margin: tiledTs.margin,
        class: tiledTs.class,
        offsetX: tiledTs.tileOffset.x,
        offsetY: tiledTs.tileOffset.y,
      });

      applyTileDefinitions(rts, tiledTs);
      runtimeTilesets.push(rts);
      indexToRuntime.push(rts);
    }

    // Collect and convert tile + object + image layers, flattening group layers.
    // `order` records each converted renderable (tile or image) layer's id in
    // document (flattened, walk) order - object layers are excluded, matching
    // TileMap.documentOrder's contract.
    //
    // The runtime map has no group node, so each enclosing group's own style has
    // to be folded into its children as they are converted (`group`), or it would
    // simply be dropped: a hidden group would render, a half-transparent one
    // would render opaque, and an offset/parallax/tint group would place and
    // shade its children as if it were at the identity.
    const runtimeLayers: TileLayer[] = [];
    const runtimeObjectLayers: ObjectLayer[] = [];
    const runtimeImageLayers: ImageLayer[] = [];
    const order: number[] = [];

    const convertLayers = (layers: readonly TiledLayer[], group: TiledGroupStyle): void => {
      for (const layer of layers) {
        if (layer instanceof TiledGroupLayer) {
          convertLayers(layer.layers, composeGroupStyle(group, layer));
        } else if (layer instanceof TiledTileLayer) {
          const chunked = layer.chunks !== undefined;
          const rLayer = new TileLayer({
            id: layer.id,
            name: layer.name,
            ...(chunked ? {} : { width: layer.width, height: layer.height }),
            tilesets: runtimeTilesets,
            tileWidth: this.tileWidth,
            tileHeight: this.tileHeight,
            projection,
            visible: group.visible && layer.visible,
            opacity: group.opacity * layer.opacity,
            offsetX: group.offsetX + layer.offsetX,
            offsetY: group.offsetY + layer.offsetY,
            parallaxX: group.parallaxX * layer.parallaxX,
            parallaxY: group.parallaxY * layer.parallaxY,
            class: layer.class,
            tintColor: multiplyTiledTint(group.tintColor, parseTiledColor(layer.tintColor)),
          });

          if (layer.data) {
            populateTileLayer(rLayer, layer.data, this.tilesets, indexToRuntime, layer.width);
          } else if (chunked) {
            chunkSources.set(layer.id, buildTiledChunkSource(layer, rLayer, this.tilesets, indexToRuntime, this.source));
          }

          runtimeLayers.push(rLayer);
          order.push(layer.id);
        } else if (layer instanceof TiledObjectLayer) {
          runtimeObjectLayers.push(convertObjectLayer(layer, this.tilesets, indexToRuntime, this.orientation, group, projection));
        } else if (layer instanceof TiledImageLayer) {
          runtimeImageLayers.push(
            new ImageLayer({
              id: layer.id,
              name: layer.name,
              class: layer.class,
              image: resolveTiledUrl(layer.image, this.source),
              texture: this._imageTextures.get(layer.id) ?? null,
              visible: group.visible && layer.visible,
              opacity: group.opacity * layer.opacity,
              offsetX: group.offsetX + layer.offsetX,
              offsetY: group.offsetY + layer.offsetY,
              parallaxX: group.parallaxX * layer.parallaxX,
              parallaxY: group.parallaxY * layer.parallaxY,
              tintColor: multiplyTiledTint(group.tintColor, parseTiledColor(layer.tintColor)),
              repeatX: layer.repeatX,
              repeatY: layer.repeatY,
              properties: convertProperties(layer.properties),
            }),
          );
          order.push(layer.id);
        }
      }
    };

    convertLayers(this.layers, rootGroupStyle);

    const tileMap = new TileMap({
      name: this.source,
      // Tiled always reports width/height as 0 at the map level for an
      // infinite map (its extent is unbounded/streamed); omit both rather
      // than passing 0, which TileMap's constructor rejects.
      ...(this.infinite ? {} : { width: this.width, height: this.height }),
      tileWidth: this.tileWidth,
      tileHeight: this.tileHeight,
      projection,
      tilesets: runtimeTilesets,
      layers: runtimeLayers,
      objectLayers: runtimeObjectLayers,
      imageLayers: runtimeImageLayers,
      class: this.class,
      backgroundColor: parseTiledColor(this.backgroundColor),
      renderOrder: this.renderOrder ?? 'right-down',
      properties: convertProperties(this.properties),
      documentOrder: order,
    });

    this._chunkSources = chunkSources;

    return tileMap;
  }

  /**
   * The {@link ChunkSource} built for the chunked tile layer with the given
   * Tiled layer `id`, as a side effect of the most recent {@link toTileMap}
   * call. Returns `undefined` if `toTileMap()` hasn't been called yet, if
   * `layerId` doesn't name a tile layer, or if that layer is finite
   * (`data`-based) rather than chunked (`infinite`-map `chunks`-based).
   *
   * Call {@link toTileMap} before calling this - it is what builds the
   * providers this method reads from.
   * @advanced
   */
  public getChunkSource(layerId: number): ChunkSource | undefined {
    return this._chunkSources.get(layerId);
  }

  /**
   * Loader eviction hook. Does nothing: tileset textures are Loader-owned and
   * may be shared with other maps, and the parsed source is reclaimed with
   * this instance.
   */
  public destroy(): void {
    // Intentionally empty: all sub-resources (textures) are Loader-owned.
  }
}

/**
 * Index of the tileset owning `baseGid` (flip flags already masked off), or
 * `-1` when none covers it: the rightmost entry with `firstGid <= baseGid`,
 * relying on `tilesets` being sorted ascending.
 */
const findTilesetIndexForGid = (baseGid: number, tiledTilesets: readonly TiledTileset[]): number => {
  for (let t = tiledTilesets.length - 1; t >= 0; t--) {
    const candidate = tiledTilesets[t];

    if (candidate && baseGid >= candidate.firstGid) {
      return t;
    }
  }

  return -1;
};

const HEXAGONAL_ROTATION_FLAGS = TILED_FLIPPED_DIAGONALLY_FLAG | TILED_ROTATED_HEXAGONAL_120_FLAG;

const findHexagonalRotation = (gids: readonly number[] | undefined): number | undefined =>
  gids?.find(gid => ((gid >>> 0) & HEXAGONAL_ROTATION_FLAGS) !== 0);

/**
 * On a hexagonal map the diagonal flag means a 60 degree turn and a fourth
 * flag a 120 degree one. Tiles turn only in quarter steps at runtime, so such
 * a tile would draw at the wrong angle; the map is rejected instead, before
 * any chunk streams in.
 */
const rejectHexagonalRotations = (layers: readonly TiledLayer[], source: string): void => {
  walkLayers(layers, 'layers', (layer, layerPath) => {
    let rotated: number | undefined;

    if (layer instanceof TiledTileLayer) {
      rotated = findHexagonalRotation(layer.data);

      for (const chunk of layer.chunks ?? []) {
        rotated ??= findHexagonalRotation(chunk.data);
      }
    } else if (layer instanceof TiledObjectLayer) {
      rotated = findHexagonalRotation(layer.objects.flatMap(object => (object.gid === undefined ? [] : [object.gid])));
    }

    if (rotated !== undefined) {
      throw new TiledFormatError(
        source,
        layerPath,
        `tile gid ${maskTiledGid(rotated)} is rotated by 60 or 120 degrees, which hexagonal maps do not support at runtime; flip it instead`,
      );
    }
  });
};

/**
 * Resolve a raw (flag-bearing) Tiled GID to a runtime {@link ResolvedTile}, or
 * `null` for an empty cell or a GID no tileset covers.
 */
const resolveGid = (
  rawGid: number,
  tiledTilesets: readonly TiledTileset[],
  indexToRuntime: ReadonlyArray<TileSet | null>,
): ResolvedTile | null => {
  if (rawGid === 0) {
    return null;
  }

  const baseGid = maskTiledGid(rawGid);
  const transform: TileTransform = {
    flipX: ((rawGid >>> 0) & TILED_FLIPPED_HORIZONTALLY_FLAG) !== 0,
    flipY: ((rawGid >>> 0) & TILED_FLIPPED_VERTICALLY_FLAG) !== 0,
    diagonal: ((rawGid >>> 0) & TILED_FLIPPED_DIAGONALLY_FLAG) !== 0,
  };
  const tsIdx = findTilesetIndexForGid(baseGid, tiledTilesets);

  if (tsIdx === -1) {
    return null;
  }

  const owningTs = tiledTilesets[tsIdx];
  const runtimeTs = indexToRuntime[tsIdx];

  if (!owningTs || !runtimeTs) {
    return null;
  } // hole in the tilesets array

  return {
    tileset: runtimeTs,
    localTileId: baseGid - owningTs.firstGid,
    transform,
  };
};

/**
 * Fill a `TileLayer` from a flat GID array decoded from a Tiled tile layer.
 *
 * @param width The source Tiled layer's width in tiles - `toTileMap()` always
 *              constructs `layer` as bounded with this same width, but that
 *              fact isn't visible to the type checker from `layer` alone
 *              (runtime `TileLayer.width` is `number | undefined` since it
 *              also supports unbounded layers), so the caller's already-known
 *              Tiled-source width is threaded through explicitly instead.
 */
const populateTileLayer = (
  layer: TileLayer,
  gids: readonly number[],
  tiledTilesets: readonly TiledTileset[],
  indexToRuntime: ReadonlyArray<TileSet | null>,
  width: number,
): void => {
  for (let i = 0; i < gids.length; i++) {
    const gid = gids[i];

    if (gid === undefined) {
      continue;
    }

    const tile = resolveGid(gid, tiledTilesets, indexToRuntime);

    if (!tile) {
      continue;
    }

    layer.setTileAt(i % width, Math.floor(i / width), tile);
  }
};

/**
 * Build a {@link ChunkSource} that lazily re-slices a chunked
 * {@link TiledTileLayer}'s fixed-size on-disk chunks into `runtimeLayer`'s
 * own chunk grid. Indexes `layer.chunks` once by on-disk coordinate;
 * `getChunk` composes each request from the on-disk chunks it overlaps.
 *
 * @throws {TiledFormatError} if the layer's on-disk chunks don't all share
 *         the same width/height (Tiled always emits a uniform size in
 *         practice; this is a defensive guard against malformed input).
 * @throws {TiledFormatError} if an on-disk chunk's `x`/`y` isn't aligned to
 *         the on-disk chunk grid (Tiled always emits aligned chunks; a
 *         misaligned chunk would otherwise silently corrupt the re-sliced
 *         tile indices instead of failing loudly).
 */
const buildTiledChunkSource = (
  layer: TiledTileLayer,
  runtimeLayer: TileLayer,
  tiledTilesets: readonly TiledTileset[],
  indexToRuntime: ReadonlyArray<TileSet | null>,
  source: string,
): ChunkSource => {
  const index = new Map<string, TiledChunkData>();
  let onDiskWidth = 0;
  let onDiskHeight = 0;

  for (const chunk of layer.chunks ?? []) {
    if (onDiskWidth === 0) {
      onDiskWidth = chunk.width;
      onDiskHeight = chunk.height;
    } else if (chunk.width !== onDiskWidth || chunk.height !== onDiskHeight) {
      throw new TiledFormatError(
        source,
        `layers/${layer.name}/chunks`,
        `non-uniform infinite-map chunk size is not supported (expected ${onDiskWidth}x${onDiskHeight}, got ${chunk.width}x${chunk.height})`,
      );
    }

    if (chunk.x % onDiskWidth !== 0 || chunk.y % onDiskHeight !== 0) {
      throw new TiledFormatError(
        source,
        `layers/${layer.name}/chunks`,
        `misaligned infinite-map chunk in layer ${layer.id} at (${chunk.x}, ${chunk.y}) is not a multiple of the on-disk chunk size (${onDiskWidth}x${onDiskHeight})`,
      );
    }

    index.set(`${chunk.x},${chunk.y}`, chunk);
  }

  return {
    getChunk(cx: number, cy: number): ChunkPayload | null {
      if (onDiskWidth === 0) {
        return null;
      } // layer had no chunks at all

      const chunkWidth = runtimeLayer.chunkWidth;
      const chunkHeight = runtimeLayer.chunkHeight;
      const qx0 = cx * chunkWidth;
      const qy0 = cy * chunkHeight;
      const qx1 = qx0 + chunkWidth - 1;
      const qy1 = qy0 + chunkHeight - 1;

      // Tiled always aligns chunk coordinates to the on-disk chunk size, so
      // floor-dividing the query rect's corners by that size and stepping by
      // it visits exactly the on-disk grid cells the query can overlap.
      const gx0 = Math.floor(qx0 / onDiskWidth) * onDiskWidth;
      const gx1 = Math.floor(qx1 / onDiskWidth) * onDiskWidth;
      const gy0 = Math.floor(qy0 / onDiskHeight) * onDiskHeight;
      const gy1 = Math.floor(qy1 / onDiskHeight) * onDiskHeight;

      let out: Uint32Array | null = null;

      for (let gy = gy0; gy <= gy1; gy += onDiskHeight) {
        for (let gx = gx0; gx <= gx1; gx += onDiskWidth) {
          const chunk = index.get(`${gx},${gy}`);

          if (!chunk) {
            continue;
          }

          const ix0 = Math.max(qx0, gx);
          const ix1 = Math.min(qx1, gx + onDiskWidth - 1);
          const iy0 = Math.max(qy0, gy);
          const iy1 = Math.min(qy1, gy + onDiskHeight - 1);

          for (let ty = iy0; ty <= iy1; ty++) {
            for (let tx = ix0; tx <= ix1; tx++) {
              const rawGid = chunk.data[(ty - gy) * onDiskWidth + (tx - gx)];

              if (rawGid === undefined || rawGid === 0) {
                continue;
              } // sparse hole, or empty cell

              const resolved = resolveGid(rawGid, tiledTilesets, indexToRuntime);

              if (!resolved) {
                continue;
              } // empty cell, or a GID no tileset covers

              out ??= new Uint32Array(chunkWidth * chunkHeight);
              const tilesetIndex = runtimeLayer.tilesets.indexOf(resolved.tileset);
              out[(ty - qy0) * chunkWidth + (tx - qx0)] = packTile(tilesetIndex, resolved.localTileId, resolved.transform);
            }
          }
        }
      }

      return out === null ? null : { width: chunkWidth, height: chunkHeight, tiles: out };
    },
  };
};

/** Convert a parsed `TiledObjectLayer` into a runtime data-only `ObjectLayer`. */
const convertObjectLayer = (
  layer: TiledObjectLayer,
  tiledTilesets: readonly TiledTileset[],
  indexToRuntime: ReadonlyArray<TileSet | null>,
  orientation: TiledOrientation,
  group: TiledGroupStyle,
  projection: TileProjection,
): ObjectLayer => {
  const objects: TileMapObject[] = [];

  for (const object of layer.objects) {
    const converted = convertObject(object, tiledTilesets, indexToRuntime, orientation, projection);

    if (converted) {
      objects.push(normalizeIsometricRotation(converted, projection));
    }
  }

  return new ObjectLayer({
    projection,
    id: layer.id,
    name: layer.name,
    class: layer.class,
    visible: group.visible && layer.visible,
    opacity: group.opacity * layer.opacity,
    offsetX: group.offsetX + layer.offsetX,
    offsetY: group.offsetY + layer.offsetY,
    parallaxX: group.parallaxX * layer.parallaxX,
    parallaxY: group.parallaxY * layer.parallaxY,
    tintColor: multiplyTiledTint(group.tintColor, parseTiledColor(layer.tintColor)),
    drawOrder: layer.drawOrder,
    objects,
    properties: convertProperties(layer.properties),
  });
};

/** Tiled rotates authored geometry in display space, after projecting its axes. */
const normalizeIsometricRotation = (object: TileMapObject, projection: TileProjection): TileMapObject => {
  if (
    projection.orientation !== 'isometric' ||
    object.rotation === 0 ||
    object.kind === 'tile' ||
    object.kind === 'text' ||
    object.kind === 'point'
  ) {
    return object;
  }

  const display = projection.projectObject({ ...object, rotation: 0 });
  const pivot = projection.logicalToPixel(object.x, object.y);
  const angle = (object.rotation * Math.PI) / 180;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const dx = display.x - pivot.x;
  const dy = display.y - pivot.y;

  return projection.unprojectObject({
    ...display,
    x: pivot.x + cos * dx - sin * dy,
    y: pivot.y + sin * dx + cos * dy,
    rotation: display.rotation + object.rotation,
  });
};

/**
 * Convert one `TiledObject` to a `TileMapObject`. A tile object whose GID
 * resolves to no tileset is dropped - returns `null`.
 *
 * Tiled stores a **tile object**'s `x`/`y` at the tileset's object-alignment
 * anchor (bottom-left by default in an orthogonal map, bottom-centre in an
 * isometric one), while every other object kind stores the top-left corner of
 * its bounding box. The anchor is converted to the corner here so that
 * `TileMapObject.x`/`y` means the same thing for every kind - see
 * {@link import('@codexo/exojs/tilemap').TileObject} for the resulting
 * convention.
 */
const convertObject = (
  object: TiledObject,
  tiledTilesets: readonly TiledTileset[],
  indexToRuntime: ReadonlyArray<TileSet | null>,
  orientation: TiledOrientation,
  projection: TileProjection,
): TileMapObject | null => {
  const base = {
    id: object.id,
    name: object.name,
    type: object.type,
    x: object.x,
    y: object.y,
    width: object.width,
    height: object.height,
    rotation: object.rotation,
    visible: object.visible,
    properties: convertProperties(object.properties),
    source: object,
  };

  if (object.text) {
    const t = object.text;
    const color = t.color !== undefined ? parseTiledColor(t.color) : undefined;
    const textStyle: TextStyle = {
      text: t.text,
      ...(color !== undefined && { color }),
      ...(t.fontfamily !== undefined && { fontFamily: t.fontfamily }),
      ...(t.pixelsize !== undefined && { pixelSize: t.pixelsize }),
      ...(t.bold !== undefined && { bold: t.bold }),
      ...(t.italic !== undefined && { italic: t.italic }),
      ...(t.underline !== undefined && { underline: t.underline }),
      ...(t.strikeout !== undefined && { strikeout: t.strikeout }),
      ...(t.wrap !== undefined && { wrap: t.wrap }),
      ...(t.halign !== undefined && { halign: t.halign }),
      ...(t.valign !== undefined && { valign: t.valign }),
    };

    return { ...base, kind: 'text', text: textStyle };
  }

  if (object.gid !== undefined) {
    const tile = resolveGid(object.gid, tiledTilesets, indexToRuntime);

    if (!tile) {
      return null;
    }

    const anchor = tileObjectAnchorOffset(object.gid, object.width, object.height, tiledTilesets, orientation);
    const position = projection.logicalToPixel(base.x, base.y);
    const corner = projection.pixelToLogical(position.x - anchor.x, position.y - anchor.y);

    return {
      ...base,
      x: corner.x,
      y: corner.y,
      kind: 'tile',
      tile,
      ...(orientation === 'isometric' ? { rotationOrigin: { x: base.x, y: base.y } } : {}),
    };
  }

  if (object.point) {
    return { ...base, kind: 'point' };
  }

  if (object.ellipse) {
    return { ...base, kind: 'ellipse' };
  }

  if (object.polygon) {
    return { ...base, kind: 'polygon', points: toPoints(object.polygon) };
  }

  if (object.polyline) {
    return { ...base, kind: 'polyline', points: toPoints(object.polyline) };
  }

  return { ...base, kind: 'rectangle' };
};

const toPoints = (points: ReadonlyArray<{ x: number; y: number }>): ObjectPoint[] => points.map(p => ({ x: p.x, y: p.y }));

/** Shared zero offset for a tile object whose GID belongs to no tileset. */
const ORIGIN_OFFSET = { x: 0, y: 0 } as const;

/**
 * Offset from a tile object's stored anchor to the top-left corner of its
 * bounding box, using the owning tileset's `objectalignment` (or Tiled's
 * orientation-dependent default). Falls back to no offset when `gid` belongs
 * to no tileset - such an object is dropped by the caller anyway.
 */
const tileObjectAnchorOffset = (
  gid: number,
  width: number,
  height: number,
  tiledTilesets: readonly TiledTileset[],
  orientation: TiledOrientation,
): { readonly x: number; readonly y: number } => {
  const owningTs = tiledTilesets[findTilesetIndexForGid(maskTiledGid(gid), tiledTilesets)];

  if (!owningTs) {
    return ORIGIN_OFFSET;
  }

  const alignment = resolveTiledObjectAlignment(owningTs.objectAlignment, orientation);

  return getTiledObjectAnchorOffset(alignment, width, height);
};

/**
 * The accumulated style of the Tiled group layers enclosing a layer. The runtime
 * map is flat, so this is what a group contributes to each of its descendants.
 */
interface TiledGroupStyle {
  readonly visible: boolean;
  readonly opacity: number;
  readonly offsetX: number;
  readonly offsetY: number;
  readonly parallaxX: number;
  readonly parallaxY: number;
  readonly tintColor: number | null;
}

/** The identity style: what a layer at the top level of the document inherits. */
const rootGroupStyle: TiledGroupStyle = {
  visible: true,
  opacity: 1,
  offsetX: 0,
  offsetY: 0,
  parallaxX: 1,
  parallaxY: 1,
  tintColor: null,
};

/**
 * Fold `group`'s own style into the style its children inherit, composing each
 * channel the way Tiled derives a nested layer's effective value: visibility
 * ANDs, opacity and parallax multiply, offsets add, and tints multiply per
 * colour channel.
 */
const composeGroupStyle = (parent: TiledGroupStyle, group: TiledGroupLayer): TiledGroupStyle => ({
  visible: parent.visible && group.visible,
  opacity: parent.opacity * group.opacity,
  offsetX: parent.offsetX + group.offsetX,
  offsetY: parent.offsetY + group.offsetY,
  parallaxX: parent.parallaxX * group.parallaxX,
  parallaxY: parent.parallaxY * group.parallaxY,
  tintColor: multiplyTiledTint(parent.tintColor, parseTiledColor(group.tintColor)),
});

/**
 * Multiply two `0xRRGGBB` tints channel-wise (Tiled's own composition rule).
 * `null` means "no tint" and acts as the identity, so an untinted group leaves
 * its children's tints untouched - and vice versa.
 */
const multiplyTiledTint = (a: number | null, b: number | null): number | null => {
  if (a === null) {
    return b;
  }

  if (b === null) {
    return a;
  }

  const red = Math.round((((a >> 16) & 0xff) * ((b >> 16) & 0xff)) / 255);
  const green = Math.round((((a >> 8) & 0xff) * ((b >> 8) & 0xff)) / 255);
  const blue = Math.round(((a & 0xff) * (b & 0xff)) / 255);

  return (red << 16) | (green << 8) | blue;
};

/**
 * Parse a Tiled colour string (`#RRGGBB` or `#AARRGGBB`) into a `0xRRGGBB`
 * integer, dropping any alpha. Returns `null` for an absent or malformed value.
 */
const parseTiledColor = (value: string | undefined): number | null => {
  if (value === undefined || value === '') {
    return null;
  }

  const hex = value.startsWith('#') ? value.slice(1) : value;
  let rrggbb: string;

  if (hex.length === 8) {
    rrggbb = hex.slice(2); // drop leading alpha
  } else if (hex.length === 6) {
    rrggbb = hex;
  } else {
    return null;
  }

  const parsed = Number.parseInt(rrggbb, 16);

  return Number.isNaN(parsed) ? null : parsed;
};

/**
 * Runtime tileset for a collection-of-images tileset: each tile samples its own
 * texture, cut to the tile's sub-rectangle when one is set (Tiled 1.9+). Ids
 * without a tile - removed in the editor - stay empty.
 */
const buildCollectionTileSet = (tiledTs: TiledTileset, source: string): TileSet => {
  const tileImages: Array<TextureRegion | null> = Array.from({ length: tiledTs.idCount }, () => null);
  let tileWidth = tiledTs.tileWidth;
  let tileHeight = tiledTs.tileHeight;

  for (const tile of tiledTs.tiles) {
    const texture = tiledTs.tileTextures.get(tile.id);

    if (texture === undefined) {
      continue;
    }

    const x = tile.x ?? 0;
    const y = tile.y ?? 0;
    const width = tile.width ?? tile.imagewidth ?? texture.width;
    const height = tile.height ?? tile.imageheight ?? texture.height;

    if (width <= 0 || height <= 0 || x + width > texture.width || y + height > texture.height) {
      throw new TiledFormatError(
        source,
        `tilesets/${tiledTs.name}/tiles/${tile.id}`,
        `tile ${tile.id} cuts ${width}x${height} at (${x}, ${y}) from an image measuring ${texture.width}x${texture.height}`,
      );
    }

    tileImages[tile.id] = new TextureRegion(texture, { x, y, width, height });
    tileWidth = Math.max(tileWidth, width);
    tileHeight = Math.max(tileHeight, height);
  }

  const rts = new TileSet({
    name: tiledTs.name,
    tileImages,
    tileWidth,
    tileHeight,
    class: tiledTs.class,
    offsetX: tiledTs.tileOffset.x,
    offsetY: tiledTs.tileOffset.y,
  });

  applyTileDefinitions(rts, tiledTs);

  return rts;
};

const applyTileDefinitions = (rts: TileSet, tiledTs: TiledTileset): void => {
  // Carry per-tile metadata (properties + animation frames) into the runtime
  // tileset. Without this, Tiled tile animations and per-tile properties are
  // lost at conversion. Out-of-range entries are skipped defensively.
  const defs = buildTileDefinitions(tiledTs.tiles, rts.tileCount);

  if (defs.length > 0) {
    rts.setDefinitions(defs);
  }
};

/**
 * Build runtime {@link TileDefinition}s from a Tiled tileset's per-tile data,
 * carrying over per-tile properties, animation frames, and collision shapes
 * (the tile's `objectgroup`). Tiles whose `id` is out of range, and animation
 * frames referencing out-of-range local ids, are skipped so the runtime tileset
 * never receives malformed definitions.
 */
const buildTileDefinitions = (tiles: readonly TiledTileData[], tileCount: number): TileDefinition[] => {
  const defs: TileDefinition[] = [];

  for (const tile of tiles) {
    if (tile.id < 0 || tile.id >= tileCount) {
      continue;
    }

    const properties = tile.properties ? convertProperties(tile.properties) : undefined;
    const hasProps = properties !== undefined && Object.keys(properties).length > 0;

    let animation: readonly TileAnimationFrame[] | undefined;

    if (tile.animation && tile.animation.length > 0) {
      const frames = tile.animation
        .filter(frame => frame.tileid >= 0 && frame.tileid < tileCount)
        .map(frame => ({ localTileId: frame.tileid, duration: frame.duration }));

      if (frames.length > 0) {
        animation = frames;
      }
    }

    let collision: readonly TileMapObject[] | undefined;

    if (tile.objectgroup && tile.objectgroup.objects.length > 0) {
      const shapes = tile.objectgroup.objects.map(obj => convertCollisionObject(obj)).filter((obj): obj is TileMapObject => obj !== null);

      if (shapes.length > 0) {
        collision = shapes;
      }
    }

    if (!hasProps && animation === undefined && collision === undefined) {
      continue;
    }

    defs.push({
      localTileId: tile.id,
      ...(hasProps && { properties }),
      ...(animation !== undefined && { animation }),
      ...(collision !== undefined && { collision }),
    });
  }

  return defs;
};

/**
 * Convert a raw `TiledObjectData` to a runtime `TileMapObject` for use as a
 * per-tile collision shape. Text objects and tile-object (gid) references are
 * dropped - returns `null`. Does not perform GID resolution; collision shapes
 * in tile objectgroups are almost exclusively plain geometry.
 */
const convertCollisionObject = (obj: TiledObjectData): TileMapObject | null => {
  if (obj.text) {
    return null;
  } // text not representable as a collision shape

  if (obj.gid !== undefined) {
    return null;
  } // tile objects require GID resolution not available here

  const base = {
    id: obj.id,
    name: obj.name,
    type: obj.type,
    x: obj.x,
    y: obj.y,
    width: obj.width,
    height: obj.height,
    rotation: obj.rotation,
    visible: obj.visible,
    properties: convertProperties(obj.properties ?? []),
  };

  if (obj.point === true) {
    return { ...base, kind: 'point' };
  }

  if (obj.ellipse === true) {
    return { ...base, kind: 'ellipse' };
  }

  if (obj.polygon) {
    return { ...base, kind: 'polygon', points: toPoints(obj.polygon) };
  }

  if (obj.polyline) {
    return { ...base, kind: 'polyline', points: toPoints(obj.polyline) };
  }

  return { ...base, kind: 'rectangle' };
};

/**
 * Project Tiled custom properties to the generic flat property bag.
 * `object`-typed properties become a {@link TilePropertyKind.ObjectRef}
 * (the wire value is already the referenced object's numeric id - Tiled has
 * no LDtk-style navigation fields, so those stay `undefined`). `class`-typed
 * properties recursively convert their nested member bag into a
 * {@link TileProperties}.
 */
const convertProperties = (properties: readonly TiledPropertyData[]): TileProperties => {
  if (properties.length === 0) {
    return Object.freeze({});
  }

  const out: Record<string, TilePropertyValue> = {};

  for (const property of properties) {
    const value = convertPropertyValue(property);

    if (value !== undefined) {
      out[property.name] = value;
    }
  }

  return Object.freeze(out);
};

/** Convert one {@link TiledPropertyData} to its canonical {@link TilePropertyValue}. */
const convertPropertyValue = (property: TiledPropertyData): TilePropertyValue | undefined => {
  switch (property.type) {
    case 'string':
    case 'int':
    case 'float':
    case 'bool':
    case 'color':
    case 'file':
      return property.value;

    case 'object':
      return { kind: TilePropertyKind.ObjectRef, id: property.value as number };

    case 'class':
      return convertClassPropertyValue(property.value as TiledClassPropertyValueData, property.propertytype);

    default: {
      // Exhaustiveness check: if a new TiledPropertyType is ever added,
      // `property.type` will fail to narrow to `never` here and tsc will error.
      property.type satisfies never;

      throw new Error(`convertProperties: unrecognised Tiled property type "${property.type as string}".`);
    }
  }
};

/**
 * Reserved key under which a `class`-typed property's Tiled custom-class name
 * ({@link TiledPropertyData.propertytype}, e.g. `"Stats"`) is stored inside the
 * converted nested {@link TileProperties} bag, mirroring the `ldtkUid`/
 * `ldtkWorldIid`-style reserved-metadata-key convention used by the LDtk
 * adapter (`src/importers/ldtk/ldtkToTileMap.ts`). Only set on the
 * top-level converted bag for a class-typed property that has a
 * `propertytype` - nested-class members carry no `propertytype` of their own
 * in Tiled's data model, so recursive calls never set it.
 */
const tiledClassNameProperty = 'tiledClassName';

/**
 * Recursively convert a `class`-typed property's nested member bag into a
 * {@link TileProperties}. Scalar members pass through; nested-class members
 * recurse (Tiled classes may nest arbitrarily deep). When `propertytype` is
 * given (the Tiled custom-class name), it is tagged onto the bag under the
 * reserved {@link tiledClassNameProperty} key, applied last so it can never
 * be clobbered by a same-named member.
 */
const convertClassPropertyValue = (value: TiledClassPropertyValueData, propertytype?: string): TileProperties => {
  const out: Record<string, TilePropertyValue> = {};

  for (const [name, member] of Object.entries(value)) {
    out[name] =
      typeof member === 'string' || typeof member === 'number' || typeof member === 'boolean' ? member : convertClassPropertyValue(member);
  }

  if (propertytype !== undefined) {
    out[tiledClassNameProperty] = propertytype;
  }

  return Object.freeze(out);
};

const sortAndValidateTilesetRanges = (tilesets: readonly TiledTileset[], source: string): readonly TiledTileset[] => {
  const sorted = [...tilesets].sort((a, b) => a.firstGid - b.firstGid);

  for (let i = 1; i < sorted.length; i++) {
    const previous = sorted[i - 1];
    const current = sorted[i];

    if (previous === undefined || current === undefined) {
      continue;
    }

    if (current.firstGid === previous.firstGid) {
      throw new TiledFormatError(
        source,
        'tilesets',
        `duplicate firstgid ${current.firstGid} (tilesets "${previous.name}" and "${current.name}")`,
      );
    }

    if (current.firstGid <= previous.lastGid) {
      throw new TiledFormatError(
        source,
        'tilesets',
        `tileset "${current.name}" (firstgid ${current.firstGid}) overlaps tileset "${previous.name}" (firstgid ${previous.firstGid}, last gid ${previous.lastGid})`,
      );
    }
  }

  return sorted;
};

const walkLayers = (layers: readonly TiledLayer[], path: string, visit: (layer: TiledLayer, layerPath: string) => void): void => {
  for (let i = 0; i < layers.length; i++) {
    const layer = layers[i];

    if (layer === undefined) {
      continue;
    }

    const layerPath = `${path}[${i}]`;

    visit(layer, layerPath);

    if (layer instanceof TiledGroupLayer) {
      walkLayers(layer.layers, `${layerPath}.layers`, visit);
    }
  }
};

const checkGidArray = (gids: readonly number[], map: TiledMap, source: string, path: string): void => {
  for (let i = 0; i < gids.length; i++) {
    const gid = gids[i];

    if (gid === undefined) {
      continue;
    }

    if (gid !== 0 && map.findTilesetForGid(gid) === undefined) {
      throw new TiledFormatError(source, `${path}[${i}]`, `gid ${gid} (masked: ${maskTiledGid(gid)}) is not covered by any tileset`);
    }
  }
};

const checkGidCoverage = (map: TiledMap, source: string): void => {
  walkLayers(map.layers, 'layers', (layer, layerPath) => {
    if (layer instanceof TiledTileLayer) {
      if (layer.data !== undefined) {
        checkGidArray(layer.data, map, source, `${layerPath}.data`);
      }

      if (layer.chunks !== undefined) {
        for (let c = 0; c < layer.chunks.length; c++) {
          const chunk = layer.chunks[c];

          if (chunk === undefined) {
            continue;
          }

          checkGidArray(chunk.data, map, source, `${layerPath}.chunks[${c}].data`);
        }
      }
    } else if (layer instanceof TiledObjectLayer) {
      for (let o = 0; o < layer.objects.length; o++) {
        const object = layer.objects[o];

        if (object === undefined) {
          continue;
        }

        const gid = object.gid;

        // gid 0 (after masking the flip bits) is the empty-cell sentinel, the
        // same as in tile-layer data - accept it as "no tile" instead of
        // rejecting it as uncovered.
        if (gid !== undefined && maskTiledGid(gid) !== 0 && map.findTilesetForGid(gid) === undefined) {
          throw new TiledFormatError(
            source,
            `${layerPath}.objects[${o}].gid`,
            `gid ${gid} (masked: ${maskTiledGid(gid)}) is not covered by any tileset`,
          );
        }
      }
    }
  });
};

export abstract class TiledSourceBase extends AssetType<TiledMapData, TiledMap, TiledLoadOptions, string> {
  protected readonly readXml?: XmlReader;
  public override readonly _token = TiledMap;
  // Stored as the text that arrived; decoding is where the compressed layer
  // payloads are expanded and the document is validated, so a cache hit is
  // re-read exactly like a fresh download.
  public override readonly codec: AssetSourceCodec<TiledMapData, string> = {
    fromResponse: (response, context) =>
      this.readXml && !isJsonMap(context.locator)
        ? acquireXmlText(binarySourceCodec.fromResponse(response, { ...context, maxBytes: XML_BYTES }), context.locator, 'map')
        : jsonStringCodec.fromResponse(response, context),
    fromBytes: async (bytes, context) =>
      this.readXml && !isJsonMap(context.locator) ? tiledUtf8(bytes, context.locator, 'map') : jsonStringCodec.fromBytes(bytes, context),
    decode: async (stored, context) => {
      context.signal?.throwIfAborted();
      const raw: unknown = this.readXml && !isJsonMap(context.locator) ? this.readXml(stored, context.locator, 'map') : JSON.parse(stored);

      // Expand any base64/gzip/zlib tile-layer payload before validation, so the
      // rest of the pipeline stays CSV-shaped and synchronous.
      await decodeTiledLayerData(raw, context.locator, this.readXml !== undefined, context.signal);
      context.signal?.throwIfAborted();

      const map = validateTiledMapData(raw, context.locator);

      if (this.readXml) {
        for (const ref of map.tilesets) {
          if (!('source' in ref)) {
            checkImageCollectionSize(ref, context.locator);
          }
        }
      }

      return map;
    },
  };

  public override resourceIdentity({ options }: AssetRequest<TiledLoadOptions>): string {
    return resolveTiledOptions(options).format;
  }

  public createFactory(): AssetFactory<TiledMapData, TiledMap, TiledLoadOptions> {
    return { create: (source, context) => loadTiledMap(source, context, this.readXml) };
  }
}

/** Loads the parsed Tiled JSON model for inspection. Bare `.tmj` paths belong to the runtime map. */
export class TiledSourceAssetType extends TiledSourceBase {
  public readonly id = tiledSourceFormat.id;
}

/** The Tiled source-model asset type, installed on first use through {@link TiledMap.assetType}. */
export const tiledSourceType = new TiledSourceAssetType();
