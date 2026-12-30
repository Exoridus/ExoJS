import { yieldMeshopt } from './MeshoptStream';

// Match the v1.1.1 SIMD oracle's float32 operations and round-to-nearest-even.
// At 1.5 * 2^23 the distance between adjacent float32 values is exactly one.
const f32 = Math.fround;
const snap = (value: number): number => f32(f32(value) + 12582912) - 12582912;
const lengthSquared = (x: number, y: number, z: number): number => f32(f32(x * x) + f32(f32(y * y) + f32(z * z)));

const signed = (data: DataView, pos: number, width: number): number => (width === 1 ? data.getInt8(pos) : data.getInt16(pos, true));
const unsigned = (data: DataView, pos: number, width: number): number => (width === 1 ? data.getUint8(pos) : data.getUint16(pos, true));

const write = (data: DataView, pos: number, width: number, value: number): void => {
  if (width === 1) {
    data.setUint8(pos, snap(value));
  } else {
    data.setUint16(pos, snap(value), true);
  }
};

const octahedral = (data: DataView, pos: number, width: number): void => {
  let x = signed(data, pos, width);
  let y = signed(data, pos + width, width);
  const one = signed(data, pos + 2 * width, width);

  if (one <= 0 || (one & (one + 1)) !== 0 || Math.max(Math.abs(x), Math.abs(y)) > one) {
    throw new Error('Invalid meshopt octahedral vector.');
  }

  const z = one - Math.abs(x) - Math.abs(y);

  if (z < 0) {
    x += x < 0 ? -z : z;
    y += y < 0 ? -z : z;
  }

  // For 8-bit vectors all three squares and their sum are exact float32 integers.
  const squared = width === 1 ? x * x + y * y + z * z : lengthSquared(x, y, z);
  const scale = f32((width === 1 ? 127 : 32767) / f32(Math.sqrt(squared)));
  write(data, pos, width, x * scale);
  write(data, pos + width, width, y * scale);
  write(data, pos + 2 * width, width, z * scale);
};

const quaternion = (data: DataView, pos: number): void => {
  const x = data.getInt16(pos, true);
  const y = data.getInt16(pos + 2, true);
  const z = data.getInt16(pos + 4, true);
  const tag = data.getInt16(pos + 6, true);
  const one = tag | 3;

  if (one < 7 || (one & (one + 1)) !== 0 || Math.max(Math.abs(x), Math.abs(y), Math.abs(z)) > one) {
    throw new Error('Invalid meshopt quaternion.');
  }

  const remaining = f32(f32(2 * one * one) - lengthSquared(x, y, z));
  const w = f32(Math.sqrt(Math.max(0, remaining)));
  const scale = f32(f32(32767 / f32(Math.SQRT2)) / one);
  data.setInt16(pos + (tag & 3) * 2, snap(w * scale), true);
  data.setInt16(pos + ((tag + 1) & 3) * 2, snap(x * scale), true);
  data.setInt16(pos + ((tag + 2) & 3) * 2, snap(y * scale), true);
  data.setInt16(pos + ((tag + 3) & 3) * 2, snap(z * scale), true);
};

const color = (data: DataView, pos: number, width: number): void => {
  const y = unsigned(data, pos, width);
  const co = signed(data, pos + width, width);
  const cg = signed(data, pos + 2 * width, width);
  const alpha = unsigned(data, pos + 3 * width, width);
  const max = (1 << (32 - Math.clz32(alpha))) - 1;
  const r = y + co - cg;
  const g = y + cg;
  const b = y - co - cg;

  if (alpha < 2 || Math.max(Math.abs(co), Math.abs(cg)) > max >> 1 || Math.min(r, g, b) < 0 || Math.max(r, g, b) > max) {
    throw new Error('Invalid meshopt color.');
  }

  const a = ((alpha << 1) & max) | (alpha & 1);
  const range = width === 1 ? 255 : 65535;

  // Full-precision components are already validated integers with a scale of one.
  if (max === range) {
    if (width === 1) {
      data.setUint32(pos, r | (g << 8) | (b << 16) | (a << 24), true);
    } else {
      data.setUint32(pos, r | (g << 16), true);
      data.setUint32(pos + 4, b | (a << 16), true);
    }

    return;
  }

  const scale = f32(range / max);
  write(data, pos, width, r * scale);
  write(data, pos + width, width, g * scale);
  write(data, pos + 2 * width, width, b * scale);
  write(data, pos + 3 * width, width, a * scale);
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
  const step = filter === 'EXPONENTIAL' ? 4 : stride;
  const width = stride / 4;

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
    } else if (filter === 'OCTAHEDRAL') {
      for (let pos = start; pos < end; pos += step) {
        octahedral(data, pos, width);
      }
    } else if (filter === 'QUATERNION') {
      for (let pos = start; pos < end; pos += step) {
        quaternion(data, pos);
      }
    } else {
      for (let pos = start; pos < end; pos += step) {
        color(data, pos, width);
      }
    }
  }
};
