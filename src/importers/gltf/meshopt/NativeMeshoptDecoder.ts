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
import { checkAbort } from '#importers/gltf/gltfChecks';

import { decodeAttributes, decodeAttributesSync, LANE_WORDS } from './meshoptAttributes';
import { type GltfMeshoptDecoder, validateMeshoptBuffer } from './meshoptCodec';
import { filterAttributes, filterAttributesSync } from './meshoptFilters';
import { decodeIndices, decodeIndicesSync, decodeTriangles, decodeTrianglesSync } from './meshoptIndices';

const endianProbe = new Uint16Array([1]);
const bigEndian = new Uint8Array(endianProbe.buffer, endianProbe.byteOffset, endianProbe.byteLength)[0] === 0;

// In-place conversion between native typed-array elements and little-endian glTF bytes works in both directions.
const convertByteOrder = (bytes: Uint8Array, width: number): Uint8Array => {
  if (bigEndian && width > 1) {
    const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

    if (width === 4) {
      for (let i = 0; i < bytes.length; i += 4) {
        data.setUint32(i, data.getUint32(i), true);
      }
    } else {
      for (let i = 0; i < bytes.length; i += 2) {
        data.setUint16(i, data.getUint16(i), true);
      }
    }
  }

  return bytes;
};

// Reconstruction writes native 32-bit words. Narrow filters need their components in row order
// before filtering, then only the component bytes need conversion on output.
const prepareAttributes = (bytes: Uint8Array, stride: number, filter: string): number => {
  if (filter === 'NONE' || filter === 'EXPONENTIAL') {
    return 4;
  }

  const width = stride / 4;

  if (bigEndian) {
    convertByteOrder(bytes, 4);
    convertByteOrder(bytes, width);
  }

  return width;
};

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
    return convertByteOrder(decodeTrianglesSync(source, count, stride), stride);
  }

  if (mode === 'INDICES') {
    return convertByteOrder(decodeIndicesSync(source, count, stride), stride);
  }

  const bytes = decodeAttributesSync(source, count, stride, lanes);
  const width = prepareAttributes(bytes, stride, filter);

  if (filter !== 'NONE') {
    filterAttributesSync(bytes, stride, filter);
  }

  return convertByteOrder(bytes, width);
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
      return convertByteOrder(await decodeTriangles(source, count, stride, signal), stride);
    }

    if (mode === 'INDICES') {
      return convertByteOrder(await decodeIndices(source, count, stride, signal), stride);
    }

    this._lanes ??= new Int32Array(LANE_WORDS);
    const bytes = await decodeAttributes(source, count, stride, this._lanes, signal);
    const width = prepareAttributes(bytes, stride, filter);

    if (filter !== 'NONE') {
      checkAbort(signal);
      await filterAttributes(bytes, stride, filter, signal);
    }

    return convertByteOrder(bytes, width);
  }
}
