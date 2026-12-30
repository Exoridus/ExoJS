import { requireGltfValue } from '../gltfChecks';
import { yieldMeshopt } from './MeshoptStream';

type Components = Int8Array | Int16Array;

// Match the v1.1.1 SIMD oracle's float32 operations and round-to-nearest-even.
// At 1.5 * 2^52 the distance between adjacent float64 values is exactly one.
const f32 = Math.fround;
const snap = (value: number): number => f32(value) + 6755399441055744 - 6755399441055744;
const lengthSquared = (x: number, y: number, z: number): number => f32(f32(x * x) + f32(f32(y * y) + f32(z * z)));

// Decoded signs are unpredictable. Integer sign masks avoid a branch per component, and OR-ing
// the distances to both bounds tests a whole vector at once.
const octahedral = (data: Components, pos: number, range: number): void => {
  let x = requireGltfValue(data[pos]);
  let y = requireGltfValue(data[pos + 1]);
  const one = requireGltfValue(data[pos + 2]);

  if (one <= 0 || (one & (one + 1)) !== 0 || ((one - x) | (one + x) | (one - y) | (one + y)) < 0) {
    throw new Error('Invalid meshopt octahedral vector.');
  }

  const signX = x >> 31;
  const signY = y >> 31;
  const z = one - ((x ^ signX) - signX) - ((y ^ signY) - signY);
  // Fold the lower hemisphere towards the origin.
  const fold = z & (z >> 31);
  x += (fold ^ signX) - signX;
  y += (fold ^ signY) - signY;

  // For 8-bit vectors all three squares and their sum are exact float32 integers.
  const squared = range === 127 ? x * x + y * y + z * z : lengthSquared(x, y, z);
  const scale = f32(range / f32(Math.sqrt(squared)));
  data[pos] = snap(x * scale);
  data[pos + 1] = snap(y * scale);
  data[pos + 2] = snap(z * scale);
};

const quaternion = (data: Components, pos: number): void => {
  const x = requireGltfValue(data[pos]);
  const y = requireGltfValue(data[pos + 1]);
  const z = requireGltfValue(data[pos + 2]);
  const tag = requireGltfValue(data[pos + 3]);
  const one = tag | 3;

  if (one < 7 || (one & (one + 1)) !== 0 || ((one - x) | (one + x) | (one - y) | (one + y) | (one - z) | (one + z)) < 0) {
    throw new Error('Invalid meshopt quaternion.');
  }

  const remaining = f32(f32(2 * one * one) - lengthSquared(x, y, z));
  const w = f32(Math.sqrt(Math.max(0, remaining)));
  const scale = f32(f32(32767 / f32(Math.SQRT2)) / one);
  data[pos + (tag & 3)] = snap(w * scale);
  data[pos + ((tag + 1) & 3)] = snap(x * scale);
  data[pos + ((tag + 2) & 3)] = snap(y * scale);
  data[pos + ((tag + 3) & 3)] = snap(z * scale);
};

const color = (data: Components, pos: number, range: number): void => {
  const y = requireGltfValue(data[pos]) & range;
  const co = requireGltfValue(data[pos + 1]);
  const cg = requireGltfValue(data[pos + 2]);
  const alpha = requireGltfValue(data[pos + 3]) & range;
  const max = (1 << (32 - Math.clz32(alpha))) - 1;
  const half = max >> 1;
  const r = y + co - cg;
  const g = y + cg;
  const b = y - co - cg;

  if (alpha < 2 || ((half - co) | (half + co) | (half - cg) | (half + cg) | r | g | b | (max - r) | (max - g) | (max - b)) < 0) {
    throw new Error('Invalid meshopt color.');
  }

  const a = ((alpha << 1) & max) | (alpha & 1);

  // Full-precision components are already validated integers with a scale of one.
  if (max === range) {
    data[pos] = r;
    data[pos + 1] = g;
    data[pos + 2] = b;
    data[pos + 3] = a;

    return;
  }

  const scale = f32(range / max);
  data[pos] = snap(r * scale);
  data[pos + 1] = snap(g * scale);
  data[pos + 2] = snap(b * scale);
  data[pos + 3] = snap(a * scale);
};

const exponential = (data: DataView, pos: number): void => {
  const value = data.getInt32(pos, true);
  const exponent = value >> 24;

  if (Math.abs(exponent) > 100) {
    throw new Error('Invalid meshopt exponent.');
  }

  // All supported powers of two are normal float32 values. Reuse the consumed word for the scale.
  data.setUint32(pos, (exponent + 127) << 23, true);
  data.setFloat32(pos, ((value << 8) >> 8) * data.getFloat32(pos, true), true);
};

export const filterAttributes = async (bytes: Uint8Array, stride: number, filter: string, signal?: AbortSignal): Promise<void> => {
  const data = new DataView(bytes.buffer);
  const components =
    stride === 4
      ? new Int8Array(bytes.buffer, bytes.byteOffset, bytes.length)
      : new Int16Array(bytes.buffer, bytes.byteOffset, bytes.length >> 1);
  const step = filter === 'EXPONENTIAL' ? 4 : stride;
  const range = stride === 4 ? 0xff : 0xffff;

  // Each filter's step divides the checkpoint, including EXPONENTIAL on interleaved vectors.
  for (let start = 0; start < bytes.length; start += 1 << 20) {
    if (signal && start) {
      await yieldMeshopt(signal);
    }

    const end = Math.min(start + (1 << 20), bytes.length);

    if (filter === 'EXPONENTIAL') {
      for (let pos = start; pos < end; pos += step) {
        exponential(data, pos);
      }
    } else {
      const last = (end / stride) * 4;

      if (filter === 'OCTAHEDRAL') {
        for (let pos = (start / stride) * 4; pos < last; pos += 4) {
          octahedral(components, pos, range >> 1);
        }
      } else if (filter === 'QUATERNION') {
        for (let pos = (start / stride) * 4; pos < last; pos += 4) {
          quaternion(components, pos);
        }
      } else {
        for (let pos = (start / stride) * 4; pos < last; pos += 4) {
          color(components, pos, range);
        }
      }
    }
  }
};
