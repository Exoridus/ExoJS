export interface CpuPhaseInterval {
  readonly name: string;
  readonly startMs: number;
  readonly endMs: number;
}

export interface CpuFrameInterval {
  readonly frame: number;
  readonly startMs: number;
  endMs: number;
  observationMs: number | null;
  readonly phases: CpuPhaseInterval[];
}

/** Diagnostic page-clock intervals. Nested phases overlap and must not be added together. */
export class FrameProfile {
  public readonly frames: CpuFrameInterval[] = [];
  private _current: CpuFrameInterval | null = null;

  public constructor(private readonly _now: () => number) {}

  public begin(frame: number, startMs = this._now()): void {
    if (this._current !== null) {
      throw new Error('CPU profiling cannot overlap application frames.');
    }

    this._current = { frame, startMs, endMs: startMs, observationMs: null, phases: [] };
  }

  public phase(name: string, startMs: number, endMs: number): void {
    if (this._current !== null) {
      this._current.phases.push({ name, startMs, endMs });
    }
  }

  /** Scene postFrame entry for native frames; excludes later reporting, stop and teardown. */
  public observe(): void {
    if (this._current !== null) {
      this._current.observationMs = this._now();
    }
  }

  public end(): void {
    if (this._current === null) {
      throw new Error('CPU profiling has no active application frame.');
    }

    this._current.endMs = this._now();
    this.frames.push(this._current);
    this._current = null;
  }
}
