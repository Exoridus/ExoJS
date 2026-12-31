import { View } from '@codexo/exojs/rendering';
import { type TiledMap } from '@codexo/exojs/tiled';
import {
  ChunkStreamer,
  createSampledChunkSource,
  createWorkerSampledChunkSource,
  TILE_TRANSFORM_IDENTITY,
  TileLayer,
  type TileSet,
} from '@codexo/exojs/tilemap';

// #region guide:create-terrain
export const createTerrain = (tileset: TileSet) => {
  // The tileset you built from your tilesheet (see the Tilesets guide).

  const FEATURE_SIZE = 28; // tiles per base-octave noise cell

  // Deterministic integer-lattice hash → [0, 1). Any change here changes every
  // world.
  const hash2D = (seed: number, x: number, y: number): number => {
    let h = (seed ^ Math.imul(x, 0x27d4eb2d) ^ Math.imul(y, 0x165667b1)) | 0;
    h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
    h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
    h ^= h >>> 16;

    return (h >>> 0) / 4294967296;
  };

  const valueNoise = (seed: number, x: number, y: number): number => {
    const x0 = Math.floor(x);
    const y0 = Math.floor(y);
    const fx = x - x0;
    const fy = y - y0;
    const sx = fx * fx * (3 - 2 * fx);
    const sy = fy * fy * (3 - 2 * fy);
    const n00 = hash2D(seed, x0, y0);
    const n10 = hash2D(seed, x0 + 1, y0);
    const n01 = hash2D(seed, x0, y0 + 1);
    const n11 = hash2D(seed, x0 + 1, y0 + 1);
    const nx0 = n00 + (n10 - n00) * sx;
    const nx1 = n01 + (n11 - n01) * sx;

    return nx0 + (nx1 - nx0) * sy;
  };

  // 4 octaves, persistence 0.5, lacunarity 2 → result in ~[0, 0.94).
  const fbm = (seed: number, x: number, y: number): number => {
    let value = 0;
    let amplitude = 0.5;
    let frequency = 1;

    for (let octave = 0; octave < 4; octave++) {
      value += amplitude * valueNoise(seed + octave, x * frequency, y * frequency);
      amplitude *= 0.5;
      frequency *= 2;
    }

    return value;
  };

  // Elevation bands → solid terrain-center tile ids in the tilesheet.
  const TILE_DEEP_WATER = 203;
  const TILE_WATER = 186;
  const TILE_SAND = 18;
  const TILE_GRASS = 23;
  const TILE_ROCK = 28;
  const TILE_SNOW = 86;

  const biomeTileId = (value: number): number => {
    if (value < 0.34) {
      return TILE_DEEP_WATER;
    }

    if (value < 0.42) {
      return TILE_WATER;
    }

    if (value < 0.5) {
      return TILE_SAND;
    }

    if (value < 0.68) {
      return TILE_GRASS;
    }

    if (value < 0.8) {
      return TILE_ROCK;
    }

    return TILE_SNOW;
  };

  const terrain = new TileLayer({ id: 1, name: 'terrain', tileWidth: 64, tileHeight: 64, tilesets: [tileset] });
  const view = new View(0, 0, 1280, 720);

  const seed = 1337;
  const source = createSampledChunkSource(terrain, {
    sample: (tx, ty) => fbm(seed, tx / FEATURE_SIZE, ty / FEATURE_SIZE),
    mapValueToTile: value => ({ tileset, localTileId: biomeTileId(value), transform: TILE_TRANSFORM_IDENTITY }),
  });

  const streamer = new ChunkStreamer(terrain, source, view);

  return streamer;
};
// #endregion guide:create-terrain

// #region guide:create-worker-source
export const createWorkerSource = (terrain: TileLayer, tileset: TileSet) => {
  // A complete worker script. It shares no scope with this module, so it must
  // carry its own copy of the sampling code. nothing outside this string exists
  // inside the worker.
  const workerSource = `
"use strict";

// Your sampler, transcribed to plain JS (kept byte-identical to the main-thread
// copy so both render the same world for the same seed).
function sample(tx, ty) {
    return (Math.sin(tx * 0.1) + Math.cos(ty * 0.1)) * 0.25 + 0.5;
}

self.onmessage = (event) => {
    const { requestId, cx, cy, chunkWidth, chunkHeight } = event.data;
    try {
        const values = new Float64Array(chunkWidth * chunkHeight);
        for (let localTy = 0; localTy < chunkHeight; localTy++) {
            for (let localTx = 0; localTx < chunkWidth; localTx++) {
                const tx = cx * chunkWidth + localTx;
                const ty = cy * chunkHeight + localTy;
                values[localTy * chunkWidth + localTx] = sample(tx, ty);
            }
        }
        // Reply once, transferring the buffer for a zero-copy handoff.
        self.postMessage({ requestId, values }, [values.buffer]);
    } catch (error) {
        // The error path must ALSO reply, with the same requestId.
        self.postMessage({ requestId, error: String(error) });
    }
};
`;

  // mapValueToTile always stays on the main thread. a ResolvedTile references a
  // TileSet/Texture, neither of which can cross a postMessage boundary.
  const source = createWorkerSampledChunkSource(terrain, {
    workerSource,
    mapValueToTile: value => ({ tileset, localTileId: value < 0.5 ? 186 : 23, transform: TILE_TRANSFORM_IDENTITY }),
  });

  // The returned source owns a real Worker. you MUST call destroy() when done
  // (e.g. alongside ChunkStreamer.destroy()). ChunkSource has no lifecycle hook,
  // so this is not automatic; the Worker leaks otherwise.
  source.destroy();

  return source;
};
// #endregion guide:create-worker-source

// #region guide:stream-map
export const streamMap = (tiled: TiledMap) => {
  // Build the runtime map. An infinite: true map's chunked layers become
  // unbounded TileLayers; this call is also what builds the chunk sources.
  const map = tiled.toTileMap();
  const terrain = map.getTileLayer('terrain');
  const view = new View(0, 0, 1280, 720);

  if (terrain) {
    // getChunkSource returns undefined for a finite (data-based) layer. only
    // chunked infinite-map layers get one. Call toTileMap() before this.
    const source = tiled.getChunkSource(terrain.id);

    if (source) {
      const streamer = new ChunkStreamer(terrain, source, view);
      streamer.update();
    }
  }
};
// #endregion guide:stream-map
