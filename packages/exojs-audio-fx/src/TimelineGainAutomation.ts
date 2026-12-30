import { type GainEnvelope, valueAt } from './musicalAutomation';

export interface MusicalTrackMix {
  readonly id: string;
  volume: number;
  muted: boolean;
  solo: boolean;
  readonly authored: Readonly<{ volume: number; muted: boolean; solo: boolean }>;
}

export type MusicalMixPatch = Partial<Pick<MusicalTrackMix, 'volume' | 'muted' | 'solo'>>;

/** @internal Native track gain automation point; times use AudioContext seconds. */
export interface MusicalGainPoint {
  readonly time: number;
  readonly value: number;
  readonly linear: boolean;
}

interface MixChange {
  readonly track: number;
  readonly beat: number;
  readonly fadeBeats: number;
  readonly patch: MusicalMixPatch;
}

interface ActiveFade {
  readonly beat: number;
  readonly endBeat: number;
  readonly from: number;
  readonly to: number;
}

const maximumMixChanges = 256;
const mixKeys = ['volume', 'muted', 'solo'] as const;

const gains = (tracks: ReadonlyArray<Pick<MusicalTrackMix, 'volume' | 'muted' | 'solo'>>): number[] => {
  const solo = tracks.some(track => track.solo);

  return tracks.map(track => (!track.muted && (!solo || track.solo) ? track.volume : 0));
};

/** @internal Bounded native GainNode automation planning, with no graph, timer, or independent clock. */
export class TimelineGainAutomation {
  private _changes: MixChange[] = [];
  private _active: Array<ActiveFade | null>;

  public constructor(
    private _tracks: MusicalTrackMix[],
    private readonly _time: (beat: number) => number,
  ) {
    this._active = _tracks.map(() => null);
  }

  public get pending(): boolean {
    return this._changes.length > 0 || this._active.some(fade => fade !== null);
  }

  public gains(): number[] {
    return gains(this._tracks);
  }

  public immediate(track: number, patch: MusicalMixPatch): void {
    Object.assign(this._tracks[track]!, patch);
  }

  public add(track: number, patch: MusicalMixPatch, beat: number, fadeBeats: number, now: number): void {
    this.prune(now);

    if (this._changes.length >= maximumMixChanges) {
      throw new RangeError('Too many pending musical mix changes.');
    }

    this._changes.push({ track, patch, beat, fadeBeats });
    this._changes.sort((first, second) => first.beat - second.beat);
  }

  public reset(now: number): void {
    this.prune(now);
    this._changes.length = 0;
    this._active.fill(null);
  }

  /** Preserve actual gain at a tempo/rate remapping, then continue to the same authored endpoint. */
  public capture(beat: number, now: number): void {
    this.prune(now);

    for (let track = 0; track < this._active.length; track++) {
      const fade = this._active[track];

      if (fade) {
        this._active[track] = { ...fade, beat, from: valueAt(this._envelope(fade), now) };
      }
    }
  }

  /** Keep live mix state and quantized transitions when only authored notes are edited. */
  public rebind(tracks: MusicalTrackMix[], now: number, reset: boolean): void {
    this.prune(now);

    if (reset) {
      this.reset(now);
    }

    const previous = this._tracks;
    const before = gains(previous);
    const mapping = tracks.map(track => previous.findIndex(old => old.id === track.id));
    const changed = tracks.map((track, index) => {
      const old = previous[mapping[index]!];
      const keys = new Set<(typeof mixKeys)[number]>();

      if (old) {
        for (const key of mixKeys) {
          if (track.authored[key] === old.authored[key]) {
            if (key === 'volume') {
              track.volume = old.volume;
            } else {
              track[key] = old[key];
            }
          } else {
            keys.add(key);
          }
        }
      }

      return keys;
    });
    const after = gains(tracks);
    this._active = mapping.map((old, track) =>
      old < 0 || changed[track]!.size > 0 || before[old] !== after[track] ? null : this._active[old]!,
    );
    this._changes = this._changes.flatMap(change => {
      const track = mapping.indexOf(change.track);

      if (track === -1) {
        return [];
      }

      const patch: MusicalMixPatch = Object.fromEntries(
        Object.entries(change.patch).filter(([key]) => !changed[track]!.has(key as (typeof mixKeys)[number])),
      );

      return Object.keys(patch).length === 0 ? [] : [{ ...change, track, patch }];
    });
    this._tracks = tracks;
  }

  /** Only future commands remain queued; each track keeps at most one active fade. */
  public prune(now: number): void {
    let completed = 0;

    for (const change of this._changes) {
      const time = this._time(change.beat);

      if (time > now) {
        break;
      }

      const before = gains(this._tracks);
      Object.assign(this._tracks[change.track]!, change.patch);
      const after = gains(this._tracks);

      for (let track = 0; track < this._tracks.length; track++) {
        if (track === change.track || before[track] !== after[track]) {
          const fade = this._active[track];
          this._active[track] =
            change.fadeBeats === 0
              ? null
              : {
                  beat: change.beat,
                  endBeat: change.beat + change.fadeBeats,
                  from: fade ? valueAt(this._envelope(fade), time) : before[track]!,
                  to: after[track]!,
                };
        }
      }

      completed++;
    }

    if (completed > 0) {
      this._changes.splice(0, completed);
    }

    for (let track = 0; track < this._active.length; track++) {
      const fade = this._active[track];

      if (fade && this._time(fade.endBeat) <= now) {
        this._active[track] = null;
      }
    }
  }

  public apply(
    now: number,
    contextTime: number,
    origin: number,
    rate: number,
    playing: boolean,
    apply: (track: number, points: readonly MusicalGainPoint[]) => void,
  ): void {
    this.prune(now);
    const curves = this._curves();

    for (let track = 0; track < curves.length; track++) {
      const curve = curves[track]!;
      const points: MusicalGainPoint[] = [{ time: contextTime, value: valueAt(curve[0]!, now), linear: false }];

      if (playing) {
        for (let index = 0; index < curve.length; index++) {
          const envelope = curve[index]!;
          const next = curve[index + 1]?.start ?? Infinity;
          const end = Math.min(envelope.end, next);
          const attack = origin + envelope.start / rate;

          if (envelope.start > now || attack > contextTime) {
            points.push({ time: attack, value: envelope.from, linear: false });
          }

          if (end > now && Number.isFinite(end)) {
            points.push({ time: origin + end / rate, value: valueAt(envelope, end), linear: envelope.end > envelope.start });
          }
        }
      }

      apply(track, points);
    }
  }

  private _envelope(fade: ActiveFade): GainEnvelope {
    return { start: this._time(fade.beat), end: this._time(fade.endBeat), from: fade.from, to: fade.to };
  }

  private _curves(): GainEnvelope[][] {
    const states = this._tracks.map(track => ({ volume: track.volume, muted: track.muted, solo: track.solo }));
    const curves: GainEnvelope[][] = gains(states).map((gain, track) => [
      this._active[track] ? this._envelope(this._active[track]) : { start: -Infinity, end: -Infinity, from: gain, to: gain },
    ]);

    for (const change of this._changes) {
      const time = this._time(change.beat);
      const end = this._time(change.beat + change.fadeBeats);
      const before = gains(states);
      Object.assign(states[change.track]!, change.patch);
      const after = gains(states);

      for (let track = 0; track < curves.length; track++) {
        if (track === change.track || before[track] !== after[track]) {
          curves[track]!.push({ start: time, end, from: valueAt(curves[track]!.at(-1)!, time), to: after[track]! });
        }
      }
    }

    return curves;
  }
}
