import type { Scene } from '@codexo/exojs';
import type { View } from '@codexo/exojs/rendering';
import { type ChunkSource, ChunkStreamer, type TileLayer } from '@codexo/exojs/tilemap';

// #region guide:chunk-streaming
const streamTerrain = (scene: Scene, layer: TileLayer, source: ChunkSource, camera: View): ChunkStreamer => {
  const streamer = new ChunkStreamer(layer, source, camera, {
    loadRadius: 2,
    unloadRadius: 3,
    maxChunkLoadsPerFrame: 8,
  });

  // The registry updates the streamer with the scene and destroys it on teardown.
  scene.systems.add(streamer);

  return streamer;
};
// #endregion guide:chunk-streaming

export { streamTerrain };
