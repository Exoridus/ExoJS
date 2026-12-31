import type { RenderBackend } from '#rendering/RenderBackend';
import { RenderBackendType } from '#rendering/RenderBackendType';
import type { Renderer } from '#rendering/Renderer';
import { WebGl2TileChunkRenderer } from '#tilemap/webgl2/WebGl2TileChunkRenderer';
import { WebGpuTileChunkRenderer } from '#tilemap/webgpu/WebGpuTileChunkRenderer';

import type { TileChunkNode } from './TileChunkNode';

/** Per-tile instance batch size for the WebGL2 tile chunk renderer. */
const tileRendererBatchSize = 4096;

/** The tile chunk renderer for `backend`, shared by every chunk that backend draws. @internal */
export const createTileChunkRenderer = (backend: RenderBackend): Renderer<RenderBackend, TileChunkNode> => {
  switch (backend.backendType) {
    case RenderBackendType.WebGl2:
      return new WebGl2TileChunkRenderer(tileRendererBatchSize);
    case RenderBackendType.WebGpu:
      return new WebGpuTileChunkRenderer();
    default:
      throw new Error(`Unsupported render backend: ${String(backend.backendType satisfies never)}`);
  }
};
