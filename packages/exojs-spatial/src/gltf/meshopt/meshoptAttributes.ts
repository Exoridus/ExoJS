import { requireGltfValue } from '../gltfChecks';
import { MeshoptStream, yieldMeshopt } from './MeshoptStream';

/**
 * Four byte lanes of 64 words cover the largest block. Each word packs the deltas of four rows.
 * Coupled predictors need one more word per row.
 */
export const LANE_WORDS = 4 * 64 + 256;

// Widths of four consecutive groups, indexed by a two-bit selector.
// v0 uses 0/2/4/8. v1 control 0 uses 0/1/2/4 and control 1 uses 1/2/4/8.
const widths = (control: number): number => {
  if (control < 0) {
    return 0x8420;
  }

  return control === 0 ? 0x4210 : 0x8421;
};

// A block contains at most sixteen 2-bit selectors. Shifting by 32 would wrap back to zero.
const readSelectors = (stream: MeshoptStream, groups: number): number => {
  const size = (groups + 3) >> 2;
  const header = stream.take(size);
  let selectors = 0;

  for (let i = 0; i < size; ++i) {
    selectors |= stream.data.getUint8(header + i) << (8 * i);
  }

  if (groups < 16 && selectors >>> (groups * 2) !== 0) {
    throw new Error('Invalid meshopt group padding.');
  }

  return selectors;
};

// Unpack 16 deltas and return the offset after their escapes, which follow in row order.
// Real streams escape unpredictably, so scatter without branching. A group and its speculative
// reads span at most 24 bytes, the length of the shortest tail.
const unpackGroup = (data: DataView, base: number, lanes: Int32Array, start: number, bits: number): number => {
  let next = base + bits * 2;

  for (let i = 0; i < 4; ++i) {
    let word = 0;
    // The low bit of each escaped byte.
    let escapes: number;

    if (bits === 1) {
      // One-bit groups alone run least significant bit first.
      escapes = Math.imul((data.getUint16(base, true) >> (4 * i)) & 15, 0x204081) & 0x01010101;
    } else if (bits === 2) {
      const packed = data.getUint8(base + i);
      word = (packed >> 6) | ((packed & 0x30) << 4) | ((packed & 0x0c) << 14) | ((packed & 0x03) << 24);
      escapes = word & (word >>> 1) & 0x01010101;
      word ^= escapes * 3;
    } else {
      const packed = data.getUint16(base + 2 * i, true);
      word = ((packed >> 4) & 0x0f) | ((packed & 0x0f) << 8) | ((packed & 0xf000) << 4) | ((packed & 0x0f00) << 16);
      escapes = ((word + 0x01010101) >>> 4) & 0x01010101;
      word ^= escapes * 15;
    }

    // Byte n counts the escapes in rows 0 through n.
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

/** Return false without touching the lane when every delta is zero. */
const readLane = (stream: MeshoptStream, lanes: Int32Array, start: number, size: number, control: number): boolean => {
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
  let selectors = control === 2 ? 0 : readSelectors(stream, groups);

  // With control 1 even selector zero denotes a one-bit group.
  if (selectors === 0 && control !== 1) {
    return false;
  }

  const table = widths(control);
  let pos = stream.offset;

  for (let i = start; i < start + groups * 4; i += 4) {
    const bits = (table >> ((selectors & 3) * 4)) & 15;

    if (bits === 0) {
      lanes[i] = 0;
      lanes[i + 1] = 0;
      lanes[i + 2] = 0;
      lanes[i + 3] = 0;
    } else if (bits === 8) {
      lanes[i] = data.getInt32(pos, true);
      lanes[i + 1] = data.getInt32(pos + 4, true);
      lanes[i + 2] = data.getInt32(pos + 8, true);
      lanes[i + 3] = data.getInt32(pos + 12, true);
      pos += 16;
    } else {
      pos = unpackGroup(data, pos, lanes, i, bits);
    }

    stream.seek(pos);
    selectors >>>= 2;
  }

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
    const a = unzigBytes(requireGltfValue(lanes[i]));
    const b = unzigBytes(requireGltfValue(lanes[i + 64]));
    const c = unzigBytes(requireGltfValue(lanes[i + 128]));
    const d = unzigBytes(requireGltfValue(lanes[i + 192]));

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

// Add without the top bit of each half, then restore it, so that no carry crosses the halves.
const addHalves = (value: number, delta: number): number => {
  const halves = unzigHalves(delta);

  return ((value & 0x7fff7fff) + (halves & 0x7fff7fff)) ^ ((value ^ halves) & 0x80008000);
};

// Turn four byte lanes into one word per row, stored behind the lanes.
const transpose = (lanes: Int32Array, size: number): void => {
  for (let i = 0; i < (size + 3) >> 2; ++i) {
    const a = requireGltfValue(lanes[i]);
    const b = requireGltfValue(lanes[i + 64]);
    const c = requireGltfValue(lanes[i + 128]);
    const d = requireGltfValue(lanes[i + 192]);
    const evenLow = (a & 0x00ff00ff) | ((b & 0x00ff00ff) << 8);
    const evenHigh = (c & 0x00ff00ff) | ((d & 0x00ff00ff) << 8);
    const oddLow = ((a >>> 8) & 0x00ff00ff) | (b & 0xff00ff00);
    const oddHigh = ((c >>> 8) & 0x00ff00ff) | (d & 0xff00ff00);
    const row = 256 + i * 4;
    lanes[row] = (evenLow & 0xffff) | (evenHigh << 16);
    lanes[row + 1] = (oddLow & 0xffff) | (oddHigh << 16);
    lanes[row + 2] = (evenLow >>> 16) | (evenHigh & 0xffff0000);
    lanes[row + 3] = (oddLow >>> 16) | (oddHigh & 0xffff0000);
  }
};

// Short deltas and rotated XOR need all four bytes of a row.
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
  transpose(lanes, size);

  if (channel === 1) {
    for (let i = 0; i < size; ++i) {
      value = addHalves(value, requireGltfValue(lanes[256 + i]));
      target[offset + i * stride] = value;
    }
  } else {
    const rotation = channel >> 4;

    for (let i = 0; i < size; ++i) {
      const delta = requireGltfValue(lanes[256 + i]);
      value ^= (delta >>> rotation) | (delta << (32 - rotation));
      target[offset + i * stride] = value;
    }
  }
};

const clear = (lanes: Int32Array, start: number, size: number): void => {
  for (let i = start; i < start + ((size + 3) >> 2); ++i) {
    lanes[i] = 0;
  }
};

// The destination starts zeroed.
const repeat = (target: Int32Array, offset: number, stride: number, size: number, value: number): void => {
  if (value !== 0) {
    for (let i = 0; i < size; ++i) {
      target[offset + i * stride] = value;
    }
  }
};

const validateTail = (data: DataView, end: number, seed: number, stride: number, controls: number): void => {
  for (let p = end; p < seed; ++p) {
    if (data.getUint8(p) !== 0) {
      throw new Error('Invalid meshopt attribute padding.');
    }
  }

  for (let k = 0; k < controls; ++k) {
    const channel = data.getUint8(seed + stride + k);

    if (channel > 1 && (channel & 15) !== 2) {
      throw new Error('Invalid meshopt attribute channel.');
    }
  }
};

export const decodeAttributes = async (
  source: Uint8Array,
  count: number,
  stride: number,
  lanes: Int32Array,
  signal?: AbortSignal,
): Promise<Uint8Array> => {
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

  validateTail(stream.data, end, seed, stride, controls);

  const bytes = new Uint8Array(count * stride);
  // Each predictor owns one aligned word per row.
  const target = new Int32Array(bytes.buffer, bytes.byteOffset, bytes.length >> 2);
  const words = stride >> 2;
  let checkpoint = 1 << 20;

  for (let row = 0; row < count; row += block) {
    if (signal && row * stride >= checkpoint) {
      await yieldMeshopt(signal);
      checkpoint += 1 << 20;
    }

    const size = Math.min(count - row, block);
    const header = stream.take(controls);

    for (let k = 0; k < stride; k += 4) {
      const packed = v1 ? stream.data.getUint8(header + (k >> 2)) : -1;
      const channel = v1 ? stream.data.getUint8(seed + stride + (k >> 2)) : 0;

      const offset = row * words + (k >> 2);
      const previous = row === 0 ? stream.data.getInt32(seed + k, true) : requireGltfValue(target[offset - words]);
      let live = 0;

      for (let lane = 0; lane < 4; ++lane) {
        if (readLane(stream, lanes, lane * 64, size, v1 ? (packed >> (2 * lane)) & 3 : -1)) {
          live |= 1 << lane;
        }
      }

      if (live === 0) {
        repeat(target, offset, words, size, previous);
        continue;
      }

      for (let lane = 0; lane < 4; ++lane) {
        if ((live & (1 << lane)) === 0) {
          clear(lanes, lane * 64, size);
        }
      }

      if (channel === 0) {
        restoreBytes(target, offset, words, size, lanes, previous);
      } else {
        restoreCoupled(target, offset, words, size, lanes, channel, previous);
      }
    }
  }

  stream.finish();

  return bytes;
};
