/** Cuts use the intact collider's local frame. By default a plane splits every cell it crosses. */
export interface FractureCut<P> {
  readonly point: Readonly<P>;
  readonly normal: Readonly<P>;
  /** Restrict to a cell in the current partition. The negative side precedes the positive side. */
  readonly fragment?: number;
}

/** External world-space impulse delivered once, after inheriting the rigid velocity field. */
export interface FractureImpact<P> {
  readonly fragment: number;
  readonly impulse: Readonly<P>;
  readonly point: Readonly<P>;
}

/** Groups the bodies produced by a fracture so callers can work with the resulting pieces together. */
export interface FragmentGroup<B> {
  /** Live bodies in asset order, compacted after culling. */
  readonly bodies: readonly B[];
  /** Release matching bodies, including sleeping ones. Detached bodies leave the group without being destroyed. */
  cull(remove: (body: B) => boolean): void;
  /** Release all remaining bodies. Visuals are owned by the caller. */
  destroy(): void;
}

export const partition = <T, P>(
  root: T,
  cuts: ReadonlyArray<FractureCut<P>>,
  limit: number,
  split: (cell: T, cut: FractureCut<P>) => readonly [T, T] | null,
): readonly T[] => {
  if (!Number.isInteger(limit) || limit < 2 || limit > 128 || cuts.length === 0 || cuts.length > 64) {
    throw new RangeError('Expected 1 to 64 cuts and a fragment budget of 2 to 128.');
  }

  let cells = [root];

  for (const cut of cuts) {
    const target = cut.fragment;

    if (target !== undefined && (!Number.isInteger(target) || target < 0 || target >= cells.length)) {
      throw new RangeError('Invalid cut target.');
    }

    const next: T[] = [];

    for (const [index, cell] of cells.entries()) {
      const pair = target === undefined || target === index ? split(cell, cut) : null;

      if (pair) {
        next.push(...pair);
      } else {
        next.push(cell);
      }

      if (next.length > limit) {
        throw new RangeError('Fracture exceeds the fragment budget.');
      }
    }

    cells = next;
  }

  if (cells.length < 2) {
    throw new RangeError('No cut crossed the solid.');
  }

  return Object.freeze(cells);
};

export const component = (value: number): number => {
  if (!Number.isFinite(value) || Math.abs(value) > 1e12) {
    throw new RangeError('Invalid fracture coordinate or velocity.');
  }

  return value;
};

export const checkResidual = (error: number, scale: number): void => {
  if (!Number.isFinite(scale) || !(Math.abs(error) <= 1e-8 * scale)) {
    throw new RangeError('Ill-conditioned fracture exceeds the conservation tolerance.');
  }
};

// FastTwoSum on a and -b, with the larger magnitude first. The exact
// difference is (a - b) + this remainder, even if a large impact hides b.
const differenceTail = (a: number, b: number): number => {
  const d = a - b;

  return Math.abs(a) >= Math.abs(b) ? a - d - b : a - (d + b);
};

// Dekker split for binary64. A rounded mass * offset can cancel its
// neighbor exactly while their remainders carry significant momentum.
const highPart = (value: number): number => {
  const split = (2 ** 27 + 1) * value;

  return split - (split - value);
};

// Low part of sum + weight * (value - origin). Keep it separate until the
// larger terms in the first moment or impact momentum have cancelled.
export const weightedTail = (sum: number, weight: number, value: number, origin: number): number => {
  const offset = value - origin;
  const product = weight * offset;
  // Move 28 exponent bits to the offset if splitting a large weight would overflow.
  const scale = Math.abs(weight) > 2 ** 996 ? 2 ** 28 : 1;
  const a = weight / scale,
    b = offset * scale;
  const ah = highPart(a),
    al = a - ah;
  const bh = highPart(b),
    bl = b - bh;
  const productTail = ah * bh - product + al * bh + ah * bl + al * bl;

  return weight * differenceTail(value, origin) + productTail + differenceTail(sum, -product);
};

// Low part of (position - origin) x momentum, including the subtraction
// of the two products. Apply after the orbital and spin terms cancel.
export const crossTail = (x: number, y: number, ox: number, oy: number, px: number, py: number): number =>
  weightedTail(-(y - oy) * px, py, x, ox) - weightedTail(0, px, y, oy);

// Translation and radial impacts can produce near-zero torque by cancellation.
// Bound the roundoff allowance by the operands and the resulting spin.
export const checkWorldAngular = (error: number, scale: number, inertia: number, cancellationScale: number): void => {
  const roundoff = Number.isFinite(cancellationScale) && Math.abs(error) <= 1e-12 * cancellationScale;
  checkResidual(error, scale === 0 || roundoff ? Math.max(scale, inertia) : scale);
};

export const checkResponse = (value: number, inverse: number): void => {
  if (!(value > 0 && inverse > 0 && Number.isFinite(value) && Number.isFinite(inverse))) {
    throw new RangeError('Fragment mass and inertia must have finite positive inverses.');
  }
};

export const checkTarget = (index: number, size: number): void => {
  if (!Number.isInteger(index) || index < 0 || index >= size) {
    throw new RangeError('Invalid impact target.');
  }
};

/** Publish fully validated fragments. Roll back additions if registration fails. */
export const replaceBody = <B extends { readonly attached: boolean; readonly id: number }>(
  world: { readonly bodies: readonly B[]; add(body: B): B },
  parent: B,
  bodies: B[],
  release: (body: B) => void,
): FragmentGroup<B> => {
  if (!world.bodies.includes(parent)) {
    throw new Error('Fracture requires a parent in this world.');
  }

  try {
    for (const b of bodies) {
      world.add(b);
    }

    release(parent);
  } catch (error) {
    for (const b of bodies) {
      if (b.attached) {
        release(b);
      }
    }

    throw error;
  }

  // Map iteration skips entries deleted by a nested cull, even when the public array shifts.
  const registrations = new Map<B, number>();

  for (let i = bodies.length - 1; i >= 0; i--) {
    const body = bodies[i]!;
    registrations.set(body, body.id);
  }

  const owned = (body: B, id: number): boolean => body.attached && body.id === id && world.bodies.includes(body);

  const forget = (body: B): void => {
    if (registrations.delete(body)) {
      bodies.splice(bodies.indexOf(body), 1);
    }
  };

  const cull = (remove: (body: B) => boolean): void => {
    try {
      for (const [body, id] of registrations) {
        const selected = owned(body, id) && remove(body);

        if (!registrations.has(body)) {
          continue;
        }

        // A predicate may transfer the body, even to a world that assigns the same id.
        if (owned(body, id)) {
          if (!selected) {
            continue;
          }

          release(body);
        }

        forget(body);
      }
    } finally {
      // A later predicate can detach an earlier survivor, even when it throws.
      for (const [body, id] of registrations) {
        if (!owned(body, id)) {
          forget(body);
        }
      }
    }
  };

  return { bodies, cull, destroy: () => cull(() => true) };
};
