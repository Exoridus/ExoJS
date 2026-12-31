import type { Extension } from '#core/extensions/Extension';

import { createTileChunkRenderer } from './createTileChunkRenderer';
import { TileChunkNode } from './TileChunkNode';
import { TileMapNode } from './TileMapNode';

/**
 * Tilemap extension descriptor.
 *
 * Not needed for ordinary use: tile chunks bring their WebGL2/WebGPU renderer
 * and {@link TileMapNode} brings its scene serializer, so an application
 * creates both on first use. Listing this descriptor creates the renderer
 * eagerly at construction and registers the serializer up front, which a
 * scene document needs when it is deserialized before any `TileMapNode`
 * has been serialized in that application.
 * @advanced
 */
export const tilemapExtension: Extension = Object.freeze({
  id: '@codexo/exojs/tilemap',
  renderers: [{ targets: [TileChunkNode], create: createTileChunkRenderer }],
  serializers: [TileMapNode.serializerBinding],
});
