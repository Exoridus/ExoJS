import type { Seconds } from '@codexo/exojs';
import type { RenderBackend } from '@codexo/exojs/renderer-sdk';

/** Minimal shared scheduling surface, independent of a native node's dimension. */
export interface ScheduledEffect {
  readonly _runId: number;
  update(delta: Seconds): unknown;
  execute(backend: RenderBackend): void;
  stop(): unknown;
  cancel(): void;
  destroy(): void;
}

/** Reentrant dispatch and bounded membership shared by optional 2D and 3D effect systems. */
export class EffectScheduler<I extends ScheduledEffect> {
  private readonly _instances = new Set<I>();
  private readonly _snapshot: I[] = [];
  private readonly _runs: number[] = [];
  private _updating = false;
  private _executing = false;
  private readonly _executionSnapshot: I[] = [];
  private readonly _executionRuns: number[] = [];

  public get size(): number {
    return this._instances.size;
  }

  public add(instance: I): void {
    this._instances.add(instance);
  }

  public delete(instance: I): void {
    this._instances.delete(instance);
  }

  public update(delta: Seconds): void {
    if (this._updating) {
      return;
    }

    this._updating = true;

    try {
      for (const instance of this._instances) {
        this._snapshot.push(instance);
        this._runs.push(instance._runId);
      }

      for (let index = 0; index < this._snapshot.length; index++) {
        const instance = this._snapshot[index];

        if (instance !== undefined && this._instances.has(instance) && instance._runId === this._runs[index]) {
          instance.update(delta);
        }
      }
    } finally {
      this._snapshot.length = 0;
      this._runs.length = 0;
      this._updating = false;
    }
  }

  public execute(backend: RenderBackend): void {
    if (this._executing) {
      return;
    }

    this._executing = true;

    for (const instance of this._instances) {
      this._executionSnapshot.push(instance);
      this._executionRuns.push(instance._runId);
    }

    try {
      for (let index = 0; index < this._executionSnapshot.length; index++) {
        const instance = this._executionSnapshot[index];

        if (instance !== undefined && this._instances.has(instance) && instance._runId === this._executionRuns[index]) {
          instance.execute(backend);
        }
      }
    } finally {
      this._executionSnapshot.length = 0;
      this._executionRuns.length = 0;
      this._executing = false;
    }
  }

  public stopAll(): void {
    for (const instance of [...this._instances]) {
      instance.stop();
    }
  }

  public cancelAll(): void {
    for (const instance of [...this._instances]) {
      instance.cancel();
    }
  }

  public destroy(): void {
    const errors: unknown[] = [];

    try {
      for (const instance of [...this._instances]) {
        try {
          instance.destroy();
        } catch (error) {
          errors.push(error);
        }
      }
    } finally {
      this._instances.clear();
    }

    if (errors.length > 0) {
      throw errors.length === 1 ? errors[0] : new AggregateError(errors, 'Visual effect system teardown failed.');
    }
  }
}
