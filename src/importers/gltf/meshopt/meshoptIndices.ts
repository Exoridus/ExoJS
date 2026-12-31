import { requireGltfValue } from '#importers/gltf/gltfChecks';

import { unzig, yieldMeshopt } from './MeshoptStream';

// One allocation for all decoder state. V8 reloads the bounds of each typed array separately.
const FIFO = 32;
const COUNTERS = 48;
const POS = COUNTERS + 4;

const decodeIndicesChunk16 = (
  source: Uint8Array,
  end: number,
  target: Uint16Array,
  state: Int32Array,
  start: number,
  stop: number,
): void => {
  let pos = requireGltfValue(state[0]);
  let even = requireGltfValue(state[1]);
  let odd = requireGltfValue(state[2]);

  for (let i = start; i < stop; ++i) {
    if (pos >= end) {
      throw new Error('Truncated meshopt payload.');
    }

    let code = requireGltfValue(source[pos++]);

    if (code >= 128) {
      code &= 127;
      let shift = 7;

      for (;;) {
        if (pos >= end) {
          throw new Error('Truncated meshopt payload.');
        }

        const b = requireGltfValue(source[pos++]);
        code |= (b & 127) << shift;

        if (b < 128) {
          break;
        }

        shift += 7;

        if (shift > 28) {
          throw new Error('Unterminated meshopt varint.');
        }
      }
    }

    const delta = unzig(code >>> 1);

    if (code & 1) {
      odd = (odd + delta) | 0;
      target[i] = odd;
    } else {
      even = (even + delta) | 0;
      target[i] = even;
    }
  }

  state[0] = pos;
  state[1] = even;
  state[2] = odd;
};

const decodeIndicesChunk32 = (
  source: Uint8Array,
  end: number,
  target: Uint32Array,
  state: Int32Array,
  start: number,
  stop: number,
): void => {
  let pos = requireGltfValue(state[0]);
  let even = requireGltfValue(state[1]);
  let odd = requireGltfValue(state[2]);

  for (let i = start; i < stop; ++i) {
    if (pos >= end) {
      throw new Error('Truncated meshopt payload.');
    }

    let code = requireGltfValue(source[pos++]);

    if (code >= 128) {
      code &= 127;
      let shift = 7;

      for (;;) {
        if (pos >= end) {
          throw new Error('Truncated meshopt payload.');
        }

        const b = requireGltfValue(source[pos++]);
        code |= (b & 127) << shift;

        if (b < 128) {
          break;
        }

        shift += 7;

        if (shift > 28) {
          throw new Error('Unterminated meshopt varint.');
        }
      }
    }

    const delta = unzig(code >>> 1);

    if (code & 1) {
      odd = (odd + delta) | 0;
      target[i] = odd;
    } else {
      even = (even + delta) | 0;
      target[i] = even;
    }
  }

  state[0] = pos;
  state[1] = even;
  state[2] = odd;
};

const indexHeader = (source: Uint8Array, count: number): number => {
  if (source[0] !== 0xd1) {
    throw new Error('Expected meshopt index sequence v1.');
  }

  const end = source.length - 4;

  if (end < 1 + count) {
    throw new Error('Truncated meshopt stream.');
  }

  return end;
};

export const decodeIndicesSync = (source: Uint8Array, count: number, stride: number): Uint8Array => {
  const end = indexHeader(source, count);
  const bytes = new Uint8Array(count * stride);
  const state = new Int32Array(3);
  state[0] = 1;

  if (stride === 2) {
    decodeIndicesChunk16(source, end, new Uint16Array(bytes.buffer, bytes.byteOffset, count), state, 0, count);
  } else {
    decodeIndicesChunk32(source, end, new Uint32Array(bytes.buffer, bytes.byteOffset, count), state, 0, count);
  }

  if (state[0] !== end) {
    throw new Error('Trailing meshopt payload.');
  }

  return bytes;
};

export const decodeIndices = async (source: Uint8Array, count: number, stride: number, signal?: AbortSignal): Promise<Uint8Array> => {
  if (!signal) {
    return decodeIndicesSync(source, count, stride);
  }

  const end = indexHeader(source, count);
  const bytes = new Uint8Array(count * stride);
  const state = new Int32Array(3);
  state[0] = 1;
  const batch = 1 << 18;

  if (stride === 2) {
    const target = new Uint16Array(bytes.buffer, bytes.byteOffset, count);

    for (let start = 0; start < count; start += batch) {
      if (start) {
        await yieldMeshopt(signal);
      }

      decodeIndicesChunk16(source, end, target, state, start, Math.min(start + batch, count));
    }
  } else {
    const target = new Uint32Array(bytes.buffer, bytes.byteOffset, count);

    for (let start = 0; start < count; start += batch) {
      if (start) {
        await yieldMeshopt(signal);
      }

      decodeIndicesChunk32(source, end, target, state, start, Math.min(start + batch, count));
    }
  }

  if (state[0] !== end) {
    throw new Error('Trailing meshopt payload.');
  }

  return bytes;
};

const validateTriangleStream = (source: Uint8Array, count: number): number => {
  if (source[0] !== 0xe1) {
    throw new Error('Expected meshopt triangle stream v1.');
  }

  const tail = source.length - 16;

  if (tail < 1 + count / 3) {
    throw new Error('Truncated meshopt stream.');
  }

  for (let i = 0; i < 16; ++i) {
    const entry = requireGltfValue(source[tail + i]);

    if (entry >> 4 === 15 || (entry & 15) === 15 || (i >= 14 && entry !== 0)) {
      throw new Error('Invalid meshopt triangle table.');
    }
  }

  return tail;
};

const readAuxByte = (source: Uint8Array, end: number, state: Int32Array): number => {
  const pos = requireGltfValue(state[POS]);

  if (pos >= end) {
    throw new Error('Truncated meshopt payload.');
  }

  state[POS] = pos + 1;

  return requireGltfValue(source[pos]);
};

const readAuxVarint = (source: Uint8Array, end: number, state: Int32Array): number => {
  const first = readAuxByte(source, end, state);

  if (first < 128) {
    return first;
  }

  let value = first & 127;

  for (let shift = 7; shift <= 28; shift += 7) {
    const byte = readAuxByte(source, end, state);
    value |= (byte & 127) << shift;

    if (byte < 128) {
      return value;
    }
  }

  throw new Error('Unterminated meshopt varint.');
};

// Counts are monotonic so a reference to an unwritten slot cannot be mistaken for index zero.
const recall = (state: Int32Array, count: number, distance: number): number => {
  if (distance > count) {
    throw new Error('Unwritten meshopt vertex.');
  }

  return requireGltfValue(state[FIFO + ((count - distance) & 15)]);
};

// Checked preamble runs at most ~15 faces per mesh until both edge and vertex FIFOs are populated.
const decodePreamble = (
  source: Uint8Array,
  end: number,
  target: Uint16Array | Uint32Array,
  state: Int32Array,
  start: number,
  stop: number,
): number => {
  let edgeCount = requireGltfValue(state[COUNTERS]);
  let vertexCount = requireGltfValue(state[COUNTERS + 1]);
  let next = requireGltfValue(state[COUNTERS + 2]);
  let last = requireGltfValue(state[COUNTERS + 3]);
  let out = start * 3;
  let t = start;

  for (; t < stop && (edgeCount < 15 || vertexCount < 14); ++t) {
    const code = requireGltfValue(source[1 + t]);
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
        const fresh = (low - 1) >>> 31;
        c = (recall(state, vertexCount, low + 1 - fresh) & (fresh - 1)) | (next & -fresh);
        next += fresh;
        state[FIFO + (vertexCount & 15)] = c;
        vertexCount += fresh;
      } else {
        last = (last + (low === 15 ? unzig(readAuxVarint(source, end, state)) : (low & 2) - 1)) | 0;
        c = last;
        state[FIFO + (vertexCount++ & 15)] = c;
      }
    } else {
      const aux = low < 14 ? requireGltfValue(source[end + low]) : readAuxByte(source, end, state);
      const z = aux >> 4;
      const w = aux & 15;

      if (low >= 14 && aux === 0) {
        next = 0;
      }

      a = low === 15 ? (last = (last + unzig(readAuxVarint(source, end, state))) | 0) : next++;

      if (z === 15) {
        last = (last + unzig(readAuxVarint(source, end, state))) | 0;
        b = last;
      } else {
        b = z === 0 ? next++ : recall(state, vertexCount, z);
      }

      if (w === 15) {
        last = (last + unzig(readAuxVarint(source, end, state))) | 0;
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
    target[out] = a;
    target[out + 1] = b;
    target[out + 2] = c;
    out += 3;
  }

  state[COUNTERS] = edgeCount;
  state[COUNTERS + 1] = vertexCount;
  state[COUNTERS + 2] = next;
  state[COUNTERS + 3] = last;

  return t;
};

// Monomorphic typed-array loops avoid polymorphic store dispatch in V8 TurboFan.
const decodeFaces16 = (source: Uint8Array, end: number, target: Uint16Array, state: Int32Array, start: number, stop: number): void => {
  const t0 =
    requireGltfValue(state[COUNTERS]) < 15 || requireGltfValue(state[COUNTERS + 1]) < 14
      ? decodePreamble(source, end, target, state, start, stop)
      : start;

  let edgeCount = requireGltfValue(state[COUNTERS]);
  let vertexCount = requireGltfValue(state[COUNTERS + 1]);
  let next = requireGltfValue(state[COUNTERS + 2]);
  let last = requireGltfValue(state[COUNTERS + 3]);
  let out = t0 * 3;

  for (let t = t0; t < stop; ++t) {
    const code = requireGltfValue(source[1 + t]);
    const edge = code >> 4;
    const low = code & 15;
    let a: number;
    let b: number;
    let c: number;

    if (edge < 15) {
      const slot = ((edgeCount - edge - 1) & 15) * 2;
      a = requireGltfValue(state[slot]);
      b = requireGltfValue(state[slot + 1]);

      if (low < 13) {
        const fresh = (low - 1) >>> 31;
        c = (requireGltfValue(state[FIFO + ((vertexCount - (low + 1 - fresh)) & 15)]) & (fresh - 1)) | (next & -fresh);
        next += fresh;
        state[FIFO + (vertexCount & 15)] = c;
        vertexCount += fresh;
      } else {
        last = (last + (low === 15 ? unzig(readAuxVarint(source, end, state)) : (low & 2) - 1)) | 0;
        c = last;
        state[FIFO + (vertexCount++ & 15)] = c;
      }
    } else {
      const aux = low < 14 ? requireGltfValue(source[end + low]) : readAuxByte(source, end, state);
      const z = aux >> 4;
      const w = aux & 15;

      if (low >= 14 && aux === 0) {
        next = 0;
      }

      a = low === 15 ? (last = (last + unzig(readAuxVarint(source, end, state))) | 0) : next++;

      if (z === 15) {
        last = (last + unzig(readAuxVarint(source, end, state))) | 0;
        b = last;
      } else {
        b = z === 0 ? next++ : requireGltfValue(state[FIFO + ((vertexCount - z) & 15)]);
      }

      if (w === 15) {
        last = (last + unzig(readAuxVarint(source, end, state))) | 0;
        c = last;
      } else {
        c = w === 0 ? next++ : requireGltfValue(state[FIFO + ((vertexCount - w) & 15)]);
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
    target[out] = a;
    target[out + 1] = b;
    target[out + 2] = c;
    out += 3;
  }

  state[COUNTERS] = edgeCount;
  state[COUNTERS + 1] = vertexCount;
  state[COUNTERS + 2] = next;
  state[COUNTERS + 3] = last;
};

const decodeFaces32 = (source: Uint8Array, end: number, target: Uint32Array, state: Int32Array, start: number, stop: number): void => {
  const t0 =
    requireGltfValue(state[COUNTERS]) < 15 || requireGltfValue(state[COUNTERS + 1]) < 14
      ? decodePreamble(source, end, target, state, start, stop)
      : start;

  let edgeCount = requireGltfValue(state[COUNTERS]);
  let vertexCount = requireGltfValue(state[COUNTERS + 1]);
  let next = requireGltfValue(state[COUNTERS + 2]);
  let last = requireGltfValue(state[COUNTERS + 3]);
  let out = t0 * 3;

  for (let t = t0; t < stop; ++t) {
    const code = requireGltfValue(source[1 + t]);
    const edge = code >> 4;
    const low = code & 15;
    let a: number;
    let b: number;
    let c: number;

    if (edge < 15) {
      const slot = ((edgeCount - edge - 1) & 15) * 2;
      a = requireGltfValue(state[slot]);
      b = requireGltfValue(state[slot + 1]);

      if (low < 13) {
        const fresh = (low - 1) >>> 31;
        c = (requireGltfValue(state[FIFO + ((vertexCount - (low + 1 - fresh)) & 15)]) & (fresh - 1)) | (next & -fresh);
        next += fresh;
        state[FIFO + (vertexCount & 15)] = c;
        vertexCount += fresh;
      } else {
        last = (last + (low === 15 ? unzig(readAuxVarint(source, end, state)) : (low & 2) - 1)) | 0;
        c = last;
        state[FIFO + (vertexCount++ & 15)] = c;
      }
    } else {
      const aux = low < 14 ? requireGltfValue(source[end + low]) : readAuxByte(source, end, state);
      const z = aux >> 4;
      const w = aux & 15;

      if (low >= 14 && aux === 0) {
        next = 0;
      }

      a = low === 15 ? (last = (last + unzig(readAuxVarint(source, end, state))) | 0) : next++;

      if (z === 15) {
        last = (last + unzig(readAuxVarint(source, end, state))) | 0;
        b = last;
      } else {
        b = z === 0 ? next++ : requireGltfValue(state[FIFO + ((vertexCount - z) & 15)]);
      }

      if (w === 15) {
        last = (last + unzig(readAuxVarint(source, end, state))) | 0;
        c = last;
      } else {
        c = w === 0 ? next++ : requireGltfValue(state[FIFO + ((vertexCount - w) & 15)]);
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
    target[out] = a;
    target[out + 1] = b;
    target[out + 2] = c;
    out += 3;
  }

  state[COUNTERS] = edgeCount;
  state[COUNTERS + 1] = vertexCount;
  state[COUNTERS + 2] = next;
  state[COUNTERS + 3] = last;
};

export const decodeTrianglesSync = (source: Uint8Array, count: number, stride: number): Uint8Array => {
  const end = validateTriangleStream(source, count);
  const faces = count / 3;
  const bytes = new Uint8Array(count * stride);
  const state = new Int32Array(COUNTERS + 5);
  state[POS] = 1 + faces;

  if (stride === 2) {
    decodeFaces16(source, end, new Uint16Array(bytes.buffer, bytes.byteOffset, count), state, 0, faces);
  } else {
    decodeFaces32(source, end, new Uint32Array(bytes.buffer, bytes.byteOffset, count), state, 0, faces);
  }

  if (state[POS] !== end) {
    throw new Error('Trailing meshopt payload.');
  }

  return bytes;
};

export const decodeTriangles = async (source: Uint8Array, count: number, stride: number, signal?: AbortSignal): Promise<Uint8Array> => {
  if (!signal) {
    return decodeTrianglesSync(source, count, stride);
  }

  const end = validateTriangleStream(source, count);
  const faces = count / 3;
  const bytes = new Uint8Array(count * stride);
  const state = new Int32Array(COUNTERS + 5);
  state[POS] = 1 + faces;
  const batch = 1 << 16;

  if (stride === 2) {
    const target = new Uint16Array(bytes.buffer, bytes.byteOffset, count);

    for (let t = 0; t < faces; t += batch) {
      if (t) {
        await yieldMeshopt(signal);
      }

      decodeFaces16(source, end, target, state, t, Math.min(faces, t + batch));
    }
  } else {
    const target = new Uint32Array(bytes.buffer, bytes.byteOffset, count);

    for (let t = 0; t < faces; t += batch) {
      if (t) {
        await yieldMeshopt(signal);
      }

      decodeFaces32(source, end, target, state, t, Math.min(faces, t + batch));
    }
  }

  if (state[POS] !== end) {
    throw new Error('Trailing meshopt payload.');
  }

  return bytes;
};
