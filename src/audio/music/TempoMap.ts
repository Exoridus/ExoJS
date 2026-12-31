import { finite } from '#audio/finite';
import type { Seconds } from '#core/units';

import { lastAtOrBefore, positive } from './musicalTime';

/** An authored tempo applying from beat (inclusive) to the next change. */
export interface TempoChange {
  readonly beat: number;
  readonly bpm: number;
}

/** Converts a piecewise-constant authored beat timeline, extending the end tempos in either direction. */
export class TempoMap {
  /** Immutable authored changes in quarter-note beats. */
  public readonly changes: readonly TempoChange[];
  private readonly _segments: Array<{ beat: number; time: number; period: number }> = [];

  public constructor(changes: readonly TempoChange[]) {
    if (changes[0]?.beat !== 0) {
      throw new RangeError('The first tempo change must start at beat zero.');
    }

    for (const { beat, bpm } of changes) {
      finite(beat, 'Change beat');
      const period = positive(60 / positive(bpm, 'Tempo'), 'Beat period');
      const previous = this._segments.at(-1);

      if (previous && beat <= previous.beat) {
        throw new RangeError('Tempo changes must have strictly increasing beats.');
      }

      const time = previous ? finite(previous.time + (beat - previous.beat) * previous.period, 'Change time') : 0;

      if (previous && time <= previous.time) {
        throw new RangeError('Tempo changes must have distinguishable times.');
      }

      this._segments.push({ beat, time, period });
    }

    this.changes = Object.freeze(changes.map(change => Object.freeze({ ...change })));
  }

  /** Quarter notes per minute at an authored position. */
  public tempoAt(beat: number): number {
    const segment = this._segments[Math.max(0, lastAtOrBefore(this._segments, 'beat', finite(beat, 'Beat')))]!;

    return 60 / segment.period;
  }

  /** Converts authored beats to seconds from chart zero. */
  public beatToTime(beat: number): Seconds {
    const segment = this._segments[Math.max(0, lastAtOrBefore(this._segments, 'beat', finite(beat, 'Beat')))]!;

    return finite(segment.time + (beat - segment.beat) * segment.period, 'Chart time') as Seconds;
  }

  /** Converts seconds from chart zero to authored beats. */
  public timeToBeat(time: Seconds): number {
    const segment = this._segments[Math.max(0, lastAtOrBefore(this._segments, 'time', finite(time, 'Chart time')))]!;

    return finite(segment.beat + (time - segment.time) / segment.period, 'Beat');
  }

  /** Rounds to the nearest multiple of step in beats; ties go toward the later beat. */
  public quantizeBeat(beat: number, step = 1): number {
    const position = finite(beat, 'Beat') / positive(step, 'Beat subdivision');
    const earlier = Math.floor(position);
    // Decimal half-beats can land just below a midpoint. Bound the allowance even at very large grid indices.
    const rounding = Math.min(Number.EPSILON * Math.abs(position), 1e-12);
    const index = Math.abs(position - earlier - 0.5) <= rounding ? earlier + 1 : Math.round(position);

    return finite(index * step, 'Quantized beat') || 0;
  }
}
