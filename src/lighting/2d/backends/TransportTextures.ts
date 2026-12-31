import type { ReadonlyRectangle } from '#math/Rectangle';
import { DataTexture } from '#rendering/texture/DataTexture';
import { TextureFormat } from '#rendering/types';

import type { Light } from '#lighting/2d/lights/Light';
import { TransportGeometry, transportTableWidth } from './transportGeometry';

const create = (width: number, height: number): DataTexture<TextureFormat.Rgba32F> =>
  new DataTexture({ width: Math.max(1, width), height: Math.max(1, height), format: TextureFormat.Rgba32F });

/**
 * This frame's transport tables, on the GPU.
 *
 * Packed values are checked each frame, so in-place mutations and camera
 * changes need no caller-managed revision. Unchanged tables retain both their
 * CPU index and GPU contents. Changed records commit only their enclosing
 * texel rectangle; newly allocated textures are uploaded in full.
 *
 * A data texture's buffer is fixed at construction, so a table that outgrows
 * its texture gets a new one, doubling so that a scene settles after a few
 * frames rather than reallocating on every wall it adds. Identity therefore
 * changes on growth, and anything holding a binding to these must take them
 * from the accessors again after {@link build} rather than once.
 * @internal
 */
export class TransportTextures {
  private readonly _geometry = new TransportGeometry();
  private _segments = create(transportTableWidth, 1);
  private _emitters = create(transportTableWidth, 1);
  private _cells = create(1, 1);
  private _indices = create(transportTableWidth, 1);
  private _revision = 0;
  private _published = false;
  private _bytesCommitted = 0;
  private _tablesCommitted = 0;
  private readonly _words = new WeakMap<Float32Array, Uint32Array>();

  /**
   * Bytes marked dirty by the latest build, including new texture storage.
   * Several builds before a draw can coalesce in the backend's pending upload.
   */
  public get bytesCommitted(): number {
    return this._bytesCommitted;
  }

  /** Tables marked dirty by the latest build. */
  public get tablesCommitted(): number {
    return this._tablesCommitted;
  }

  /** Whether the latest build reconstructed the transport cell index. */
  public get indexRebuilt(): boolean {
    return this._geometry.indexRebuilt;
  }

  /** Occluder segments, `(ax, ay, bx, by)` per texel. */
  public get segments(): DataTexture<TextureFormat.Rgba32F> {
    return this._segments;
  }

  /** Emitters, three texels each. */
  public get emitters(): DataTexture<TextureFormat.Rgba32F> {
    return this._emitters;
  }

  /** Per grid cell, the start and count for each range, with a lone id stored directly. */
  public get cells(): DataTexture<TextureFormat.Rgba32F> {
    return this._cells;
  }

  /** The ids those ranges point into, in the red channel. */
  public get indices(): DataTexture<TextureFormat.Rgba32F> {
    return this._indices;
  }

  /** Bumped whenever a table was replaced, which is what a held binding watches. */
  public get revision(): number {
    return this._revision;
  }

  /** The grid the walk is told about: where it starts, how large a cell is, and how many there are. */
  public get grid(): {
    readonly originX: number;
    readonly originY: number;
    readonly cellSize: number;
    readonly width: number;
    readonly height: number;
  } {
    const built = this._geometry.tables;

    return { originX: built.originX, originY: built.originY, cellSize: built.cellSize, width: built.gridWidth, height: built.gridHeight };
  }

  /** Occluder segments and emitters written for this frame. */
  public get counts(): { readonly segments: number; readonly emitters: number } {
    const built = this._geometry.tables;

    return { segments: built.segmentCount, emitters: built.emitterCount };
  }

  /**
   * Rebuild the tables for this frame and upload them.
   *
   * Reports through {@link TransportCapacityError} where the scene holds more
   * geometry than the tables can address, rather than dropping any of it: a
   * dropped wall is light through a wall.
   */
  public build(segments: Float32Array, segmentCount: number, lights: readonly Light[], bounds: ReadonlyRectangle, cellSize: number): void {
    this._bytesCommitted = 0;
    this._tablesCommitted = 0;

    try {
      this._geometry.build(segments, segmentCount, lights, bounds, cellSize);
      this._publish();
      this._published = true;
    } catch (error) {
      // Geometry may already describe the new frame when texture allocation,
      // upload preparation or a backend's destroy listener fails. Retry all
      // tables even when the next frame has exactly the same packed inputs.
      this._published = false;

      throw error;
    }
  }

  public destroy(): void {
    for (const texture of [this._segments, this._emitters, this._cells, this._indices]) {
      texture.destroy();
    }
  }

  private _publish(): void {
    const built = this._geometry.tables;

    if (!this._published || this._geometry.segmentsChanged || this._segments.destroyed) {
      this._segments = this._fit(this._segments, transportTableWidth, built.segmentRows, built.segments);
    }

    if (!this._published || this._geometry.emittersChanged || this._emitters.destroyed) {
      this._emitters = this._fit(this._emitters, transportTableWidth, built.emitterRows, built.emitters);
    }

    // Exactly the grid, which is not a capacity: a cell of it must be at the
    // index the walk computes, so this one is replaced whenever it changes.
    if (!this._published || this._geometry.indexRebuilt || this._cells.destroyed || this._indices.destroyed) {
      this._cells = this._fit(this._cells, built.gridWidth, built.gridHeight, built.cells, true);
      this._indices = this._fit(this._indices, transportTableWidth, built.indexRows, built.indices);
    }
  }

  private _fit(
    texture: DataTexture<TextureFormat.Rgba32F>,
    width: number,
    rows: number,
    source: Float32Array,
    exact = false,
  ): DataTexture<TextureFormat.Rgba32F> {
    const height = Math.max(1, rows);
    const grown =
      texture.destroyed ||
      (exact ? texture.width !== width || texture.height !== height : texture.width !== width || texture.height < height);
    let held = texture;

    if (grown) {
      held = create(width, exact ? height : Math.max(height, texture.height * 2));

      try {
        texture.destroy();
      } catch (error) {
        // The replacement has not been published yet. Do not retain an
        // unreachable owner when a backend cannot retire its predecessor.
        held.destroy();

        throw error;
      }

      this._revision++;
    }

    if (grown || !this._published) {
      this._copy(source, held.buffer);
      held.commit();
      this._bytesCommitted += held.buffer.byteLength;
      this._tablesCommitted++;
    } else {
      const input = this._wordView(source);
      const output = this._wordView(held.buffer);
      const limit = Math.min(input.length, output.length);
      let first = 0;

      while (first < limit && input[first] === output[first]) {
        first++;
      }

      if (first === limit) {
        return held;
      }

      let last = limit - 1;

      while (last > first && input[last] === output[last]) {
        last--;
      }

      this._copy(source, held.buffer);

      const firstTexel = Math.floor(first / 4);
      const lastTexel = Math.floor(last / 4);
      const firstRow = Math.floor(firstTexel / width);
      const lastRow = Math.floor(lastTexel / width);
      const x = firstRow === lastRow ? firstTexel % width : 0;
      const dirtyWidth = firstRow === lastRow ? lastTexel - firstTexel + 1 : width;
      const dirtyHeight = lastRow - firstRow + 1;

      held.commitRect(x, firstRow, dirtyWidth, dirtyHeight);
      this._bytesCommitted += dirtyWidth * dirtyHeight * 16;
      this._tablesCommitted++;
    }

    return held;
  }

  private _copy(source: Float32Array, target: Float32Array): void {
    target.set(source.length <= target.length ? source : source.subarray(0, target.length));
  }

  /** Integer views compare exact float storage, including signed zero, without per-build view allocation. */
  private _wordView(buffer: Float32Array): Uint32Array {
    let words = this._words.get(buffer);

    if (words === undefined) {
      words = new Uint32Array(buffer.buffer, buffer.byteOffset, buffer.length);
      this._words.set(buffer, words);
    }

    return words;
  }
}
