/*!
 * Meshopt decoding follows the Khronos glTF bitstreams and meshoptimizer v1.1.1
 * (https://github.com/zeux/meshoptimizer/tree/b22872835dbabc56a6e4a366ea9917f62b7daf1a).
 * MIT License
 *
 * Copyright (c) 2016-2026 Arseny Kapoulkine
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */
import { checkAbort } from '../gltfChecks';
import { decodeAttributes, decodeAttributesSync, LANE_WORDS } from './meshoptAttributes';
import { type GltfMeshoptDecoder, validateMeshoptBuffer } from './meshoptCodec';
import { filterAttributes, filterAttributesSync } from './meshoptFilters';
import { decodeIndices, decodeIndicesSync, decodeTriangles, decodeTrianglesSync } from './meshoptIndices';

/** @internal Synchronous core path shared by the module worker and non-cancellable inline calls. */
export const decodeNativeMeshoptSync = (
  count: number,
  stride: number,
  source: Uint8Array,
  mode: string,
  filter: string,
  lanes: Int32Array,
): Uint8Array => {
  validateMeshoptBuffer(count, stride, source, mode, filter);

  if (mode === 'TRIANGLES') {
    return decodeTrianglesSync(source, count, stride);
  }

  if (mode === 'INDICES') {
    return decodeIndicesSync(source, count, stride);
  }

  const bytes = decodeAttributesSync(source, count, stride, lanes);

  if (filter !== 'NONE') {
    filterAttributesSync(bytes, stride, filter);
  }

  return bytes;
};

/** Inline TypeScript decoder for servers and loading screens. Use MeshoptWorkerPool for gameplay. */
export class NativeMeshoptDecoder implements GltfMeshoptDecoder {
  public readonly supported = true;
  // Scratch is written and consumed within a block. All yields are between blocks.
  private _lanes?: Int32Array;

  /** Borrow the compressed slice until settlement and return independently owned little-endian bytes. */
  public async decodeGltfBufferAsync(
    count: number,
    stride: number,
    source: Uint8Array,
    mode: string,
    filter = 'NONE',
    signal?: AbortSignal,
  ): Promise<Uint8Array> {
    if (!signal) {
      this._lanes ??= new Int32Array(LANE_WORDS);

      return decodeNativeMeshoptSync(count, stride, source, mode, filter, this._lanes);
    }

    checkAbort(signal);
    validateMeshoptBuffer(count, stride, source, mode, filter);

    if (mode === 'TRIANGLES') {
      return decodeTriangles(source, count, stride, signal);
    }

    if (mode === 'INDICES') {
      return decodeIndices(source, count, stride, signal);
    }

    this._lanes ??= new Int32Array(LANE_WORDS);
    const bytes = await decodeAttributes(source, count, stride, this._lanes, signal);

    if (filter !== 'NONE') {
      checkAbort(signal);
      await filterAttributes(bytes, stride, filter, signal);
    }

    return bytes;
  }
}
