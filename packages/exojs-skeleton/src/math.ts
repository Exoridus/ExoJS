/**
 * Affine transforms are stored as six numbers `[a, b, c, d, tx, ty]` at an
 * offset, mapping `(x, y)` to `(a x + b y + tx, c x + d y + ty)` - the layout
 * of the engine's own {@link Matrix} - with rotations in degrees that turn
 * counter-clockwise on screen, like {@link SceneNode.rotation}.
 */
export const degrees = 180 / Math.PI;

/** Write the local transform of `x, y, rotation, scale` at `o`. */
export const writeLocal = (out: Float64Array, o: number, x: number, y: number, rotation: number, scaleX: number, scaleY: number): void => {
  const radians = rotation / degrees;
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);

  out[o] = scaleX * cos;
  out[o + 1] = scaleY * sin;
  out[o + 2] = -scaleX * sin;
  out[o + 3] = scaleY * cos;
  out[o + 4] = x;
  out[o + 5] = y;
};

/** `out[o] = parent[p] * local[l]`; `out` must not alias either input slot. */
export const multiply = (out: Float64Array, o: number, parent: Float64Array, p: number, local: Float64Array, l: number): void => {
  const pa = parent[p]!;
  const pb = parent[p + 1]!;
  const pc = parent[p + 2]!;
  const pd = parent[p + 3]!;
  const la = local[l]!;
  const lb = local[l + 1]!;
  const lc = local[l + 2]!;
  const ld = local[l + 3]!;
  const lx = local[l + 4]!;
  const ly = local[l + 5]!;

  out[o] = pa * la + pb * lc;
  out[o + 1] = pa * lb + pb * ld;
  out[o + 2] = pc * la + pd * lc;
  out[o + 3] = pc * lb + pd * ld;
  out[o + 4] = pa * lx + pb * ly + parent[p + 4]!;
  out[o + 5] = pc * lx + pd * ly + parent[p + 5]!;
};

/** Map a point through the transform at `o` into `out[0..1]`. */
export const apply = (m: Float64Array, o: number, x: number, y: number, out: Float64Array, offset = 0): void => {
  out[offset] = m[o]! * x + m[o + 1]! * y + m[o + 4]!;
  out[offset + 1] = m[o + 2]! * x + m[o + 3]! * y + m[o + 5]!;
};

/** Map a point through the inverse of the transform at `o`; a degenerate transform maps to its origin. */
export const applyInverse = (m: Float64Array, o: number, x: number, y: number, out: Float64Array, offset = 0): void => {
  const a = m[o]!;
  const b = m[o + 1]!;
  const c = m[o + 2]!;
  const d = m[o + 3]!;
  const det = a * d - b * c;
  const dx = x - m[o + 4]!;
  const dy = y - m[o + 5]!;

  if (det === 0) {
    out[offset] = 0;
    out[offset + 1] = 0;

    return;
  }

  out[offset] = (d * dx - b * dy) / det;
  out[offset + 1] = (a * dy - c * dx) / det;
};

/** Map a direction (no translation) through the inverse of the 2x2 part at `o`. */
export const applyInverseLinear = (m: Float64Array, o: number, x: number, y: number, out: Float64Array, offset = 0): void => {
  const a = m[o]!;
  const b = m[o + 1]!;
  const c = m[o + 2]!;
  const d = m[o + 3]!;
  const det = a * d - b * c;

  if (det === 0) {
    out[offset] = x;
    out[offset + 1] = y;

    return;
  }

  out[offset] = (d * x - b * y) / det;
  out[offset + 1] = (a * y - c * x) / det;
};

/** Rotation in degrees of the transform's local +x axis. */
export const rotationOf = (m: Float64Array, o: number): number => Math.atan2(-m[o + 2]!, m[o]!) * degrees;

/** Signed difference `to - from` in degrees, wrapped into [-180, 180). */
export const shortestArc = (from: number, to: number): number => {
  const delta = (((to - from) % 360) + 540) % 360;

  return delta - 180;
};
