import { Matrix4 } from '@codexo/exojs/math';
import { Sphere3 } from '@codexo/exojs/math';

import type { Camera3D } from './Camera3D';

const viewWorld = /* @__PURE__ */ new Matrix4();
const sphere = /* @__PURE__ */ new Sphere3();

/** Keep one selector per view and rigid object. Level zero is the original mesh. */
export class GeometryLod {
  private readonly _errors: readonly number[];
  private _level = 0;
  private _pixelError = 0;

  /** Supply nondecreasing local error estimates and an origin-centered radius enclosing every level. */
  public constructor(
    errors: readonly number[],
    private readonly _radius: number,
  ) {
    if (errors[0] !== 0 || !Number.isFinite(_radius) || _radius < 0) {
      throw new RangeError('Expected a zero-error base and finite bounding radius.');
    }

    let previous = 0;

    for (const error of errors) {
      if (!Number.isFinite(error) || error < previous) {
        throw new RangeError('LOD errors must be finite and nondecreasing.');
      }

      previous = error;
    }

    this._errors = [...errors];
  }

  /** Projected estimate for the most recent selection, in viewport pixels. */
  public get pixelError(): number {
    return this._pixelError;
  }

  /** Use the current camera aspect and matching viewport height. Coarsening requires 20% headroom. */
  public select(camera: Camera3D, world: Matrix4, height: number, maxPixels: number): number {
    if (!(height > 0 && maxPixels > 0 && Number.isFinite(height) && Number.isFinite(maxPixels))) {
      throw new RangeError('Expected positive finite viewport height and pixel tolerance.');
    }

    viewWorld.multiplyMatrices(camera.sync().viewMatrix, world);

    sphere.center.set(0, 0, 0);
    sphere.radius = 1;
    sphere.applyMatrix4(viewWorld);
    const scale = sphere.radius;
    const radius = scale * this._radius;
    const depth = -sphere.center.z - radius;
    let factor = height * 0.5 * (camera.projectionMatrix.elements[5] ?? Infinity) * scale;

    // Pixel error alone cannot prevent oscillation at the near plane, especially in orthographic views.
    const clearance = this._level === 0 ? Math.max(0.2 * Math.abs(camera.near), 0.001 * radius) : 0;

    if (depth <= camera.near + clearance) {
      this._pixelError = 0;
      this._level = 0;

      return 0;
    }

    if (camera.projection === 'perspective') {
      // Bound the projection Jacobian over the entire sphere, including off-axis displacement along Z.
      const lateral = Math.hypot(sphere.center.x, sphere.center.y) + radius;
      factor *= Math.hypot(1, lateral / depth) / depth;
    }

    let next = 0;
    let pixels = 0;

    for (let i = 1; i < this._errors.length; i++) {
      const estimate = factor * (this._errors[i] ?? Infinity);

      if (!(estimate <= maxPixels * (i > this._level ? 0.8 : 1))) {
        break;
      }

      next = i;
      pixels = estimate;
    }

    this._level = next;
    this._pixelError = pixels;

    return next;
  }
}
