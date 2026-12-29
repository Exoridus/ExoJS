import { requireGltfValue } from '#gltf/gltfData';

import { MeshoptStream, unzig, yieldMeshopt } from './MeshoptStream';

const put = (output: DataView, offset: number, stride: number, index: number): void => {
  if (stride === 2) {
    output.setUint16(offset, index, true);
  } else {
    output.setUint32(offset, index, true);
  }
};

export const decodeIndices = async (source: Uint8Array, count: number, stride: number, signal?: AbortSignal): Promise<Uint8Array> => {
  if (source[0] !== 0xd1) {
    throw new Error('Expected meshopt index sequence v1.');
  }

  const stream = new MeshoptStream(source, source.length - 4, count);
  const bytes = new Uint8Array(count * stride);
  const target = new DataView(bytes.buffer);
  let even = 0;
  let odd = 0;

  for (let i = 0; i < count; ++i) {
    if (signal && i && (i & 0x3ffff) === 0) {
      await yieldMeshopt(signal);
    }

    const code = stream.varint();
    const delta = unzig(code >>> 1);

    if (code & 1) {
      odd = (odd + delta) >>> 0;
      put(target, i * stride, stride, odd);
    } else {
      even = (even + delta) >>> 0;
      put(target, i * stride, stride, even);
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

export const decodeTriangles = async (source: Uint8Array, count: number, stride: number, signal?: AbortSignal): Promise<Uint8Array> => {
  const stream = triangleStream(source, count);
  const codes = stream.take(count / 3);
  const tail = source.length - 16;
  const bytes = new Uint8Array(count * stride);
  const target = new DataView(bytes.buffer);
  // Monotonic insertion counts distinguish a valid zero from an unwritten FIFO slot.
  const vertices = new Uint32Array(16);
  const edges = new Uint32Array(32);
  let vertexCount = 0;
  let edgeCount = 0;
  let next = 0;
  let last = 0;

  const pushEdge = (a: number, b: number): void => {
    const slot = (edgeCount++ & 15) * 2;
    edges[slot] = a;
    edges[slot + 1] = b;
  };

  const vertex = (distance: number): number => {
    if (distance >= vertexCount) {
      throw new Error('Unwritten meshopt vertex.');
    }

    return requireGltfValue(vertices[(vertexCount - 1 - distance) & 15]);
  };

  const explicit = (): number => {
    last = (last + unzig(stream.varint())) >>> 0;

    return last;
  };

  const resolve = (code: number): number => {
    if (code === 0) {
      return next++;
    }

    return code === 15 ? explicit() : vertex(code - 1);
  };

  const adjacent = (low: number): number => {
    if (low === 13 || low === 14) {
      last = (last + (low === 13 ? -1 : 1)) >>> 0;

      return last;
    }

    return resolve(low);
  };

  for (let t = 0; t < count / 3; ++t) {
    if (signal && t > 0 && (t & 0xffff) === 0) {
      await yieldMeshopt(signal);
    }

    const code = stream.data.getUint8(codes + t);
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
      a = requireGltfValue(edges[slot]);
      b = requireGltfValue(edges[slot + 1]);

      if (low >= 1 && low <= 12) {
        c = vertex(low);
      } else {
        c = adjacent(low);
        vertices[vertexCount++ & 15] = c;
      }
    } else {
      const aux = low < 14 ? stream.data.getUint8(tail + low) : stream.byte();

      if (low >= 14 && aux === 0) {
        next = 0;
      }

      const z = aux >> 4;
      const w = aux & 15;
      a = low === 15 ? explicit() : next++;
      b = resolve(z);
      c = resolve(w);
      // Both references address the FIFO as it was before this triangle.
      vertices[vertexCount++ & 15] = a;

      if (z === 0 || z === 15) {
        vertices[vertexCount++ & 15] = b;
      }

      if (w === 0 || w === 15) {
        vertices[vertexCount++ & 15] = c;
      }

      pushEdge(b, a);
    }

    pushEdge(c, b);
    pushEdge(a, c);
    const offset = t * 3 * stride;
    put(target, offset, stride, a);
    put(target, offset + stride, stride, b);
    put(target, offset + 2 * stride, stride, c);
  }

  stream.finish();

  return bytes;
};
