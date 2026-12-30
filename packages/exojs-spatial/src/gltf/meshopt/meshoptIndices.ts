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

  const batch = 1 << 18;

  for (let start = 0; start < count; start += batch) {
    if (signal && start) {
      await yieldMeshopt(signal);
    }

    const end = Math.min(start + batch, count);

    for (let i = start; i < end; ++i) {
      const code = stream.varint();
      const index = ((code & 1 ? odd : even) + unzig(code >>> 1)) >>> 0;

      if (code & 1) {
        odd = index;
      } else {
        even = index;
      }

      put(target, i * stride, stride, index);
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

// Counts are monotonic so a reference to an unwritten slot cannot be mistaken for index zero.
class TriangleVertices {
  private readonly _fifo = new Uint32Array(16);
  private _count = 0;
  private _next = 0;
  private _last = 0;

  public constructor(private readonly _stream: MeshoptStream) {}

  public adjacent(low: number): number {
    if (low >= 1 && low <= 12) {
      return this._vertex(low);
    }

    let value: number;

    if (low === 0) {
      value = this._next++;
    } else if (low === 15) {
      value = this._explicit();
    } else {
      this._last = (this._last + (low === 13 ? -1 : 1)) >>> 0;
      value = this._last;
    }

    this._fifo[this._count++ & 15] = value;

    return value;
  }

  public start(low: number, aux: number): number {
    if (low >= 14 && aux === 0) {
      this._next = 0;
    }

    return low === 15 ? this._explicit() : this._next++;
  }

  public resolve(code: number): number {
    if (code === 0) {
      return this._next++;
    }

    return code === 15 ? this._explicit() : this._vertex(code - 1);
  }

  // Both references address the FIFO as it was before this triangle.
  public remember(aux: number, a: number, b: number, c: number): void {
    this._fifo[this._count++ & 15] = a;
    const z = aux >> 4;
    const w = aux & 15;

    if (z === 0 || z === 15) {
      this._fifo[this._count++ & 15] = b;
    }

    if (w === 0 || w === 15) {
      this._fifo[this._count++ & 15] = c;
    }
  }

  private _vertex(distance: number): number {
    if (distance >= this._count) {
      throw new Error('Unwritten meshopt vertex.');
    }

    return requireGltfValue(this._fifo[(this._count - 1 - distance) & 15]);
  }

  private _explicit(): number {
    this._last = (this._last + unzig(this._stream.varint())) >>> 0;

    return this._last;
  }
}

const decodeFaces = (
  stream: MeshoptStream,
  target: DataView,
  stride: number,
  vertices: TriangleVertices,
  edges: Uint32Array,
  edgeCount: number,
  start: number,
  end: number,
): number => {
  const tail = stream.data.byteLength - 16;

  for (let t = start; t < end; ++t) {
    const code = stream.data.getUint8(1 + t);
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

      c = vertices.adjacent(low);
    } else {
      const aux = low < 14 ? stream.data.getUint8(tail + low) : stream.byte();
      a = vertices.start(low, aux);
      b = vertices.resolve(aux >> 4);
      c = vertices.resolve(aux & 15);
      vertices.remember(aux, a, b, c);
      const slot = (edgeCount++ & 15) * 2;
      edges[slot] = b;
      edges[slot + 1] = a;
    }

    const first = (edgeCount++ & 15) * 2;
    const second = (edgeCount++ & 15) * 2;
    edges[first] = c;
    edges[first + 1] = b;
    edges[second] = a;
    edges[second + 1] = c;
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

  return edgeCount;
};

export const decodeTriangles = async (source: Uint8Array, count: number, stride: number, signal?: AbortSignal): Promise<Uint8Array> => {
  const stream = triangleStream(source, count);
  const faces = count / 3;
  // Face codes follow the version byte. The cursor then consumes only auxiliary bytes.
  stream.take(faces);
  const bytes = new Uint8Array(count * stride);
  const target = new DataView(bytes.buffer);
  const vertices = new TriangleVertices(stream);
  const edges = new Uint32Array(32);
  let edgeCount = 0;

  const batch = 1 << 16;

  for (let t = 0; t < faces; t += batch) {
    if (signal && t) {
      await yieldMeshopt(signal);
    }

    edgeCount = decodeFaces(stream, target, stride, vertices, edges, edgeCount, t, Math.min(faces, t + batch));
  }

  stream.finish();

  return bytes;
};
