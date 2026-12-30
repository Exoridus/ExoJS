import { MeshoptStream, yieldMeshopt } from './MeshoptStream';

/** Four byte lanes of 64 words cover the largest block. Each word packs the deltas of four rows. */
export const LANE_WORDS = 4 * 64;

// A block contains at most sixteen 2-bit selectors. Shifting by 32 would wrap back to zero.
const readSelectors = (stream: MeshoptStream, groups: number): number => {
  const size = (groups + 3) >> 2;
  const header = stream.take(size);
  const bytes = stream.bytes;
  let selectors = 0;

  for (let i = 0; i < size; ++i) {
    selectors |= (bytes[header + i] ?? 0) << (8 * i);
  }

  if (groups < 16 && selectors >>> (groups * 2) !== 0) {
    throw new Error('Invalid meshopt group padding.');
  }

  return selectors;
};

// Unpack 16 one-bit deltas (LSB first). All non-escaped rows are zero.
const unpack1 = (data: DataView, base: number, lanes: Int32Array, start: number): number => {
  const raw = data.getUint16(base, true);

  if (raw === 0) {
    lanes[start] = 0;
    lanes[start + 1] = 0;
    lanes[start + 2] = 0;
    lanes[start + 3] = 0;

    return base + 2;
  }

  let next = base + 2;

  for (let i = 0; i < 4; ++i) {
    const escapes = Math.imul((raw >> (4 * i)) & 15, 0x204081) & 0x01010101;
    const counts = Math.imul(escapes, 0x01010101);
    const extra = data.getInt32(next, true);
    const spread =
      (extra & 0xff) |
      ((extra << (8 - ((counts << 3) & 8))) & 0xff00) |
      ((extra << (16 - ((counts >>> 5) & 24))) & 0xff0000) |
      ((extra << (24 - ((counts >>> 13) & 24))) & 0xff000000);
    lanes[start + i] = spread & Math.imul(escapes, 0xff);
    next += counts >>> 24;
  }

  return next;
};

// Unpack 16 two-bit deltas (MSB first per byte) and scatter following escapes branchlessly.
const unpack2 = (data: DataView, base: number, lanes: Int32Array, start: number): number => {
  const raw = data.getUint32(base, true);
  let next = base + 4;

  for (let i = 0; i < 4; ++i) {
    const packed = (raw >>> (8 * i)) & 0xff;
    let word = (packed >> 6) | ((packed & 0x30) << 4) | ((packed & 0x0c) << 14) | ((packed & 0x03) << 24);
    const escapes = word & (word >>> 1) & 0x01010101;
    word ^= escapes * 3;
    const counts = Math.imul(escapes, 0x01010101);
    const extra = data.getInt32(next, true);
    const spread =
      (extra & 0xff) |
      ((extra << (8 - ((counts << 3) & 8))) & 0xff00) |
      ((extra << (16 - ((counts >>> 5) & 24))) & 0xff0000) |
      ((extra << (24 - ((counts >>> 13) & 24))) & 0xff000000);
    lanes[start + i] = word | (spread & Math.imul(escapes, 0xff));
    next += counts >>> 24;
  }

  return next;
};

// Unpack 16 four-bit deltas (high nibble first per byte) and scatter following escapes branchlessly.
const unpack4 = (data: DataView, base: number, lanes: Int32Array, start: number): number => {
  let next = base + 8;

  for (let i = 0; i < 4; ++i) {
    const packed = data.getUint16(base + 2 * i, true);
    let word = ((packed >> 4) & 0x0f) | ((packed & 0x0f) << 8) | ((packed & 0xf000) << 4) | ((packed & 0x0f00) << 16);
    const escapes = ((word + 0x01010101) >>> 4) & 0x01010101;
    word ^= escapes * 15;
    const counts = Math.imul(escapes, 0x01010101);
    const extra = data.getInt32(next, true);
    const spread =
      (extra & 0xff) |
      ((extra << (8 - ((counts << 3) & 8))) & 0xff00) |
      ((extra << (16 - ((counts >>> 5) & 24))) & 0xff0000) |
      ((extra << (24 - ((counts >>> 13) & 24))) & 0xff000000);
    lanes[start + i] = word | (spread & Math.imul(escapes, 0xff));
    next += counts >>> 24;
  }

  return next;
};

// Specialized v0 lane reader: selectors 0/1/2/3 map directly to 0/2/4/8 bits with no control table.
const readLaneV0 = (stream: MeshoptStream, lanes: Int32Array, start: number, size: number): boolean => {
  const groups = (size + 15) >> 4;
  let selectors = readSelectors(stream, groups);

  if (selectors === 0) {
    return false;
  }

  const data = stream.data;
  const end = stream.end;
  let pos = stream.offset;
  const limit = start + groups * 4;
  const allEight = groups === 16 ? -1 : (1 << (groups * 2)) - 1;

  if (selectors === allEight) {
    stream.seek(pos + groups * 16);

    for (let i = start; i < limit; i += 4) {
      lanes[i] = data.getInt32(pos, true);
      lanes[i + 1] = data.getInt32(pos + 4, true);
      lanes[i + 2] = data.getInt32(pos + 8, true);
      lanes[i + 3] = data.getInt32(pos + 12, true);
      pos += 16;
    }

    return true;
  }

  for (let i = start; i < limit; i += 4) {
    const sel = selectors & 3;

    if (sel === 3) {
      lanes[i] = data.getInt32(pos, true);
      lanes[i + 1] = data.getInt32(pos + 4, true);
      lanes[i + 2] = data.getInt32(pos + 8, true);
      lanes[i + 3] = data.getInt32(pos + 12, true);
      pos += 16;
    } else if (sel === 1) {
      pos = unpack2(data, pos, lanes, i);
    } else if (sel === 0) {
      lanes[i] = 0;
      lanes[i + 1] = 0;
      lanes[i + 2] = 0;
      lanes[i + 3] = 0;
    } else {
      pos = unpack4(data, pos, lanes, i);
    }

    if (pos > end) {
      throw new Error('Truncated meshopt payload.');
    }

    selectors >>>= 2;
  }

  stream.seek(pos);

  return true;
};

/** Return false without touching the lane when every delta is zero. */
const readLaneV1 = (stream: MeshoptStream, lanes: Int32Array, start: number, size: number, control: number): boolean => {
  if (control === 2) {
    return false;
  }

  const data = stream.data;

  if (control === 3) {
    const base = stream.take(size);

    // The last word can include tail bytes. They belong to rows that are never emitted.
    for (let i = 0; i < size; i += 4) {
      lanes[start + (i >> 2)] = data.getInt32(base + i, true);
    }

    return true;
  }

  const groups = (size + 15) >> 4;
  let selectors = readSelectors(stream, groups);

  // With control 1 even selector zero denotes a one-bit group.
  if (selectors === 0 && control === 0) {
    return false;
  }

  const table = control === 0 ? 0x4210 : 0x8421;
  const end = stream.end;
  let pos = stream.offset;
  const limit = start + groups * 4;

  for (let i = start; i < limit; i += 4) {
    const bits = (table >> ((selectors & 3) * 4)) & 15;

    if (bits === 4) {
      pos = unpack4(data, pos, lanes, i);
    } else if (bits === 2) {
      pos = unpack2(data, pos, lanes, i);
    } else if (bits === 1) {
      pos = unpack1(data, pos, lanes, i);
    } else if (bits === 0) {
      lanes[i] = 0;
      lanes[i + 1] = 0;
      lanes[i + 2] = 0;
      lanes[i + 3] = 0;
    } else {
      lanes[i] = data.getInt32(pos, true);
      lanes[i + 1] = data.getInt32(pos + 4, true);
      lanes[i + 2] = data.getInt32(pos + 8, true);
      lanes[i + 3] = data.getInt32(pos + 12, true);
      pos += 16;
    }

    if (pos > end) {
      throw new Error('Truncated meshopt payload.');
    }

    selectors >>>= 2;
  }

  stream.seek(pos);

  return true;
};

const unzigBytes = (word: number): number => ((word >>> 1) & 0x7f7f7f7f) ^ Math.imul(word & 0x01010101, 0xff);
const unzigHalves = (word: number): number => ((word >>> 1) & 0x7fff7fff) ^ Math.imul(word & 0x00010001, 0xffff);

// Sum bytes 0/2 and 1/3 of each row separately. The gaps absorb carries between components.
const restoreBytes = (target: Int32Array, offset: number, stride: number, size: number, lanes: Int32Array, seed: number): void => {
  let even = seed & 0x00ff00ff;
  let odd = (seed >>> 8) & 0x00ff00ff;
  let pos = offset;

  // Rows past the end of a partial group fall outside the target, where typed arrays ignore writes.
  for (let i = 0; i < (size + 3) >> 2; ++i) {
    const a = unzigBytes(lanes[i] ?? 0);
    const b = unzigBytes(lanes[i + 64] ?? 0);
    const c = unzigBytes(lanes[i + 128] ?? 0);
    const d = unzigBytes(lanes[i + 192] ?? 0);

    even = (even + ((a & 0xff) | ((c & 0xff) << 16))) & 0x00ff00ff;
    odd = (odd + ((b & 0xff) | ((d & 0xff) << 16))) & 0x00ff00ff;
    target[pos] = even | (odd << 8);
    pos += stride;
    even = (even + (((a >>> 8) & 0xff) | ((c & 0xff00) << 8))) & 0x00ff00ff;
    odd = (odd + (((b >>> 8) & 0xff) | ((d & 0xff00) << 8))) & 0x00ff00ff;
    target[pos] = even | (odd << 8);
    pos += stride;
    even = (even + (((a >>> 16) & 0xff) | (c & 0xff0000))) & 0x00ff00ff;
    odd = (odd + (((b >>> 16) & 0xff) | (d & 0xff0000))) & 0x00ff00ff;
    target[pos] = even | (odd << 8);
    pos += stride;
    even = (even + ((a >>> 24) | ((c >>> 8) & 0xff0000))) & 0x00ff00ff;
    odd = (odd + ((b >>> 24) | ((d >>> 8) & 0xff0000))) & 0x00ff00ff;
    target[pos] = even | (odd << 8);
    pos += stride;
  }
};

// Fast path when upper two byte lanes are zero (common in quantized 3D positions and padded attributes).
const restoreLowBytes = (target: Int32Array, offset: number, stride: number, size: number, lanes: Int32Array, seed: number): void => {
  let b0 = seed & 0xff;
  let b1 = (seed >>> 8) & 0xff;
  const hi = seed & 0xffff0000;
  let pos = offset;

  for (let i = 0; i < (size + 3) >> 2; ++i) {
    const a = unzigBytes(lanes[i] ?? 0);
    const b = unzigBytes(lanes[i + 64] ?? 0);

    b0 = (b0 + a) & 0xff;
    b1 = (b1 + b) & 0xff;
    target[pos] = hi | b0 | (b1 << 8);
    pos += stride;
    b0 = (b0 + (a >>> 8)) & 0xff;
    b1 = (b1 + (b >>> 8)) & 0xff;
    target[pos] = hi | b0 | (b1 << 8);
    pos += stride;
    b0 = (b0 + (a >>> 16)) & 0xff;
    b1 = (b1 + (b >>> 16)) & 0xff;
    target[pos] = hi | b0 | (b1 << 8);
    pos += stride;
    b0 = (b0 + (a >>> 24)) & 0xff;
    b1 = (b1 + (b >>> 24)) & 0xff;
    target[pos] = hi | b0 | (b1 << 8);
    pos += stride;
  }
};

// Add without the top bit of each half, then restore it, so that no carry crosses the halves.
const addHalves = (value: number, delta: number): number => {
  const halves = unzigHalves(delta);

  return ((value & 0x7fff7fff) + (halves & 0x7fff7fff)) ^ ((value ^ halves) & 0x80008000);
};

// Short deltas and rotated XOR need all four bytes of a row. Fuse transpose with restore.
const restoreCoupled = (
  target: Int32Array,
  offset: number,
  stride: number,
  size: number,
  lanes: Int32Array,
  channel: number,
  seed: number,
): void => {
  let value = seed;
  let pos = offset;
  const end = (size + 3) >> 2;

  if (channel === 1) {
    for (let i = 0; i < end; ++i) {
      const a = lanes[i] ?? 0;
      const b = lanes[i + 64] ?? 0;
      const c = lanes[i + 128] ?? 0;
      const d = lanes[i + 192] ?? 0;
      const evenLow = (a & 0x00ff00ff) | ((b & 0x00ff00ff) << 8);
      const evenHigh = (c & 0x00ff00ff) | ((d & 0x00ff00ff) << 8);
      const oddLow = ((a >>> 8) & 0x00ff00ff) | (b & 0xff00ff00);
      const oddHigh = ((c >>> 8) & 0x00ff00ff) | (d & 0xff00ff00);

      value = addHalves(value, (evenLow & 0xffff) | (evenHigh << 16));
      target[pos] = value;
      pos += stride;
      value = addHalves(value, (oddLow & 0xffff) | (oddHigh << 16));
      target[pos] = value;
      pos += stride;
      value = addHalves(value, (evenLow >>> 16) | (evenHigh & 0xffff0000));
      target[pos] = value;
      pos += stride;
      value = addHalves(value, (oddLow >>> 16) | (oddHigh & 0xffff0000));
      target[pos] = value;
      pos += stride;
    }

    return;
  }

  const rotation = channel >> 4;
  const inv = 32 - rotation;

  for (let i = 0; i < end; ++i) {
    const a = lanes[i] ?? 0;
    const b = lanes[i + 64] ?? 0;
    const c = lanes[i + 128] ?? 0;
    const d = lanes[i + 192] ?? 0;
    const evenLow = (a & 0x00ff00ff) | ((b & 0x00ff00ff) << 8);
    const evenHigh = (c & 0x00ff00ff) | ((d & 0x00ff00ff) << 8);
    const oddLow = ((a >>> 8) & 0x00ff00ff) | (b & 0xff00ff00);
    const oddHigh = ((c >>> 8) & 0x00ff00ff) | (d & 0xff00ff00);

    let delta = (evenLow & 0xffff) | (evenHigh << 16);
    value ^= (delta >>> rotation) | (delta << inv);
    target[pos] = value;
    pos += stride;
    delta = (oddLow & 0xffff) | (oddHigh << 16);
    value ^= (delta >>> rotation) | (delta << inv);
    target[pos] = value;
    pos += stride;
    delta = (evenLow >>> 16) | (evenHigh & 0xffff0000);
    value ^= (delta >>> rotation) | (delta << inv);
    target[pos] = value;
    pos += stride;
    delta = (oddLow >>> 16) | (oddHigh & 0xffff0000);
    value ^= (delta >>> rotation) | (delta << inv);
    target[pos] = value;
    pos += stride;
  }
};

const clear = (lanes: Int32Array, start: number, size: number): void => {
  const limit = start + ((size + 3) >> 2);

  for (let i = start; i < limit; ++i) {
    lanes[i] = 0;
  }
};

const clearMissing = (lanes: Int32Array, live: number, size: number): void => {
  if ((live & 1) === 0) {
    clear(lanes, 0, size);
  }

  if ((live & 2) === 0) {
    clear(lanes, 64, size);
  }

  if ((live & 4) === 0) {
    clear(lanes, 128, size);
  }

  if ((live & 8) === 0) {
    clear(lanes, 192, size);
  }
};

// The destination starts zeroed.
const repeat = (target: Int32Array, offset: number, stride: number, size: number, value: number): void => {
  if (value !== 0) {
    let pos = offset;

    for (let i = 0; i < size; ++i) {
      target[pos] = value;
      pos += stride;
    }
  }
};

const validateTail = (bytes: Uint8Array, end: number, seed: number, stride: number, controls: number): void => {
  for (let p = end; p < seed; ++p) {
    if (bytes[p] !== 0) {
      throw new Error('Invalid meshopt attribute padding.');
    }
  }

  for (let k = 0; k < controls; ++k) {
    const channel = bytes[seed + stride + k] ?? 0;

    if (channel > 1 && (channel & 15) !== 2) {
      throw new Error('Invalid meshopt attribute channel.');
    }
  }
};

const decodeBlockV0 = (
  stream: MeshoptStream,
  target: Int32Array,
  lanes: Int32Array,
  stride: number,
  words: number,
  seed: number,
  row: number,
  size: number,
): void => {
  for (let k = 0; k < stride; k += 4) {
    const col = k >> 2;
    const offset = row * words + col;
    const previous = row === 0 ? stream.data.getInt32(seed + k, true) : (target[offset - words] ?? 0);
    let live = 0;

    if (readLaneV0(stream, lanes, 0, size)) {
      live |= 1;
    }

    if (readLaneV0(stream, lanes, 64, size)) {
      live |= 2;
    }

    if (readLaneV0(stream, lanes, 128, size)) {
      live |= 4;
    }

    if (readLaneV0(stream, lanes, 192, size)) {
      live |= 8;
    }

    if (live === 0) {
      repeat(target, offset, words, size, previous);
      continue;
    }

    if ((live & 12) === 0) {
      if ((live & 1) === 0) {
        clear(lanes, 0, size);
      }

      if ((live & 2) === 0) {
        clear(lanes, 64, size);
      }

      restoreLowBytes(target, offset, words, size, lanes, previous);
      continue;
    }

    if (live !== 15) {
      clearMissing(lanes, live, size);
    }

    restoreBytes(target, offset, words, size, lanes, previous);
  }
};

const decodeBlockV1 = (
  stream: MeshoptStream,
  target: Int32Array,
  lanes: Int32Array,
  stride: number,
  words: number,
  controls: number,
  seed: number,
  row: number,
  size: number,
): void => {
  const bytes = stream.bytes;
  const header = stream.take(controls);

  for (let k = 0; k < stride; k += 4) {
    const col = k >> 2;
    const packed = bytes[header + col] ?? 0;
    const channel = bytes[seed + stride + col] ?? 0;
    const offset = row * words + col;
    const previous = row === 0 ? stream.data.getInt32(seed + k, true) : (target[offset - words] ?? 0);
    let live = 0;

    if (readLaneV1(stream, lanes, 0, size, packed & 3)) {
      live |= 1;
    }

    if (readLaneV1(stream, lanes, 64, size, (packed >> 2) & 3)) {
      live |= 2;
    }

    if (readLaneV1(stream, lanes, 128, size, (packed >> 4) & 3)) {
      live |= 4;
    }

    if (readLaneV1(stream, lanes, 192, size, (packed >> 6) & 3)) {
      live |= 8;
    }

    if (live === 0) {
      repeat(target, offset, words, size, previous);
      continue;
    }

    if (channel === 0 && (live & 12) === 0) {
      if ((live & 1) === 0) {
        clear(lanes, 0, size);
      }

      if ((live & 2) === 0) {
        clear(lanes, 64, size);
      }

      restoreLowBytes(target, offset, words, size, lanes, previous);
      continue;
    }

    if (live !== 15) {
      clearMissing(lanes, live, size);
    }

    if (channel === 0) {
      restoreBytes(target, offset, words, size, lanes, previous);
    } else {
      restoreCoupled(target, offset, words, size, lanes, channel, previous);
    }
  }
};

export const decodeAttributesSync = (source: Uint8Array, count: number, stride: number, lanes: Int32Array): Uint8Array => {
  const v1 = source[0] === 0xa1;

  if (!v1 && source[0] !== 0xa0) {
    throw new Error('Expected meshopt attribute stream v0 or v1.');
  }

  const block = Math.min(256, Math.floor(512 / stride) * 16);
  const controls = v1 ? stride / 4 : 0;
  const seed = source.length - stride - controls;
  const end = Math.min(seed, source.length - (v1 ? 24 : 32));
  const minHeaders = v1
    ? Math.ceil(count / block) * controls
    : (Math.floor(count / block) * Math.ceil(block / 64) + Math.ceil((count % block) / 64)) * stride;
  const stream = new MeshoptStream(source, end, minHeaders);

  validateTail(source, end, seed, stride, controls);

  const bytes = new Uint8Array(count * stride);
  const target = new Int32Array(bytes.buffer, bytes.byteOffset, bytes.length >> 2);
  const words = stride >> 2;

  if (v1) {
    for (let row = 0; row < count; row += block) {
      decodeBlockV1(stream, target, lanes, stride, words, controls, seed, row, Math.min(count - row, block));
    }
  } else {
    for (let row = 0; row < count; row += block) {
      decodeBlockV0(stream, target, lanes, stride, words, seed, row, Math.min(count - row, block));
    }
  }

  stream.finish();

  return bytes;
};

export const decodeAttributes = async (
  source: Uint8Array,
  count: number,
  stride: number,
  lanes: Int32Array,
  signal?: AbortSignal,
): Promise<Uint8Array> => {
  if (!signal) {
    return decodeAttributesSync(source, count, stride, lanes);
  }

  const v1 = source[0] === 0xa1;

  if (!v1 && source[0] !== 0xa0) {
    throw new Error('Expected meshopt attribute stream v0 or v1.');
  }

  const block = Math.min(256, Math.floor(512 / stride) * 16);
  const controls = v1 ? stride / 4 : 0;
  const seed = source.length - stride - controls;
  const end = Math.min(seed, source.length - (v1 ? 24 : 32));
  const minHeaders = v1
    ? Math.ceil(count / block) * controls
    : (Math.floor(count / block) * Math.ceil(block / 64) + Math.ceil((count % block) / 64)) * stride;
  const stream = new MeshoptStream(source, end, minHeaders);

  validateTail(source, end, seed, stride, controls);

  const bytes = new Uint8Array(count * stride);
  const target = new Int32Array(bytes.buffer, bytes.byteOffset, bytes.length >> 2);
  const words = stride >> 2;
  let checkpoint = 1 << 20;

  for (let row = 0; row < count; row += block) {
    if (row * stride >= checkpoint) {
      await yieldMeshopt(signal);
      checkpoint += 1 << 20;
    }

    const size = Math.min(count - row, block);

    if (v1) {
      decodeBlockV1(stream, target, lanes, stride, words, controls, seed, row, size);
    } else {
      decodeBlockV0(stream, target, lanes, stride, words, seed, row, size);
    }
  }

  stream.finish();

  return bytes;
};
