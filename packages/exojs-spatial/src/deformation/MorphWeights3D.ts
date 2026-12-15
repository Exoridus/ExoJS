import { Signal } from '@codexo/exojs';

import { requireValue } from '#deformation/deformationData';
import { dispatchResourceSignal } from '#resourceSignals';

/** Per-node morph state, shared only by the primitives of that node. Weights may be negative or greater than one. */
export class MorphWeights3D {
  /** Read-only by contract. Use set or setValues so rendering and bounds are invalidated together. */
  public readonly values: Float32Array;
  public readonly onChanged = new Signal();
  public readonly onDestroy = new Signal();
  private _version = 0;
  private _destroyed = false;

  public constructor(count: number, initial?: ArrayLike<number>) {
    if (!Number.isSafeInteger(count) || count < 1) {
      throw new RangeError('MorphWeights3D requires a positive target count.');
    }

    this.values = new Float32Array(count);

    if (initial !== undefined) {
      this.setValues(initial);
    }
  }

  public get count(): number {
    return this.values.length;
  }

  public get version(): number {
    return this._version;
  }

  public get destroyed(): boolean {
    return this._destroyed;
  }

  public set(index: number, value: number): this {
    this._assertAlive();

    if (!Number.isInteger(index) || index < 0 || index >= this.count || !Number.isFinite(Math.fround(value))) {
      throw new RangeError('Morph weight index must exist and its value must fit a finite GPU float.');
    }

    const stored = Math.fround(value);

    if (stored !== this.values[index]) {
      this.values[index] = stored;
      this._version++;
      dispatchResourceSignal(this.onChanged);
    }

    return this;
  }

  /** Atomically replace every weight. No notification or upload is needed when the float values are unchanged. */
  public setValues(values: ArrayLike<number>): this {
    this._assertAlive();

    if (values.length !== this.count) {
      throw new RangeError('Morph weight count must match the target count.');
    }

    let changed = false;

    for (let index = 0; index < values.length; index++) {
      const value = Math.fround(requireValue(values[index]));

      if (!Number.isFinite(value)) {
        throw new RangeError('Morph weights must fit finite GPU floats.');
      }

      changed ||= value !== this.values[index];
    }

    if (changed) {
      this.values.set(values);
      this._version++;
      dispatchResourceSignal(this.onChanged);
    }

    return this;
  }

  public destroy(): void {
    if (this._destroyed) {
      return;
    }

    this._destroyed = true;

    try {
      dispatchResourceSignal(this.onDestroy);
    } finally {
      this.onChanged.destroy();
      this.onDestroy.destroy();
    }
  }

  private _assertAlive(): void {
    if (this._destroyed) {
      throw new Error('Cannot update destroyed morph weights.');
    }
  }
}
