import type { BoneInherit } from './SkeletonDefinition';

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

const basis = new Float64Array(4);

/**
 * Write the 2x2 basis `[a, b, c, d]` through which a bone with `inherit`
 * receives the parent skeleton transform at `world[p]` (`p < 0` for a root,
 * which receives the identity) to `out[o..o+3]`. For the `noScale` modes this
 * is the parent's own basis: only the directions it maps to are inherited.
 */
export const inheritedBasis = (world: Float64Array, p: number, inherit: BoneInherit, out: Float64Array, o: number): void => {
  let a = 1;
  let b = 0;
  let c = 0;
  let d = 1;

  if (p >= 0 && inherit !== 'translation') {
    a = world[p]!;
    b = world[p + 1]!;
    c = world[p + 2]!;
    d = world[p + 3]!;

    if (inherit === 'noRotationOrReflection') {
      // The parent's stretch along its own +x axis and perpendicular to it,
      // R * diag(|x axis|, |det| / |x axis|) * R^T, which drops rotation, shear
      // and reflection. A collapsed x axis leaves the stretch along the y axis.
      const xx = a * a + c * c;

      if (xx > 1e-12) {
        const n = Math.sqrt(xx);
        const q = Math.abs(a * d - b * c) / n;
        const k = (n - q) / xx;

        b = k * a * c;
        a = q + k * a * a;
        d = q + k * c * c;
        c = b;
      } else {
        const m = Math.sqrt(b * b + d * d);
        const k = m > 0 ? 1 / m : 0;

        a = k * b * b;
        c = k * b * d;
        d = k * d * d;
        b = c;
      }
    }
  }

  out[o] = a;
  out[o + 1] = b;
  out[o + 2] = c;
  out[o + 3] = d;
};

/**
 * Write the skeleton transform of a bone to `world[o]` from its local
 * `x, y, rotation, scaleX, scaleY` at `local[l]` and its parent's skeleton
 * transform at `world[p]` (`p < 0` for a root). The origin always follows
 * the full parent transform; `inherit` selects what the basis receives.
 */
export const composeBone = (world: Float64Array, o: number, p: number, local: Float64Array, l: number, inherit: BoneInherit): void => {
  const x = local[l]!;
  const y = local[l + 1]!;
  const radians = local[l + 2]! / degrees;
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);
  const scaleX = local[l + 3]!;
  const scaleY = local[l + 4]!;
  let la = scaleX * cos;
  let lb = scaleY * sin;
  let lc = -scaleX * sin;
  let ld = scaleY * cos;

  inheritedBasis(world, p, inherit, basis, 0);
  let a = basis[0]!;
  let b = basis[1]!;
  let c = basis[2]!;
  let d = basis[3]!;

  if (inherit === 'noScale' || inherit === 'noScaleOrReflection') {
    // Rebuild orthonormal axes around the direction the parent maps the local
    // +x axis to, so no parent scale or shear remains.
    const ux = a * cos - b * sin;
    const uy = c * cos - d * sin;
    const length = Math.sqrt(ux * ux + uy * uy);
    const unit = length > 0 ? 1 / length : 0;

    ld = inherit === 'noScale' && a * d - b * c < 0 ? -scaleY : scaleY;
    a = ux * unit;
    c = uy * unit;
    b = -c;
    d = a;
    la = scaleX;
    lb = 0;
    lc = 0;
  }

  world[o] = a * la + b * lc;
  world[o + 1] = a * lb + b * ld;
  world[o + 2] = c * la + d * lc;
  world[o + 3] = c * lb + d * ld;

  if (p < 0) {
    world[o + 4] = x;
    world[o + 5] = y;
  } else {
    world[o + 4] = world[p]! * x + world[p + 1]! * y + world[p + 4]!;
    world[o + 5] = world[p + 2]! * x + world[p + 3]! * y + world[p + 5]!;
  }
};
