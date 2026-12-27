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
  const radians = rotation / degrees;
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);

  out[0] = scaleX * cos;
  out[1] = scaleY * sin;
  out[2] = -scaleX * sin;
  out[3] = scaleY * cos;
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

/** Remove translation before mapping a point into the bone frame. */
export const applyInverse = (m: Float64Array, o: number, x: number, y: number, out: Float64Array, inherit?: BoneInherit): void => {
  applyInverseLinear(m, o, x - m[o + 4]!, y - m[o + 5]!, out, 0, inherit, true);
};

/** Invert the basis for both constraint directions and bind offsets. */
export const applyInverseLinear = (
  m: Float64Array,
  o: number,
  x: number,
  y: number,
  out: Float64Array,
  offset = 0,
  inherit?: BoneInherit,
  point = false,
): void => {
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
      const factor = Math.hypot(u, v) > rankTolerance * Math.sqrt(norm * (x * x + y * y)) ? 1 / norm : 0;

      out[offset] = u * factor;
      out[offset + 1] = v * factor;

      return;
    }
  }

  if (det === 0) {
    out[offset] = point ? 0 : x;
    out[offset + 1] = point ? 0 : y;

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
 * which receives the identity) to `out[0..3]`. For the `noScale` modes this
 * is the parent's own basis: only the directions it maps to are inherited.
 */
export const inheritedBasis = (world: Float64Array, p: number, inherit: BoneInherit, out: Float64Array): void => {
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
      const n = Math.hypot(a, c);
      const m = Math.hypot(b, d);
      // A quarter turn under a singular ancestor can leave cos(pi/2) residue.
      const useX = n > rankTolerance * m;
      const length = useX ? n : m;
      const u = (useX ? a : b) / (length || 1);
      const v = (useX ? c : d) / (length || 1);
      const q = useX ? Math.abs(u * d - v * b) : 0;

      a = length * u * u + q * v * v;
      b = (length - q) * u * v;
      c = b;
      d = length * v * v + q * u * u;
    }
  }

  out[0] = a;
  out[1] = b;
  out[2] = c;
  out[3] = d;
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

  inheritedBasis(world, p, inherit, basis);

  if (inherit === 'noScale' || inherit === 'noScaleOrReflection') {
    // Rebuild orthonormal axes around the direction of local +x.
    const ux = basis[0]! * cos - basis[1]! * sin;
    const uy = basis[2]! * cos - basis[3]! * sin;
    const length = Math.sqrt(ux * ux + uy * uy);
    const unit = length > 0 ? 1 / length : 0;
    const reflected = inherit === 'noScale' && basis[0]! * basis[3]! - basis[1]! * basis[2]! < 0;
    const sy = reflected ? -scaleY : scaleY;

    world[o] = ux * unit * scaleX;
    world[o + 1] = -uy * unit * sy;
    world[o + 2] = uy * unit * scaleX;
    world[o + 3] = ux * unit * sy;
  } else {
    multiplyBasis(world, o, basis, 0, scaleX * cos, scaleY * sin, -scaleX * sin, scaleY * cos);
  }

  if (p < 0) {
    world[o + 4] = x;
    world[o + 5] = y;
  } else {
    apply(world, p, x, y, world, o + 4);
  }
};
