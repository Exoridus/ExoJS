import { requireGltfValue } from '../gltfChecks';
import { MeshoptStream, unzig, yieldMeshopt } from './MeshoptStream';

export const decodeIndices = async (source: Uint8Array, count: number, stride: number, signal?: AbortSignal): Promise<Uint8Array> => {
  if (source[0] !== 0xd1) {
    throw new Error('Expected meshopt index sequence v1.');
  }

  const stream = new MeshoptStream(source, source.length - 4, count);
  const bytes = new Uint8Array(count * stride);
  const target =
    stride === 2 ? new Uint16Array(bytes.buffer, bytes.byteOffset, count) : new Uint32Array(bytes.buffer, bytes.byteOffset, count);
  let even = 0;
  let odd = 0;

  const batch = 1 << 18;

  for (let start = 0; start < count; start += batch) {
    if (signal && start) {
      await yieldMeshopt(signal);
    }

    const end = Math.min(start + batch, count);

    for (let i = start; i < end; ++i) {
      const code = stream.varint();
      const delta = unzig(code >>> 1);

      if (code & 1) {
        odd = (odd + delta) | 0;
        target[i] = odd;
      } else {
        even = (even + delta) | 0;
        target[i] = even;
      }
    }
  }

  stream.finish();

  return bytes;
};

const triangleStream = (source: Uint8Array, count: number): MeshoptStream => {
  if (source[0] !== 0xe1) {
    throw new Error('Expected meshopt triangle stream v1.');
  }

  const tail = source.length - 16;
  const stream = new MeshoptStream(source, tail, count / 3);

  for (let i = 0; i < 16; ++i) {
    const entry = stream.data.getUint8(tail + i);

    if (entry >> 4 === 15 || (entry & 15) === 15 || (i >= 14 && entry !== 0)) {
      throw new Error('Invalid meshopt triangle table.');
    }
  }

  return stream;
};

// One allocation for all decoder state. V8 reloads the bounds of each typed array separately.
const FIFO = 32;
const COUNTERS = 48;

// Counts are monotonic so a reference to an unwritten slot cannot be mistaken for index zero.
const recall = (state: Int32Array, count: number, distance: number): number => {
  if (distance > count) {
    throw new Error('Unwritten meshopt vertex.');
  }

  return requireGltfValue(state[FIFO + ((count - distance) & 15)]);
};

const decodeFaces = (stream: MeshoptStream, target: DataView, stride: number, state: Int32Array, start: number, end: number): void => {
  const data = stream.data;
  const tail = data.byteLength - 16;
  let edgeCount = requireGltfValue(state[COUNTERS]);
  let vertexCount = requireGltfValue(state[COUNTERS + 1]);
  let next = requireGltfValue(state[COUNTERS + 2]);
  let last = requireGltfValue(state[COUNTERS + 3]);

  for (let t = start; t < end; ++t) {
    const code = data.getUint8(1 + t);
    const edge = code >> 4;
    const low = code & 15;
    let a: number;
    let b: number;
    let c: number;

    if (edge < 15) {
      if (edge >= edgeCount) {
        throw new Error('Unwritten meshopt edge.');
      }

      const slot = ((edgeCount - edge - 1) & 15) * 2;
      a = requireGltfValue(state[slot]);
      b = requireGltfValue(state[slot + 1]);

      if (low < 13) {
        // New and recalled vertices alternate unpredictably, so select without branching.
        // An existing edge implies at least one stored vertex.
        const fresh = (low - 1) >>> 31;
        c = (recall(state, vertexCount, low + 1 - fresh) & (fresh - 1)) | (next & -fresh);
        next += fresh;
        state[FIFO + (vertexCount & 15)] = c;
        vertexCount += fresh;
      } else {
        const step = low === 13 ? -1 : 1;
        last = (last + (low === 15 ? unzig(stream.varint()) : step)) | 0;
        c = last;
        state[FIFO + (vertexCount++ & 15)] = c;
      }
    } else {
      const aux = low < 14 ? data.getUint8(tail + low) : stream.byte();
      const z = aux >> 4;
      const w = aux & 15;

      if (low >= 14 && aux === 0) {
        next = 0;
      }

      // Explicit indices follow in vertex order. References address the FIFO as it was before this triangle.
      if (low === 15) {
        last = (last + unzig(stream.varint())) | 0;
        a = last;
      } else {
        a = next++;
      }

      if (z === 15) {
        last = (last + unzig(stream.varint())) | 0;
        b = last;
      } else {
        b = z === 0 ? next++ : recall(state, vertexCount, z);
      }

      if (w === 15) {
        last = (last + unzig(stream.varint())) | 0;
        c = last;
      } else {
        c = w === 0 ? next++ : recall(state, vertexCount, w);
      }

      state[FIFO + (vertexCount++ & 15)] = a;

      if (z === 0 || z === 15) {
        state[FIFO + (vertexCount++ & 15)] = b;
      }

      if (w === 0 || w === 15) {
        state[FIFO + (vertexCount++ & 15)] = c;
      }

      const slot = (edgeCount++ & 15) * 2;
      state[slot] = b;
      state[slot + 1] = a;
    }

    const first = (edgeCount++ & 15) * 2;
    const second = (edgeCount++ & 15) * 2;
    state[first] = c;
    state[first + 1] = b;
    state[second] = a;
    state[second + 1] = c;
    const offset = t * 3 * stride;

    if (stride === 2) {
      target.setUint16(offset, a, true);
      target.setUint16(offset + 2, b, true);
      target.setUint16(offset + 4, c, true);
    } else {
      target.setUint32(offset, a, true);
      target.setUint32(offset + 4, b, true);
      target.setUint32(offset + 8, c, true);
    }
  }

  state[COUNTERS] = edgeCount;
  state[COUNTERS + 1] = vertexCount;
  state[COUNTERS + 2] = next;
  state[COUNTERS + 3] = last;
};

export const decodeTriangles = async (source: Uint8Array, count: number, stride: number, signal?: AbortSignal): Promise<Uint8Array> => {
  const stream = triangleStream(source, count);
  const faces = count / 3;
  // Face codes follow the version byte. The cursor then consumes only auxiliary bytes.
  stream.take(faces);
  const bytes = new Uint8Array(count * stride);
  const target = new DataView(bytes.buffer);
  // Edge pairs, vertices, then the edge count, vertex count, next vertex and last explicit vertex.
  const state = new Int32Array(COUNTERS + 4);
  const batch = 1 << 16;

  for (let t = 0; t < faces; t += batch) {
    if (signal && t) {
      await yieldMeshopt(signal);
    }

    decodeFaces(stream, target, stride, state, t, Math.min(faces, t + batch));
  }

  stream.finish();

  return bytes;
};
