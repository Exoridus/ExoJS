import { finite } from '#audio/finite';
import type { Seconds } from '#core/units';

import { lastAtOrBefore } from './musicalTime';

/** One half-open interval on the authored melody timeline, in seconds from chart zero. */
export interface MelodyNote {
  readonly start: Seconds;
  readonly end: Seconds;
  /** Continuous MIDI pitch in [0, 127], or null for an explicit rest. */
  readonly midi: number | null;
  readonly phraseId?: string;
}

/** Immutable, monophonic chart in authored order. Unauthored gaps have no target. */
export class MelodyReference {
  public readonly notes: readonly MelodyNote[];

  public constructor(notes: readonly MelodyNote[]) {
    let previousEnd = 0;
    this.notes = Object.freeze(
      Array.from(notes, ({ start, end, midi, phraseId }) => {
        if (!Number.isFinite(start) || !Number.isFinite(end) || start < previousEnd || end <= start) {
          throw new RangeError(
            'Melody intervals must be finite, positive in length, ordered and nonoverlapping, starting at or after zero.',
          );
        }

        if (midi !== null && !(Number.isFinite(midi) && midi >= 0 && midi <= 127)) {
          throw new RangeError('A melody pitch must be null or in [0, 127].');
        }

        if (phraseId !== undefined && typeof phraseId !== 'string') {
          throw new TypeError('phraseId must be a string.');
        }

        previousEnd = end;

        return Object.freeze(phraseId === undefined ? { start, end, midi } : { start, end, midi, phraseId });
      }),
    );
    Object.freeze(this);
  }

  /** Returns the note or explicit rest containing time, or null in an unauthored gap. */
  public noteAt(time: Seconds): MelodyNote | null {
    const note = this.notes[lastAtOrBefore(this.notes, 'start', finite(time, 'Chart time'))];

    return note && time < note.end ? note : null;
  }
}
