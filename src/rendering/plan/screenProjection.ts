import type { RenderBackend } from '#rendering/RenderBackend';

/** World vectors to enclosing logical-screen vectors; translation does not affect widths. @internal */
export interface ScreenProjection {
  a: number;
  b: number;
  c: number;
  d: number;
}

const inheritedProjections = new WeakMap<RenderBackend, Readonly<ScreenProjection>>();

/** Only engine-owned nested mask renders inherit this metric. Explicit user targets remain independent. @internal */
export const inheritedScreenProjection = (backend: RenderBackend): Readonly<ScreenProjection> | undefined =>
  inheritedProjections.get(backend);

/** Swap a synchronous subrender's context; the caller restores the returned value in finally. @internal */
export const swapScreenProjection = (
  backend: RenderBackend,
  projection: Readonly<ScreenProjection> | undefined,
): Readonly<ScreenProjection> | undefined => {
  const previous = inheritedProjections.get(backend);

  if (projection === undefined) {
    inheritedProjections.delete(backend);
  } else {
    inheritedProjections.set(backend, projection);
  }

  return previous;
};
