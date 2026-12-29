import type { BoneInherit } from './SkeletonDefinition';

/**
 * Affine transforms are stored as six numbers `[a, b, c, d, tx, ty]` at an
 * offset, mapping `(x, y)` to `(a x + b y + tx, c x + d y + ty)` - the layout
 * of the engine's own {@link Matrix} - with rotations in degrees that turn
 * counter-clockwise on screen, like {@link SceneNode.rotation}.
 */
export const degrees = 180 / Math.PI;

/** Write the local transform of `x, y, rotation, scale`. */
export const writeLocal = (out: Float64Array, x: number, y: number, rotation: number, scaleX: number, scaleY: number): void => {
  // Use the output as scratch for the same local pose layout as composeBone.
  out[2] = rotation;
  out[3] = scaleX;
  out[4] = scaleY;
  inheritedBasis(out, -1, 'all', out, 0, out);
  out[4] = x;
  out[5] = y;
};

/** `out[0] = parent[p] * local[l]`; `out` must not alias either input slot. */
export const multiply = (out: Float64Array, parent: Float64Array, p: number, local: Float64Array, l: number): void => {
  multiplyBasis(out, 0, parent, p, local[l]!, local[l + 1]!, local[l + 2]!, local[l + 3]!);
  apply(parent, p, local[l + 4]!, local[l + 5]!, out, 4);
};

const multiplyBasis = (out: Float64Array, o: number, parent: Float64Array, p: number, a: number, b: number, c: number, d: number): void => {
  out[o] = parent[p]! * a + parent[p + 1]! * c;
  out[o + 1] = parent[p]! * b + parent[p + 1]! * d;
  out[o + 2] = parent[p + 2]! * a + parent[p + 3]! * c;
  out[o + 3] = parent[p + 2]! * b + parent[p + 3]! * d;
};

/** Map a point through the transform at `o` into `out[0..1]`. */
export const apply = (m: Float64Array, o: number, x: number, y: number, out: Float64Array, offset = 0): void => {
  out[offset] = m[o]! * x + m[o + 1]! * y + m[o + 4]!;
  out[offset + 1] = m[o + 2]! * x + m[o + 3]! * y + m[o + 5]!;
};

// Allow for accumulated roundoff from rotating, stretching and composing
// the two columns. Scale both rank tests relative to the frame itself.
const rankTolerance = 32 * Number.EPSILON;
const cleanDirection = (value: number): number => (Math.abs(value) <= rankTolerance ? 0 : value);

/** Remove translation before mapping a point into the bone frame. */
export const applyInverse = (m: Float64Array, o: number, x: number, y: number, out: Float64Array, inherit?: BoneInherit): void => {
  out[0] = x - m[o + 4]!;
  out[1] = y - m[o + 5]!;
  applyInverseLinear(m, o, out, inherit, true);
};

/** Invert in place so non-inlined IK calls never box direction components. */
export const applyInverseLinear = (m: Float64Array, o: number, out: Float64Array, inherit?: BoneInherit, point = false): void => {
  const x = out[0]!;
  const y = out[1]!;
  const a = m[o]!;
  const b = m[o + 1]!;
  const c = m[o + 2]!;
  const d = m[o + 3]!;
  const det = a * d - b * c;

  if (inherit === 'noRotationOrReflection') {
    // Roundoff can leave a nonzero determinant for a rotated rank-one frame.
    // Its minimum-norm inverse is the transpose divided by the squared Frobenius norm.
    const norm = a * a + b * b + c * c + d * d;

    if (Math.abs(det) <= rankTolerance * norm) {
      const u = a * x + c * y;
      const v = b * x + d * y;
      // A perpendicular target has no reachable direction for IK.
      const factor = u * u + v * v > rankTolerance * rankTolerance * norm * (x * x + y * y) ? 1 / norm : 0;

      out[0] = u * factor;
      out[1] = v * factor;

      return;
    }
  }

  if (det === 0) {
    if (point) {
      out[0] = out[1] = 0;
    }

    return;
  }

  out[0] = (d * x - b * y) / det;
  out[1] = (a * y - c * x) / det;
};

/** Rotation in degrees of the transform's local +x axis. */
export const rotationOf = (m: Float64Array, o: number): number => Math.atan2(-m[o + 2]!, m[o]!) * degrees;

/** Signed difference `to - from` in degrees, wrapped into [-180, 180). */
export const shortestArc = (from: number, to: number): number => ((((to - from) % 360) + 540) % 360) - 180;

/**
 * Write the 2x2 basis `[a, b, c, d]` through which a bone with `inherit`
 * receives the parent skeleton transform at `world[p]` (`p < 0` for a root,
 * which receives the identity) to `out[o..o+3]`. Supply a local rotation and
 * scales to compose a pose. Without a local pose, constraints need the raw
 * parent basis for the noScale modes to map directions before normalization.
 */
export const inheritedBasis = (
  world: Float64Array,
  p: number,
  inherit: BoneInherit,
  out: Float64Array,
  o = 0,
  local?: Float64Array,
  l = 0,
): void => {
  const radians = local ? local[l + 2]! / degrees : 0;
  const scaleX = local ? local[l + 3]! : 1;
  const scaleY = local ? local[l + 4]! : 1;
  const cos = cleanDirection(Math.cos(radians));
  const sin = cleanDirection(Math.sin(radians));

  let a = cos;
  let b = sin;
  let c = -sin;
  let d = cos;

  if (p >= 0 && inherit !== 'translation') {
    a = world[p]!;
    b = world[p + 1]!;
    c = world[p + 2]!;
    d = world[p + 3]!;

    if (inherit === 'noRotationOrReflection') {
      // The parent's stretch along its own +x axis and perpendicular to it,
      // R * diag(|x axis|, |det| / |x axis|) * R^T, which drops rotation, shear
      // and reflection. A collapsed x axis leaves the stretch along the y axis.
      let length = Math.hypot(a, c);
      const m = Math.hypot(b, d);

      if (length <= rankTolerance * m) {
        a = b;
        c = d;

        length = m;
      }

      const u = a / (length || 1);
      const v = c / (length || 1);
      let q = Math.abs(u * d - v * b);

      if (q <= rankTolerance * m) {
        q = 0;
      }

      // Project the unscaled axes first. A cancelled direction must stay zero
      // even when a later local scale would amplify its roundoff.
      const x = cleanDirection(u * cos - v * sin);
      const y = cleanDirection(u * sin + v * cos);
      b = a * y - q * v * x;
      d = c * y + q * u * x;
      a = a * x + q * v * y;
      c = c * x - q * u * y;
    } else if (local && (inherit === 'noScale' || inherit === 'noScaleOrReflection')) {
      const sign = inherit === 'noScale' && a * d - b * c < 0 ? -1 : 1;
      a = a * cos - b * sin;
      c = c * cos - d * sin;
      const length = Math.hypot(a, c) || 1;
      a /= length;
      c /= length;
      b = -c * sign;
      d = a * sign;
    } else {
      multiplyBasis(out, o, world, p, scaleX * cos, scaleY * sin, -scaleX * sin, scaleY * cos);

      return;
    }
  }

  out[o] = a * scaleX;
  out[o + 1] = b * scaleY;
  out[o + 2] = c * scaleX;
  out[o + 3] = d * scaleY;
};

/**
 * Write the skeleton transform of a bone to `world[o]` from its local
 * `x, y, rotation, scaleX, scaleY` at `local[l]` and its parent's skeleton
 * transform at `world[p]` (`p < 0` for a root). The origin always follows
 * the full parent transform; `inherit` selects what the basis receives.
 */
export const composeBone = (world: Float64Array, o: number, p: number, local: Float64Array, l: number, inherit: BoneInherit): void => {
  inheritedBasis(world, p, inherit, world, o, local, l);

  if (p < 0) {
    world[o + 4] = local[l]!;
    world[o + 5] = local[l + 1]!;
  } else {
    apply(world, p, local[l]!, local[l + 1]!, world, o + 4);
  }
};
