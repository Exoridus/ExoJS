import { finite } from '#audio/finite';

import { lastAtOrBefore } from './musicalTime';

/** An authoritative notated time signature starting a new bar at a quarter-note position. */
export interface TimeSignatureChange {
  readonly beat: number;
  readonly numerator: number;
  readonly denominator: number;
}

/** Zero-based bar and notated beat. A fractional beat denotes a subdivision. */
export interface MusicalPosition {
  readonly bar: number;
  readonly beat: number;
}

export interface MusicalBarPosition extends MusicalPosition {
  readonly barStart: number;
  readonly numerator: number;
  readonly denominator: number;
  readonly phase: number;
}

interface Segment extends TimeSignatureChange {
  readonly bar: number;
  readonly span: number;
}

/** Converts notated bars to quarter-note beats. Every change explicitly begins a new bar. */
export class TimeSignatureMap {
  public readonly changes: readonly TimeSignatureChange[];
  private readonly _segments: readonly Segment[];

  public constructor(changes: readonly TimeSignatureChange[] = [{ beat: 0, numerator: 4, denominator: 4 }]) {
    if (changes[0]?.beat !== 0) {
      throw new RangeError('The first time signature must start at beat zero.');
    }

    const segments: Segment[] = [];

    for (const change of changes) {
      const { beat, numerator, denominator } = change;
      const previous = segments.at(-1);

      if (!Number.isFinite(beat) || beat < 0 || (previous && beat <= previous.beat)) {
        throw new RangeError('Time signature changes require strictly increasing nonnegative beats.');
      }

      if (
        !Number.isInteger(numerator) ||
        numerator < 1 ||
        numerator > 64 ||
        !Number.isInteger(denominator) ||
        denominator < 1 ||
        denominator > 128 ||
        (denominator & (denominator - 1)) !== 0
      ) {
        throw new RangeError('Time signatures require a numerator in [1, 64] and a power-of-two denominator in [1, 128].');
      }

      const elapsed = previous ? (beat - previous.beat) / previous.span : 0;
      // A deliberately incomplete bar counts as a bar; a floating-point boundary does not create an extra one.
      const bars = Math.ceil(elapsed - Math.min(1e-10, Number.EPSILON * Math.max(1, Math.abs(elapsed)) * 4));
      segments.push({ ...change, bar: previous ? previous.bar + bars : 0, span: (numerator * 4) / denominator });
    }

    this.changes = Object.freeze(changes.map(change => Object.freeze({ ...change })));
    this._segments = segments;
  }

  public beatToPosition(beat: number): MusicalBarPosition {
    const segment = this._segment(beat);
    const relative = (beat - segment.beat) / segment.span;
    const barOffset = Math.floor(relative);
    const barStart = segment.beat + barOffset * segment.span;
    const within = beat - barStart;

    return {
      bar: segment.bar + barOffset,
      beat: (within * segment.denominator) / 4,
      barStart,
      numerator: segment.numerator,
      denominator: segment.denominator,
      phase: within / segment.span,
    };
  }

  public positionToBeat({ bar, beat }: MusicalPosition): number {
    if (!Number.isSafeInteger(bar) || bar < 0 || !Number.isFinite(beat) || beat < 0) {
      throw new RangeError('Musical positions require a nonnegative integer bar and nonnegative notated beat.');
    }

    const index = Math.max(0, lastAtOrBefore(this._segments, 'bar', bar));
    const segment = this._segments[index]!;
    const result = segment.beat + (bar - segment.bar) * segment.span + (beat * 4) / segment.denominator;
    const next = this._segments[index + 1];

    if (beat >= segment.numerator || (next && result >= next.beat)) {
      throw new RangeError('The notated beat lies outside this bar.');
    }

    return finite(result, 'Quarter-note position');
  }

  /** The next bar boundary at or after beat; strictlyAfter excludes the current boundary. */
  public nextBar(beat: number, strictlyAfter = false): number {
    const segment = this._segment(beat);
    const position = (beat - segment.beat) / segment.span;
    const rounded = Math.round(position);
    const exact = Math.abs(position - rounded) <= 1e-10;
    const count = exact ? rounded + (strictlyAfter ? 1 : 0) : Math.ceil(position);
    const next = this._segments[Math.max(0, lastAtOrBefore(this._segments, 'beat', beat)) + 1];
    const boundary = segment.beat + count * segment.span;

    return next && next.beat < boundary ? next.beat : boundary;
  }

  /** Allocation-free bar phase in [0, 1), separate from a perceived rhythmic pulse. */
  public phaseAt(beat: number): number {
    const segment = this._segment(beat);
    const relative = (beat - segment.beat) / segment.span;

    return relative - Math.floor(relative);
  }

  public barAt(beat: number): number {
    const segment = this._segment(beat);

    return segment.bar + Math.floor((beat - segment.beat) / segment.span);
  }

  private _segment(beat: number): Segment {
    return this._segments[Math.max(0, lastAtOrBefore(this._segments, 'beat', finite(beat, 'Beat')))]!;
  }
}
