import { InlineWorker } from '@codexo/exojs';

import type { ChunkPayload, ChunkSource } from './ChunkSource';
import type { TileLayer } from './TileLayer';
import type { ResolvedTile } from './types';
import { packTile } from './types';

/**
 * Options for {@link createWorkerSampledChunkSource}.
 * @advanced
 */
export interface WorkerSampledChunkSourceOptions {
  /**
   * Complete worker script source as a single self-contained string, Blob-URL'd
   * into a real `Worker` at construction time - the same technique
   * {@link import('@codexo/exojs/audio').WorkletEffect} uses for AudioWorklet
   * processors. No separate worker asset is fetched and no bundler-specific
   * worker-import syntax is involved.
   *
   * Producing that string by hand-writing JavaScript into a template literal
   * works but gives up type checking, linting and shared code. Prefer a build
   * step that bundles a real module into a string: this repository's own
   * examples are authored as `*.worker.ts` and imported through a `?worker`
   * query, which is why they can `import` the sampling functions the main
   * thread uses instead of restating them.
   *
   * Must implement this request/response protocol:
   * - Request (received via `self.onmessage`):
   *   `{ requestId: number; cx: number; cy: number; chunkWidth: number; chunkHeight: number }`.
   * - Response, success (send via `self.postMessage`, transferring the
   *   buffer for a zero-copy handoff - `postMessage(response, [response.values.buffer])`):
   *   `{ requestId: number; values: Float64Array }`, `values.length ===
   *   chunkWidth * chunkHeight`, row-major (`localTy * chunkWidth + localTx`),
   *   one sampled value per tile in the requested chunk. Compute each tile's
   *   absolute coordinate as `cx * chunkWidth + localTx` /
   *   `cy * chunkHeight + localTy`.
   * - Response, error (one request failed without crashing the worker):
   *   `{ requestId: number; error: string }`.
   *
   * Your worker must reply to every request with exactly one success or
   * error message bearing the same `requestId`. A request left unanswered
   * leaves that chunk permanently unfetched - there is no timeout - since
   * `ChunkStreamer` tracks it as still in flight and never retries it.
   */
  workerSource: string;
  /**
   * Posted to the worker once, before any chunk request, when present.
   *
   * The transport for whatever the sampler needs to know that is not per-chunk
   * - a seed, a feature size, a cost knob. Without it those values would have
   * to be interpolated into {@link WorkerSampledChunkSourceOptions.workerSource}
   * as literals, which turns every parameter change into a source rebuild and a
   * new `Worker`.
   *
   * `postMessage` delivery is ordered, so the worker is guaranteed to see this
   * before the first request. Distinguish it from a chunk request by its own
   * shape; requests carry a `requestId`.
   */
  initMessage?: unknown;
  /**
   * Convert a sampled value (and its absolute tile coordinate) into a
   * resolved tile, or `null` for an empty cell. Always runs on the main
   * thread - a `ResolvedTile` references a `TileSet`/`Texture`, neither of
   * which can cross a `postMessage` boundary. Must be pure and
   * deterministic, same requirement as
   * {@link import('./SampledChunkSource').SampledChunkSourceOptions.mapValueToTile}.
   */
  mapValueToTile(value: number, tx: number, ty: number): ResolvedTile | null;
}

interface WorkerRequestMessage {
  readonly requestId: number;
  readonly cx: number;
  readonly cy: number;
  readonly chunkWidth: number;
  readonly chunkHeight: number;
}

interface WorkerSuccessMessage {
  readonly requestId: number;
  readonly values: Float64Array;
}

interface WorkerErrorMessage {
  readonly requestId: number;
  readonly error: string;
}

type WorkerResponseMessage = WorkerSuccessMessage | WorkerErrorMessage;

const isWorkerErrorMessage = (message: WorkerResponseMessage): message is WorkerErrorMessage => 'error' in message;

interface PendingRequest {
  readonly resolve: (payload: ChunkPayload | null) => void;
  readonly reject: (error: unknown) => void;
  readonly cx: number;
  readonly cy: number;
  readonly chunkWidth: number;
  readonly chunkHeight: number;
}

/**
 * Build a {@link import('./ChunkStreamer').ChunkStreamer}-ready
 * {@link ChunkSource} that samples off the main thread via a Web Worker -
 * the async counterpart to
 * {@link import('./SampledChunkSource').createSampledChunkSource}, for
 * sampling functions expensive enough to want off-thread execution.
 *
 * Unlike the synchronous provider, sampling logic cannot be passed as a
 * live function - functions cannot cross a `postMessage` boundary. Instead
 * {@link WorkerSampledChunkSourceOptions.workerSource} is a self-contained
 * worker script string; see its documentation for the protocol.
 *
 * The returned value's `destroy()` MUST be called when done with it - the
 * underlying `Worker` is a real resource that leaks otherwise.
 * {@link import('./ChunkStreamer').ChunkStreamer} does not own the source it
 * is given and never calls this for you: `ChunkSource` itself has no
 * lifecycle hook, so nothing ties the two together automatically. Call it
 * yourself alongside your own `ChunkStreamer.destroy()` call.
 *
 * `workerSource` runs through {@link import('@codexo/exojs').InlineWorker},
 * so it needs no bundler support of its own but does need a
 * Content-Security-Policy that permits `blob:` in `worker-src` if your
 * deployment sets one; the constructor names that cause when it is refused.
 * @advanced
 */
export const createWorkerSampledChunkSource = (
  layer: TileLayer,
  options: WorkerSampledChunkSourceOptions,
): ChunkSource & { destroy(): void } => {
  const mapValueToTile = options.mapValueToTile.bind(options);

  const inline = new InlineWorker(options.workerSource, { name: 'exojs-tilemap-chunk-sampler' });
  const worker = inline.worker;

  if (options.initMessage !== undefined) {
    inline.postMessage(options.initMessage);
  }

  let requestCounter = 0;
  const pending = new Map<number, PendingRequest>();

  const composePayload = (values: Float64Array, request: PendingRequest): ChunkPayload | null => {
    const { cx, cy, chunkWidth, chunkHeight } = request;
    const startTx = cx * chunkWidth;
    const startTy = cy * chunkHeight;

    let out: Uint32Array | null = null;

    for (let ty = startTy; ty < startTy + chunkHeight; ty++) {
      for (let tx = startTx; tx < startTx + chunkWidth; tx++) {
        // Bounded-layer edge chunks may be smaller than a full chunk - same
        // clamp createSampledChunkSource applies, computed here (not asked
        // of the worker) since only this side knows the layer's bounds.
        if (layer.width !== undefined && layer.height !== undefined && (tx >= layer.width || ty >= layer.height)) {
          continue;
        }

        const localIndex = (ty - startTy) * chunkWidth + (tx - startTx);
        const value = values[localIndex];

        if (value === undefined) {
          continue;
        } // defensive: malformed/short values array

        const resolved = mapValueToTile(value, tx, ty);

        if (!resolved) {
          continue;
        }

        const tilesetIndex = layer.tilesets.indexOf(resolved.tileset);

        if (tilesetIndex === -1) {
          throw new Error(
            `Sampled chunk (${tx}, ${ty}) resolved a tile from tileset "${resolved.tileset.name}", which is not part of this layer.`,
          );
        }

        if (resolved.localTileId < 0 || resolved.localTileId >= resolved.tileset.tileCount) {
          throw new Error(
            `Sampled chunk (${tx}, ${ty}) resolved local tile ${resolved.localTileId}, outside tileset "${resolved.tileset.name}" (${resolved.tileset.tileCount} tiles).`,
          );
        }

        out ??= new Uint32Array(chunkWidth * chunkHeight);
        out[localIndex] = packTile(tilesetIndex, resolved.localTileId, resolved.transform);
      }
    }

    return out === null ? null : { width: chunkWidth, height: chunkHeight, tiles: out };
  };

  worker.onmessage = (event: MessageEvent<WorkerResponseMessage>): void => {
    const message = event.data;
    const entry = pending.get(message.requestId);

    if (!entry) {
      return;
    } // stale/unknown requestId (e.g. arrived after destroy())

    pending.delete(message.requestId);

    if (isWorkerErrorMessage(message)) {
      entry.reject(new Error(message.error));

      return;
    }

    try {
      entry.resolve(composePayload(message.values, entry));
    } catch (error) {
      entry.reject(error);
    }
  };

  worker.onerror = (event: ErrorEvent): void => {
    const error = new Error(`WorkerSampledChunkSource worker error: ${event.message}`);

    for (const entry of pending.values()) {
      entry.reject(error);
    }

    pending.clear();
  };

  return {
    getChunk(cx: number, cy: number): Promise<ChunkPayload | null> {
      if (inline.destroyed) {
        return Promise.reject(new Error('WorkerSampledChunkSource: getChunk() called after destroy().'));
      }

      const chunkWidth = layer.chunkWidth;
      const chunkHeight = layer.chunkHeight;
      const requestId = ++requestCounter;

      return new Promise<ChunkPayload | null>((resolve, reject) => {
        pending.set(requestId, { resolve, reject, cx, cy, chunkWidth, chunkHeight });
        const request: WorkerRequestMessage = { requestId, cx, cy, chunkWidth, chunkHeight };
        inline.postMessage(request);
      });
    },

    destroy(): void {
      if (inline.destroyed) {
        return;
      }

      const error = new Error('WorkerSampledChunkSource destroyed.');

      for (const entry of pending.values()) {
        entry.reject(error);
      }

      pending.clear();
      inline.destroy();
    },
  };
};
