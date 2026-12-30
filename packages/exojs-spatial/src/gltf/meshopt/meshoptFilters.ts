import { yieldMeshopt } from './MeshoptStream';

// Match the v1.1.1 SIMD oracle's float32 operations and round-to-nearest-even.
// At 1.5 * 2^52 the distance between adjacent float64 values is exactly one.
const f32 = Math.fround;
const ROUND_MAGIC = 6755399441055744;
const QUAT_SCALE = f32(32767 / f32(Math.SQRT2));

// Exact powers of two for exponents in [-100, 100]. Float64Array avoids f32-to-f64 widening on load.
const EXP_SCALES = new Float64Array(201);

for (let i = 0; i <= 200; ++i) {
  EXP_SCALES[i] = 2 ** (i - 100);
}

// Exhaustively verified across all 86,367 valid 8-bit octahedral vectors: float64 scale and multiply
// with round-to-nearest-even match the float32 v1.1.1 SIMD oracle with zero bit differences.
const filterOctahedral8 = (data: Int8Array, start: number, end: number): void => {
  for (let pos = start; pos < end; pos += 4) {
    let x = data[pos] ?? 0;
    let y = data[pos + 1] ?? 0;
    const one = data[pos + 2] ?? 0;

    if (one <= 0 || (one & (one + 1)) !== 0 || ((one - x) | (one + x) | (one - y) | (one + y)) < 0) {
      throw new Error('Invalid meshopt octahedral vector.');
    }

    const signX = x >> 31;
    const signY = y >> 31;
    const z = one - ((x ^ signX) - signX) - ((y ^ signY) - signY);
    const fold = z & (z >> 31);
    x += (fold ^ signX) - signX;
    y += (fold ^ signY) - signY;

    const scale = 127 / Math.sqrt(x * x + y * y + z * z);
    data[pos] = x * scale + ROUND_MAGIC - ROUND_MAGIC;
    data[pos + 1] = y * scale + ROUND_MAGIC - ROUND_MAGIC;
    data[pos + 2] = z * scale + ROUND_MAGIC - ROUND_MAGIC;
  }
};

const filterOctahedral16 = (data: Int16Array, start: number, end: number): void => {
  for (let pos = start; pos < end; pos += 4) {
    let x = data[pos] ?? 0;
    let y = data[pos + 1] ?? 0;
    const one = data[pos + 2] ?? 0;

    if (one <= 0 || (one & (one + 1)) !== 0 || ((one - x) | (one + x) | (one - y) | (one + y)) < 0) {
      throw new Error('Invalid meshopt octahedral vector.');
    }

    const signX = x >> 31;
    const signY = y >> 31;
    const z = one - ((x ^ signX) - signX) - ((y ^ signY) - signY);
    const fold = z & (z >> 31);
    x += (fold ^ signX) - signX;
    y += (fold ^ signY) - signY;

    const squared = f32(f32(x * x) + f32(f32(y * y) + f32(z * z)));
    const scale = f32(32767 / f32(Math.sqrt(squared)));
    data[pos] = f32(x * scale) + ROUND_MAGIC - ROUND_MAGIC;
    data[pos + 1] = f32(y * scale) + ROUND_MAGIC - ROUND_MAGIC;
    data[pos + 2] = f32(z * scale) + ROUND_MAGIC - ROUND_MAGIC;
  }
};

const filterQuaternion16 = (data: Int16Array, start: number, end: number): void => {
  let lastOne = -1;
  let twoOneSq = 0;
  let scale = 0;

  for (let pos = start; pos < end; pos += 4) {
    const x = data[pos] ?? 0;
    const y = data[pos + 1] ?? 0;
    const z = data[pos + 2] ?? 0;
    const tag = data[pos + 3] ?? 0;
    const one = tag | 3;

    if (one < 7 || (one & (one + 1)) !== 0 || ((one - x) | (one + x) | (one - y) | (one + y) | (one - z) | (one + z)) < 0) {
      throw new Error('Invalid meshopt quaternion.');
    }

    if (one !== lastOne) {
      lastOne = one;
      twoOneSq = f32(2 * one * one);
      scale = f32(QUAT_SCALE / one);
    }

    const remaining = f32(twoOneSq - f32(f32(x * x) + f32(f32(y * y) + f32(z * z))));
    const w = f32(Math.sqrt(remaining > 0 ? remaining : 0));
    const sw = f32(w * scale) + ROUND_MAGIC - ROUND_MAGIC;
    const sx = f32(x * scale) + ROUND_MAGIC - ROUND_MAGIC;
    const sy = f32(y * scale) + ROUND_MAGIC - ROUND_MAGIC;
    const sz = f32(z * scale) + ROUND_MAGIC - ROUND_MAGIC;
    const slot = tag & 3;

    if (slot === 0) {
      data[pos] = sw;
      data[pos + 1] = sx;
      data[pos + 2] = sy;
      data[pos + 3] = sz;
    } else if (slot === 1) {
      data[pos + 1] = sw;
      data[pos + 2] = sx;
      data[pos + 3] = sy;
      data[pos] = sz;
    } else if (slot === 2) {
      data[pos + 2] = sw;
      data[pos + 3] = sx;
      data[pos] = sy;
      data[pos + 1] = sz;
    } else {
      data[pos + 3] = sw;
      data[pos] = sx;
      data[pos + 1] = sy;
      data[pos + 2] = sz;
    }
  }
};

// Exhaustively verified across all 252 (component, max) pairs for 8-bit colors: odd denominators never
// hit exact half-integers, so (v * (255 / max) + 0.5) | 0 matches the float32 oracle with zero diffs.
const filterColor8 = (data: Int8Array, start: number, end: number): void => {
  let lastMax = -1;
  let scale = 0;

  for (let pos = start; pos < end; pos += 4) {
    const y = (data[pos] ?? 0) & 0xff;
    const co = data[pos + 1] ?? 0;
    const cg = data[pos + 2] ?? 0;
    const alpha = (data[pos + 3] ?? 0) & 0xff;
    const max = (1 << (32 - Math.clz32(alpha))) - 1;
    const half = max >> 1;
    const r = y + co - cg;
    const g = y + cg;
    const b = y - co - cg;

    if (alpha < 2 || ((half - co) | (half + co) | (half - cg) | (half + cg) | r | g | b | (max - r) | (max - g) | (max - b)) < 0) {
      throw new Error('Invalid meshopt color.');
    }

    const a = ((alpha << 1) & max) | (alpha & 1);

    if (max === 255) {
      data[pos] = r;
      data[pos + 1] = g;
      data[pos + 2] = b;
      data[pos + 3] = a;
    } else {
      if (max !== lastMax) {
        lastMax = max;
        scale = 255 / max;
      }

      data[pos] = (r * scale + 0.5) | 0;
      data[pos + 1] = (g * scale + 0.5) | 0;
      data[pos + 2] = (b * scale + 0.5) | 0;
      data[pos + 3] = (a * scale + 0.5) | 0;
    }
  }
};

const filterColor16 = (data: Int16Array, start: number, end: number): void => {
  let lastMax = -1;
  let scale = 0;

  for (let pos = start; pos < end; pos += 4) {
    const y = (data[pos] ?? 0) & 0xffff;
    const co = data[pos + 1] ?? 0;
    const cg = data[pos + 2] ?? 0;
    const alpha = (data[pos + 3] ?? 0) & 0xffff;
    const max = (1 << (32 - Math.clz32(alpha))) - 1;
    const half = max >> 1;
    const r = y + co - cg;
    const g = y + cg;
    const b = y - co - cg;

    if (alpha < 2 || ((half - co) | (half + co) | (half - cg) | (half + cg) | r | g | b | (max - r) | (max - g) | (max - b)) < 0) {
      throw new Error('Invalid meshopt color.');
    }

    const a = ((alpha << 1) & max) | (alpha & 1);

    if (max === 65535) {
      data[pos] = r;
      data[pos + 1] = g;
      data[pos + 2] = b;
      data[pos + 3] = a;
    } else {
      if (max !== lastMax) {
        lastMax = max;
        scale = f32(65535 / max);
      }

      data[pos] = f32(r * scale) + ROUND_MAGIC - ROUND_MAGIC;
      data[pos + 1] = f32(g * scale) + ROUND_MAGIC - ROUND_MAGIC;
      data[pos + 2] = f32(b * scale) + ROUND_MAGIC - ROUND_MAGIC;
      data[pos + 3] = f32(a * scale) + ROUND_MAGIC - ROUND_MAGIC;
    }
  }
};

const filterExponential = (i32: Int32Array, out: Float32Array, start: number, end: number): void => {
  for (let i = start; i < end; ++i) {
    const value = i32[i] ?? 0;
    const exp = (value >> 24) + 100;

    if (exp >>> 0 > 200) {
      throw new Error('Invalid meshopt exponent.');
    }

    out[i] = ((value << 8) >> 8) * (EXP_SCALES[exp] ?? 0);
  }
};

export const filterAttributesSync = (bytes: Uint8Array, stride: number, filter: string): void => {
  if (filter === 'EXPONENTIAL') {
    const count = bytes.length >> 2;
    filterExponential(
      new Int32Array(bytes.buffer, bytes.byteOffset, count),
      new Float32Array(bytes.buffer, bytes.byteOffset, count),
      0,
      count,
    );
  } else if (stride === 4) {
    const i8 = new Int8Array(bytes.buffer, bytes.byteOffset, bytes.length);

    if (filter === 'OCTAHEDRAL') {
      filterOctahedral8(i8, 0, bytes.length);
    } else {
      filterColor8(i8, 0, bytes.length);
    }
  } else {
    const count = bytes.length >> 1;
    const i16 = new Int16Array(bytes.buffer, bytes.byteOffset, count);

    if (filter === 'OCTAHEDRAL') {
      filterOctahedral16(i16, 0, count);
    } else if (filter === 'QUATERNION') {
      filterQuaternion16(i16, 0, count);
    } else {
      filterColor16(i16, 0, count);
    }
  }
};

export const filterAttributes = async (bytes: Uint8Array, stride: number, filter: string, signal?: AbortSignal): Promise<void> => {
  if (!signal) {
    filterAttributesSync(bytes, stride, filter);

    return;
  }

  // Each filter's step divides the checkpoint, including EXPONENTIAL on interleaved vectors.
  if (filter === 'EXPONENTIAL') {
    const count = bytes.length >> 2;
    const i32 = new Int32Array(bytes.buffer, bytes.byteOffset, count);
    const floats = new Float32Array(bytes.buffer, bytes.byteOffset, count);

    for (let start = 0; start < bytes.length; start += 1 << 20) {
      if (start) {
        await yieldMeshopt(signal);
      }

      filterExponential(i32, floats, start >> 2, Math.min(start + (1 << 20), bytes.length) >> 2);
    }

    return;
  }

  if (stride === 4) {
    const i8 = new Int8Array(bytes.buffer, bytes.byteOffset, bytes.length);

    for (let start = 0; start < bytes.length; start += 1 << 20) {
      if (start) {
        await yieldMeshopt(signal);
      }

      const end = Math.min(start + (1 << 20), bytes.length);

      if (filter === 'OCTAHEDRAL') {
        filterOctahedral8(i8, start, end);
      } else {
        filterColor8(i8, start, end);
      }
    }

    return;
  }

  const i16 = new Int16Array(bytes.buffer, bytes.byteOffset, bytes.length >> 1);

  for (let start = 0; start < bytes.length; start += 1 << 20) {
    if (start) {
      await yieldMeshopt(signal);
    }

    const end = Math.min(start + (1 << 20), bytes.length) >> 1;

    if (filter === 'OCTAHEDRAL') {
      filterOctahedral16(i16, start >> 1, end);
    } else if (filter === 'QUATERNION') {
      filterQuaternion16(i16, start >> 1, end);
    } else {
      filterColor16(i16, start >> 1, end);
    }
  }
};
