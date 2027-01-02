import { finite } from '#audio/finite';
import type { Seconds } from '#core/units';

import type { MelodyReference } from './MelodyReference';
import { lastAtOrBefore, positive } from './musicalTime';

/** A pitch estimate at its analysis time (the detector window center), on one monotonically increasing clock. */
export interface MelodyObservation {
  readonly audioTime: number;
  readonly voiced: boolean;
  readonly midi: number | null;
  readonly epoch?: number;
  readonly sequence?: number;
}

/** Aligns pitch observations to a reference start time and sets the tolerated timing gaps and pitch error in cents. */
export interface MelodyMatcherOptions {
  /** Observation clock time of chart zero, before latency compensation. Defaults to zero. */
  referenceStartAudioTime?: number;
  /** Observed minus reference time. Subtracted once after removing the chart origin. */
  offsetSeconds?: Seconds;
  /** Discard entire intervals longer than this, default 0.1 seconds. */
  maxGapSeconds?: Seconds;
  /** Maximum absolute pitch error for a correct voiced interval. Defaults to 50. */
  toleranceCents?: number;
  /** Compare pitches modulo octaves. Defaults to false. */
  octaveTolerant?: boolean;
  /** Add this interval to reference pitches before comparing. Defaults to zero. */
  transposeSemitones?: number;
  /** Maximum distance to associate an observed pitch transition with a note edge. Defaults to 0.15 seconds. */
  timingWindowSeconds?: Seconds;
}

/** Accumulated evidence for a single authored interval. Durations use seconds. */
export interface MelodyMatchResult {
  readonly observedSeconds: Seconds;
  readonly correctSeconds: Seconds;
  readonly voicedSeconds: Seconds;
  /** Duration-weighted, after the configured transposition and octave policy; null without voiced note coverage. */
  readonly meanAbsoluteErrorCents: number | null;
  /** Closest associated transition minus the authored edge time; null without evidence. */
  readonly onsetErrorSeconds: Seconds | null;
  readonly releaseErrorSeconds: Seconds | null;
}

type Accumulator = { -readonly [K in keyof MelodyMatchResult]: MelodyMatchResult[K] };

const emptyResult = (): Accumulator => ({
  observedSeconds: 0 as Seconds,
  correctSeconds: 0 as Seconds,
  voicedSeconds: 0 as Seconds,
  meanAbsoluteErrorCents: null,
  onsetErrorSeconds: null,
  releaseErrorSeconds: null,
});

/** Streaming monophonic chart comparison. Retains one observation and one aggregate per chart interval. */
export class MelodyMatcher {
  private readonly _origin: number;
  private readonly _offset: number;
  private readonly _maxGap: number;
  private readonly _tolerance: number;
  private readonly _octaveTolerant: boolean;
  private readonly _transpose: number;
  private readonly _window: number;
  private readonly _results: Accumulator[];
  private _lastTime = -Infinity;
  private _lastCents: number | null = null;
  private _connected = false;
  private _epoch: number | undefined;
  private _highestEpoch = -1;
  private _highestTaggedSequence = -1;
  private _sequence: number | undefined;

  public constructor(
    private readonly _reference: MelodyReference,
    options: MelodyMatcherOptions = {},
  ) {
    this._origin = finite(options.referenceStartAudioTime ?? 0, 'Chart origin');
    this._offset = finite(options.offsetSeconds ?? 0, 'Observation offset');
    this._maxGap = positive(options.maxGapSeconds ?? 0.1, 'Maximum observation gap');
    this._tolerance = finite(options.toleranceCents ?? 50, 'Pitch tolerance');
    this._octaveTolerant = options.octaveTolerant ?? false;
    this._transpose = finite(options.transposeSemitones ?? 0, 'Reference transposition');
    this._window = finite(options.timingWindowSeconds ?? 0.15, 'Timing window');

    if (this._tolerance < 0 || this._window < 0) {
      throw new RangeError('Pitch tolerance and timing window must be nonnegative.');
    }

    if (typeof this._octaveTolerant !== 'boolean') {
      throw new TypeError('octaveTolerant must be a boolean.');
    }

    this._results = _reference.notes.map(emptyResult);
  }

  /** Integrates the previous estimate up to this observation only if the two are contiguous. */
  public observe({ audioTime, midi, voiced, epoch, sequence }: MelodyObservation): void {
    const time = finite(finite(audioTime, 'Observation time') - this._origin - this._offset, 'Mapped observation time');

    if (voiced !== (midi !== null) || (midi !== null && !Number.isFinite(midi))) {
      throw new RangeError('Expected finite MIDI for voiced input or null for unvoiced input.');
    }

    const cents = midi === null ? null : finite((midi - this._transpose) * 100, 'Transposed pitch in cents');

    if (
      (epoch !== undefined && (!Number.isSafeInteger(epoch) || epoch < 0)) ||
      (sequence !== undefined && (!Number.isSafeInteger(sequence) || sequence < 0))
    ) {
      throw new RangeError('Epoch and sequence must be nonnegative safe integers.');
    }

    if (epoch !== undefined && epoch < this._highestEpoch) {
      return;
    }

    // A newer tagged source invalidates the previous segment even when its clock rewinds.
    if (epoch !== undefined && epoch > this._highestEpoch) {
      this._highestEpoch = epoch;
      this._highestTaggedSequence = -1;
      this._connected = false;
    }

    const sameEpoch = epoch === this._epoch;
    const segmentSequence = sameEpoch ? (this._sequence ?? -1) : -1;
    const previousSequence = epoch === undefined ? segmentSequence : this._highestTaggedSequence;

    if (time <= this._lastTime || (sequence !== undefined && sequence <= previousSequence)) {
      return;
    }

    const contiguousSequence =
      sequence === undefined ? this._sequence === undefined : this._sequence !== undefined && sequence === this._sequence + 1;
    // Frame timestamps divided by a sample rate can differ by one clock ULP at the inclusive gap boundary.
    const clockRounding = Number.EPSILON * Math.max(Math.abs(audioTime), Math.abs(time), this._maxGap);
    const gapLimit = this._maxGap + Math.min(clockRounding, this._maxGap * 1e-6);

    if (this._connected && sameEpoch && contiguousSequence && time - this._lastTime <= gapLimit) {
      this._integrate(this._lastTime, time);

      if (cents !== this._lastCents) {
        if (cents !== null) {
          this._associateEdge(time, this._lastCents, cents, 'start');
        }

        if (this._lastCents !== null) {
          this._associateEdge(time, cents, this._lastCents, 'end');
        }
      }
    }

    if (epoch !== undefined && sequence !== undefined) {
      this._highestTaggedSequence = sequence;
    }

    this._epoch = epoch;
    this._lastCents = cents;
    this._lastTime = time;
    this._sequence = sequence;
    this._connected = true;
  }

  /** Returns a detached result for the specified index in the reference's notes. */
  public result(index: number): MelodyMatchResult {
    if (!Number.isInteger(index) || index < 0 || index >= this._results.length) {
      throw new RangeError('Melody note index is outside the reference.');
    }

    return { ...this._results[index]! };
  }

  /** Clears every aggregate and accepts a fresh observation timeline, including earlier timestamps. */
  public reset(): void {
    this._lastTime = -Infinity;
    this._lastCents = null;
    this._connected = false;
    this._epoch = undefined;
    this._highestEpoch = -1;
    this._highestTaggedSequence = -1;
    this._sequence = undefined;

    for (const result of this._results) {
      Object.assign(result, emptyResult());
    }
  }

  private _error(cents: number, midi: number): number {
    const distance = Math.abs(cents - midi * 100);

    if (!this._octaveTolerant) {
      return distance;
    }

    const remainder = distance % 1200;

    return Math.min(remainder, 1200 - remainder);
  }

  private _toleranceFor(midi: number): number {
    // MIDI-to-cents multiplication can move a decimal boundary by a unit in the last place.
    return this._tolerance === 0 ? 0 : this._tolerance + Number.EPSILON * (midi * 100 + this._tolerance);
  }

  private _integrate(from: number, to: number): void {
    const notes = this._reference.notes;

    for (let i = lastAtOrBefore(notes, 'end', from) + 1; i < notes.length; i++) {
      const note = notes[i]!;

      if (note.start >= to) {
        break;
      }

      const duration = Math.min(to, note.end) - Math.max(from, note.start);
      const result = this._results[i]!;
      result.observedSeconds = (result.observedSeconds + duration) as Seconds;

      if (this._lastCents !== null) {
        result.voicedSeconds = (result.voicedSeconds + duration) as Seconds;
      }

      if (note.midi === null || this._lastCents === null) {
        if (note.midi === null && this._lastCents === null) {
          result.correctSeconds = (result.correctSeconds + duration) as Seconds;
        }
      } else {
        const error = this._error(this._lastCents, note.midi);
        const mean = result.meanAbsoluteErrorCents ?? 0;
        result.meanAbsoluteErrorCents = mean + (error - mean) * (duration / result.voicedSeconds);

        if (error <= this._toleranceFor(note.midi)) {
          result.correctSeconds = (result.correctSeconds + duration) as Seconds;
        }
      }
    }
  }

  // Each transition belongs to at most one start and one end. Equal distances favor the earlier chart edge.
  private _associateEdge(time: number, outside: number | null, inside: number, edge: 'start' | 'end'): void {
    const notes = this._reference.notes;
    let best = -1;
    let distance = Infinity;

    for (let i = Math.max(0, lastAtOrBefore(notes, edge, time - this._window)); i < notes.length; i++) {
      const note = notes[i]!;

      if (note[edge] > time + this._window) {
        break;
      }

      const delta = Math.abs(time - note[edge]);

      if (delta > this._window || delta >= distance || note.midi === null) {
        continue;
      }

      const tolerance = this._toleranceFor(note.midi);

      if (this._error(inside, note.midi) > tolerance || (outside !== null && this._error(outside, note.midi) <= tolerance)) {
        continue;
      }

      distance = delta;
      best = i;
    }

    if (best < 0) {
      return;
    }

    const result = this._results[best]!;
    const key = edge === 'start' ? 'onsetErrorSeconds' : 'releaseErrorSeconds';

    if (result[key] === null || distance < Math.abs(result[key])) {
      result[key] = (time - notes[best]![edge]) as Seconds;
    }
  }
}
