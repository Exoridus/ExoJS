import type { Geometry3D } from '@codexo/exojs/spatial';

import { type ClothGrid, range } from '../cloth/ClothGrid';

export const syncSheet = (grid: ClothGrid, geometry: Geometry3D, alpha: number): void => {
  range(alpha, 0, 1);
  const buffer = geometry.vertices,
    stride = geometry.stride / 4;

  if (geometry.vertexCount !== grid.weights.length || geometry.indexCount !== grid.indices.length || geometry.destroyed) {
    throw new RangeError('Expected a live cloth geometry of matching size.');
  }

  const indices = geometry.indices;

  // A caller can edit the borrowed index buffer between updates.
  for (let i = 0; i < indices.length; i++) {
    if (indices[i]! >= grid.weights.length) {
      throw new RangeError('Cloth index outside the particle grid.');
    }
  }

  // Cloned SharedArrayBuffers can wrap the same bytes with distinct objects.
  // For equal-sized shared stores, require disjoint writable ranges.
  const shared =
    indices.buffer === buffer.buffer ||
    (indices.buffer.byteLength === buffer.buffer.byteLength &&
      indices.buffer[Symbol.toStringTag] === 'SharedArrayBuffer' &&
      buffer.buffer[Symbol.toStringTag] === 'SharedArrayBuffer');
  const start = indices.byteOffset - buffer.byteOffset;
  const end = start + indices.byteLength;

  for (let j = 0; j < buffer.length; j += stride) {
    if (shared && j * 4 < end && (j + 6) * 4 > start) {
      throw new RangeError('Cloth indices overlap writable vertex fields.');
    }

    // Geometry3D.update validates the entire stride after the in-place edit.
    for (let k = j + 6; k < j + stride; k++) {
      if (!Number.isFinite(buffer[k])) {
        throw new RangeError('Cloth geometry attributes must be finite.');
      }
    }
  }

  for (let i = 0, j = 0; i < grid.weights.length; i++, j += stride) {
    buffer[j] = grid.x.sample(i, alpha);
    buffer[j + 1] = grid.y.sample(i, alpha);
    buffer[j + 2] = grid.z!.sample(i, alpha);
    buffer[j + 3] = buffer[j + 4] = buffer[j + 5] = 0;
  }

  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i]! * stride,
      b = indices[i + 1]! * stride,
      c = indices[i + 2]! * stride;
    const ax = buffer[b]! - buffer[a]!,
      ay = buffer[b + 1]! - buffer[a + 1]!,
      az = buffer[b + 2]! - buffer[a + 2]!;
    const bx = buffer[c]! - buffer[a]!,
      by = buffer[c + 1]! - buffer[a + 1]!,
      bz = buffer[c + 2]! - buffer[a + 2]!;
    const nx = ay * bz - az * by,
      ny = az * bx - ax * bz,
      nz = ax * by - ay * bx;

    for (let k = i; k < i + 3; k++) {
      const n = indices[k]! * stride + 3;
      buffer[n]! += nx;
      buffer[n + 1]! += ny;
      buffer[n + 2]! += nz;
    }
  }

  for (let n = 3; n < buffer.length; n += stride) {
    const x = buffer[n]!,
      y = buffer[n + 1]!,
      z = buffer[n + 2]!;
    const length = Math.sqrt(x * x + y * y + z * z);

    if (length > 0) {
      buffer[n] = x / length;
      buffer[n + 1] = y / length;
      buffer[n + 2] = z / length;
    } else {
      buffer[n + 2] = 1;
    }
  }

  geometry.update();
};
