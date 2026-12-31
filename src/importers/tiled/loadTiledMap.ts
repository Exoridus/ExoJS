import type { AssetFactoryContext } from '#assets/AssetFactory';
import { binaryType } from '#assets/types/data';
import type { Texture } from '#rendering/texture/Texture';

import type { TiledLayerData, TiledMapData, TiledTilesetData, TiledTilesetRefData } from './data';
import { resolveTiledTemplates } from './templates';
import { isXmlTileset } from './tiledFormat';
import { TiledMap } from './TiledMap';
import type { TiledLoadOptions } from './tiledOptions';
import { TiledTileset, type TiledTilesetResources } from './TiledTileset';
import { acquireXmlText, XML_BYTES } from './tiledUtf8';
import type { XmlReader } from './tiledXml';
import { resolveTiledUrl } from './url';
import { checkImageCollectionSize, TiledFormatError, validateTiledTilesetFileData } from './validate';

/** What every step below needs from the load it belongs to. */
type TiledContext = AssetFactoryContext<TiledLoadOptions>;

/**
 * Resolves and loads the image(s) referenced by a tileset: the atlas
 * `image` (if present) and any collection-of-images per-tile `image`
 * entries, relative to `baseUrl` (the resolved location of the file the
 * tileset data came from - the `.tmj` for an embedded tileset, the `.tsj`
 * for an external one).
 *
 * Textures are claimed by this map's own dependency scope, which deduplicates
 * concurrent and repeated loads of the same normalized URL and releases them
 * with the map.
 */
const loadTiledTilesetResources = async (
  data: TiledTilesetData,
  baseUrl: string,
  context: TiledContext,
  source?: string,
): Promise<TiledTilesetResources> => {
  let imageUrl: string | undefined;
  let texturePending: Promise<Texture> | undefined;

  if (data.image !== undefined) {
    imageUrl = resolveTiledUrl(data.image, baseUrl);
    texturePending = Promise.resolve(context.dependencies.load({ type: 'texture', source: imageUrl }));
  }

  // Every image is requested before any is awaited, so a tileset of per-tile
  // images costs one round of latency rather than one per tile.
  const tileEntries: Array<[number, Promise<Texture>]> = [];

  for (const tile of data.tiles ?? []) {
    if (tile.image !== undefined) {
      tileEntries.push([
        tile.id,
        Promise.resolve(context.dependencies.load({ type: 'texture', source: resolveTiledUrl(tile.image, baseUrl) })),
      ]);
    }
  }

  const texture = await texturePending;
  const loaded = await Promise.all(tileEntries.map(async ([id, pending]) => [id, await pending] as const));
  const tileTextures = loaded.length > 0 ? new Map<number, Texture>(loaded) : undefined;

  return { source, imageUrl, texture, tileTextures };
};

/**
 * Resolves one `tilesets[]` entry to a {@link TiledTileset}:
 * fetches and validates the external tileset if `ref.source` is set, or uses
 * the embedded tileset data directly, then resolves and loads its image(s).
 */
const loadTiledTileset = async (
  ref: TiledTilesetRefData,
  mapSource: string,
  context: TiledContext,
  readXml?: XmlReader,
): Promise<TiledTileset> => {
  if ('source' in ref) {
    const url = resolveTiledUrl(ref.source, mapSource);
    const externalXml = isXmlTileset(url);

    if (externalXml && !readXml) {
      throw new TiledFormatError(mapSource, 'tilesets', `external tileset "${url}" is in Tiled's XML format; use TiledXmlTileMapAssetType`);
    }

    const raw =
      externalXml && readXml
        ? readXml(
            await acquireXmlText(context.dependencies.load({ type: binaryType, source: url, maxBytes: XML_BYTES }), url, 'tileset'),
            url,
            'tileset',
          )
        : await context.dependencies.load({ type: 'json', source: url });
    const data = validateTiledTilesetFileData(raw, url);

    if (readXml) {
      checkImageCollectionSize(data, url);
    }

    const resources = await loadTiledTilesetResources(data, url, context, url);

    return new TiledTileset(data, ref.firstgid, resources);
  }

  const resources = await loadTiledTilesetResources(ref, mapSource, context);

  return new TiledTileset(ref, ref.firstgid, resources);
};

/**
 * Recursively walks the layer tree and loads the image for every
 * `imagelayer` encountered. Returns a `Map` keyed by layer `id` so that
 * {@link TiledMap.toTileMap} can attach the pre-loaded {@link Texture} to each
 * runtime image layer without performing additional I/O.
 */
const loadImageLayerTextures = async (
  layers: readonly TiledLayerData[],
  mapSource: string,
  context: TiledContext,
): Promise<Map<number, Texture>> => {
  const pending: Array<Promise<Map<number, Texture>>> = [];

  for (const layer of layers) {
    if (layer.type === 'imagelayer' && layer.image) {
      const imageUrl = resolveTiledUrl(layer.image, mapSource);

      pending.push(
        Promise.resolve(context.dependencies.load({ type: 'texture', source: imageUrl })).then(texture => new Map([[layer.id, texture]])),
      );
    } else if (layer.type === 'group') {
      pending.push(loadImageLayerTextures(layer.layers, mapSource, context));
    }
  }

  const result = new Map<number, Texture>();

  for (const part of await Promise.all(pending)) {
    for (const [id, texture] of part) {
      result.set(id, texture);
    }
  }

  return result;
};

/**
 * Assembles a validated Tiled document into a {@link TiledMap}: merges every
 * object template in, resolves every tileset (external `.tsj` or embedded)
 * and its images, loads every image
 * layer's texture, and validates the GIDs against the assembled tilesets.
 * @internal
 */
export const loadTiledMap = async (authored: TiledMapData, context: TiledContext, readXml?: XmlReader): Promise<TiledMap> => {
  const source = context.source;
  const data = await resolveTiledTemplates(authored, source, context, readXml);
  const [tilesets, imageTextures] = await Promise.all([
    Promise.all(data.tilesets.map(ref => loadTiledTileset(ref, source, context, readXml))),
    loadImageLayerTextures(data.layers, source, context),
  ]);

  return new TiledMap(source, data, tilesets, imageTextures);
};
