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
import { checkAbort, GLTF_LIMITS, integer } from '#gltf/gltfData';
import { type GltfMeshoptDecoder, meshoptCodec } from '#gltf/gltfMeshopt';

import { decodeAttributes } from './meshoptAttributes';
import { filterAttributes } from './meshoptFilters';
import { decodeIndices, decodeTriangles } from './meshoptIndices';

/** Experimental, opt-in TypeScript decoder for glTF meshopt buffer views. No module startup or worker ownership. */
export class NativeMeshoptDecoder implements GltfMeshoptDecoder {
  public readonly supported = true;

  /** Borrow the compressed slice until settlement and return independently owned little-endian bytes. */
  public async decodeGltfBufferAsync(
    count: number,
    stride: number,
    source: Uint8Array,
    mode: string,
    filter = 'NONE',
    signal?: AbortSignal,
  ): Promise<Uint8Array> {
    checkAbort(signal);
    integer(stride, 'meshopt.byteStride', 1, 256);
    integer(count, 'meshopt.count', 1, Math.floor(GLTF_LIMITS.decodedBytes / stride));
    integer(source.byteLength, 'meshopt.byteLength', 1, GLTF_LIMITS.bufferBytes);
    // Standalone calls accept the union. GltfAssetType applies extension-specific restrictions first.
    meshoptCodec(mode, filter, stride, count, 'meshopt', true);

    if (mode === 'TRIANGLES') {
      return decodeTriangles(source, count, stride, signal);
    }

    if (mode === 'INDICES') {
      return decodeIndices(source, count, stride, signal);
    }

    const bytes = await decodeAttributes(source, count, stride, signal);

    if (filter !== 'NONE') {
      checkAbort(signal);
      await filterAttributes(bytes, stride, filter, signal);
    }

    return bytes;
  }
}
