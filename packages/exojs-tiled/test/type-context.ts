import { readFileSync } from 'node:fs';
import { basename, join } from 'node:path';

import type { AssetFactoryContext } from '@codexo/exojs/assets';
import { Texture } from '@codexo/exojs/rendering';
import type { TileMap } from '@codexo/exojs/tilemap';
import { vi } from 'vitest';

import type { TiledMap } from '../src/TiledMap';
import { tiledSourceType } from '../src/tiledSourceType';
import { tileMapType } from '../src/tileMapType';

// Support both "pnpm test" (cwd=repo root) and "pnpm --filter ... test" (cwd=package).
const PKG_DIR = basename(process.cwd()) === 'exojs-tiled' ? process.cwd() : join(process.cwd(), 'packages', 'exojs-tiled');
const FIXTURES_DIR = join(PKG_DIR, 'test', 'fixtures');

export const readFixture = (name: string): string => readFileSync(join(FIXTURES_DIR, name), 'utf-8');
export const loadFixture = (name: string): unknown => JSON.parse(readFixture(name));

/**
 * Drives the two Tiled types against a set of in-memory fixtures.
 *
 * The dependency scope answers the requests a Tiled load makes: a `texture`
 * for every image, a `json` for every external `.tsj`, `binary` for XML-capable templates and TSX, `text` for a JSON-only
 * object template, and a `tiledSource` for the document the runtime map is
 * derived from. A string fixture is served as text as is.
 */
export const makeTiledContext = (fixtures: Record<string, unknown>, textureSizes: Record<string, { w: number; h: number }> = {}) => {
  const textureLoad = vi.fn((asset: unknown): Texture => {
    const { source } = asset as { source: string };
    const texture = new Texture();
    // A runtime TileSet validates its atlas dimensions, so a fixture that
    // declares a specific atlas needs a texture that matches it.
    const size = textureSizes[source] ?? { w: 32, h: 32 };

    texture.width = size.w;
    texture.height = size.h;

    return texture;
  });

  const load = vi.fn(async (asset: unknown): Promise<unknown> => {
    const { type: reference, source } = asset as { type: string | { id: string }; source: string };
    const type = typeof reference === 'string' ? reference : reference.id;

    if (type === 'texture') {
      return textureLoad(asset);
    }

    if (type === 'json' || type === 'text' || type === 'binary') {
      if (Object.hasOwn(fixtures, source)) {
        const fixture = fixtures[source];

        if (type === 'binary') {
          return fixture instanceof ArrayBuffer
            ? fixture
            : new TextEncoder().encode(typeof fixture === 'string' ? fixture : JSON.stringify(fixture)).buffer;
        }

        return type === 'text' && typeof fixture !== 'string' ? JSON.stringify(fixture) : fixture;
      }

      throw new Error(`makeTiledContext: no fixture registered for "${source}"`);
    }

    if (type === 'tiledSource') {
      return loadSource(source);
    }

    throw new Error(`makeTiledContext: unexpected dependency "${type}"`);
  });

  const contextFor = (source: string, options?: unknown): AssetFactoryContext =>
    ({
      source,
      resourceKey: `test|${source}`,
      sourceKey: `url:${source}`,
      locator: `url:${source}`,
      ...(options !== undefined && { options }),
      dependencies: { load } as unknown as AssetFactoryContext['dependencies'],
    }) as unknown as AssetFactoryContext;

  /** Runs a fixture through the source type's own codec and factory. */
  const loadSource = async (source: string, options?: unknown): Promise<TiledMap> => {
    if (!Object.hasOwn(fixtures, source)) {
      throw new Error(`makeTiledContext: no fixture registered for "${source}"`);
    }

    const data = await tiledSourceType.codec!.decode(JSON.stringify(fixtures[source]), { locator: `url:${source}` });

    return tiledSourceType.createFactory().create(data, contextFor(source, options) as never);
  };

  /** Runs the runtime type, which reaches its document through the dependency scope. */
  const loadRuntime = async (source: string, options?: unknown): Promise<TileMap> =>
    tileMapType.createFactory().create(undefined, contextFor(source, options) as never);

  return { load, textureLoad, contextFor, loadSource, loadRuntime };
};
