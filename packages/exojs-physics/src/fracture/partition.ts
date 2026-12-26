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
  if (!(Math.abs(error) <= 1e-8 * scale)) {
    throw new RangeError('Ill-conditioned fracture would change mass properties.');
  }
};

export const checkTarget = (index: number, size: number): void => {
  if (!Number.isInteger(index) || index < 0 || index >= size) {
    throw new RangeError('Invalid impact target.');
  }
};

/** Publish only after every collider has cooked. Roll back additions if registration or impulse application fails. */
export const replaceBody = <B extends { readonly attached: boolean; readonly id: number }>(
  world: { readonly bodies: readonly B[]; add(body: B): B },
  parent: B,
  bodies: B[],
  release: (body: B) => void,
  initialize: () => void,
): FragmentGroup<B> => {
  if (!world.bodies.includes(parent)) {
    throw new Error('Fracture requires a parent in this world.');
  }

  try {
    for (const b of bodies) {
      world.add(b);
    }

    initialize();
    release(parent);
  } catch (error) {
    for (const b of bodies) {
      if (b.attached) {
        release(b);
      }
    }

    throw error;
  }

  const ids = bodies.map(b => b.id);

  const cull = (remove: (body: B) => boolean): void => {
    for (let i = bodies.length - 1; i >= 0; i--) {
      const b = bodies[i]!;

      if (b.attached && b.id === ids[i] && world.bodies.includes(b)) {
        if (!remove(b)) {
          continue;
        }

        release(b);
      }

      bodies.splice(i, 1);
      ids.splice(i, 1);
    }
  };

  return { bodies, cull, destroy: () => cull(() => true) };
};
