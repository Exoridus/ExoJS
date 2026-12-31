import type { RenderBackend } from '@codexo/exojs/rendering/sdk';
import { RenderBackendType } from '@codexo/exojs/rendering';
import { describe, expect, it } from 'vitest';

import { TileChunkNode } from '../../../src/tilemap/TileChunkNode';
import { tilemapExtension } from '../../../src/tilemap/tilemapExtension';
import { TileMapNode } from '../../../src/tilemap/TileMapNode';
import { WebGl2TileChunkRenderer } from '../../../src/tilemap/webgl2/WebGl2TileChunkRenderer';
import { WebGpuTileChunkRenderer } from '../../../src/tilemap/webgpu/WebGpuTileChunkRenderer';

const fakeBackend = (backendType: RenderBackendType): RenderBackend => ({ backendType }) as unknown as RenderBackend;

describe('@codexo/exojs/tilemap root', () => {
  it('tilemapExtension has correct id', () => {
    expect(tilemapExtension.id).toBe('@codexo/exojs/tilemap');
  });

  it('tilemapExtension has no asset bindings (renderer-only extension)', () => {
    expect(tilemapExtension.assets).toBeUndefined();
  });

  it('tilemapExtension exposes exactly one tile chunk renderer binding', () => {
    expect(tilemapExtension.renderers).toBeDefined();
    expect(tilemapExtension.renderers).toHaveLength(1);
    expect(tilemapExtension.renderers![0].targets).toContain(TileChunkNode);
  });

  it('tilemapExtension has no dependencies', () => {
    expect(tilemapExtension.dependencies).toBeUndefined();
  });

  it('the renderer binding creates the matching backend-specific renderer', () => {
    const create = tilemapExtension.renderers![0]!.create;

    expect(create(fakeBackend(RenderBackendType.WebGl2))).toBeInstanceOf(WebGl2TileChunkRenderer);
    expect(create(fakeBackend(RenderBackendType.WebGpu))).toBeInstanceOf(WebGpuTileChunkRenderer);
  });

  it('the renderer binding throws for an unsupported backend type', () => {
    const create = tilemapExtension.renderers![0]!.create;

    expect(() => create(fakeBackend('unsupported' as unknown as RenderBackendType))).toThrow(/Unsupported render backend/);
  });
});

describe('class-carried tilemap capabilities', () => {
  it('TileChunkNode brings its renderer, so no extension is needed to draw a map', () => {
    const binding = TileChunkNode.rendererBinding;

    expect(Object.hasOwn(TileChunkNode, 'rendererBinding')).toBe(true);
    expect(binding.targets).toEqual([TileChunkNode]);
    expect(binding.create(fakeBackend(RenderBackendType.WebGl2))).toBeInstanceOf(WebGl2TileChunkRenderer);
    expect(binding.create(fakeBackend(RenderBackendType.WebGpu))).toBeInstanceOf(WebGpuTileChunkRenderer);
  });

  it('TileMapNode brings its serializer, and the extension registers that same binding', () => {
    expect(TileMapNode.serializerBinding.target).toBe(TileMapNode);
    expect(TileMapNode.serializerBinding.typeName).toBe('TileMapNode');
    expect(tilemapExtension.serializers).toEqual([TileMapNode.serializerBinding]);
  });
});
