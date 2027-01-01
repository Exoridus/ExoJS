/** Identifies a recording by id and sample layout. Use an id that changes when the recording is replaced at the same path. */
export interface BeatMapSource {
  /** Immutable recording identity, preferably a content hash. A path alone does not detect replacement. */
  readonly id: string;
  readonly sampleRate: number;
  readonly frames: number;
  readonly channels: number;
}

/** Locates an event in seconds from recording zero. Its score measures evidence strength from 0 to 1, not probability. */
export interface BeatMapEvent {
  /** Seconds from recording zero, independent of any AudioContext. */
  readonly time: number;
  /** Evidence strength in [0, 1], not a calibrated probability. */
  readonly score: number;
}

/** Marks a detected, interpolated or authored beat. A downbeat flag identifies a supported or authored bar anchor. */
export interface BeatMapBeat extends BeatMapEvent {
  readonly origin: 'detected' | 'interpolated' | 'authored';
  /** Only true for a supported or explicitly authored bar anchor. */
  readonly downbeat?: boolean;
}

/** Records tempo in pulses per minute and scored alternatives. The detected pulse can differ from a quarter note. */
export interface BeatMapTempoSegment extends BeatMapEvent {
  /** Pulses per minute; a detected pulse is not necessarily a quarter note. */
  readonly bpm: number;
  readonly alternatives: ReadonlyArray<{ readonly bpm: number; readonly score: number }>;
}

/** Records the pulse cycle and phase for an interval. A null cycle explicitly marks unknown meter. */
export interface BeatMapMeterSegment extends BeatMapEvent {
  /** Null represents an explicitly unknown interval. */
  readonly cyclePulses: number | null;
  /** Zero-based phase of the first beat at or after this segment, or null without an anchor. */
  readonly phasePulses: number | null;
  /** Never inferred by the native acoustic analyser. */
  readonly denominator: number | null;
}

/** Records the algorithm version and settings used to produce a beat map so analyses can be compared. */
export interface BeatMapAnalysis {
  readonly algorithm: string;
  readonly version: string;
  readonly configuration: Readonly<Record<string, number | string | boolean | readonly number[]>>;
}

/** Versioned, data-only musical metadata. Authored scores and tempo maps remain separate resources. */
export interface BeatMapData {
  readonly format: 'exojs.beat-map';
  readonly version: 1;
  readonly origin: 'analysed' | 'authored' | 'corrected';
  readonly source: BeatMapSource;
  readonly analysis?: BeatMapAnalysis;
  readonly onsets: readonly BeatMapEvent[];
  readonly beats: readonly BeatMapBeat[];
  readonly tempoSegments: readonly BeatMapTempoSegment[];
  readonly meterSegments: readonly BeatMapMeterSegment[];
}

const record = (value: unknown, name: string): Record<string, unknown> => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError(`${name} must be an object.`);
  }

  return value as Record<string, unknown>;
};

const score = (value: unknown): number => {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) {
    throw new RangeError('Beat-map evidence scores must be in [0, 1].');
  }

  return value;
};

const positive = (value: unknown, name: string): number => {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${name} must be positive and finite.`);
  }

  return value;
};

const integer = (value: unknown, low: number, high: number, name: string): number => {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < low || value > high) {
    throw new RangeError(`${name} must be an integer in [${low}, ${high}].`);
  }

  return value;
};

const text = (value: unknown, name: string): string => {
  if (typeof value !== 'string' || value.length === 0 || value.length > 4096) {
    throw new TypeError(`${name} must be a nonempty string of at most 4096 characters.`);
  }

  return value;
};

const events = <T extends BeatMapEvent>(
  value: unknown,
  duration: number,
  extend: (entry: Record<string, unknown>, event: BeatMapEvent) => T,
): readonly T[] => {
  if (!Array.isArray(value) || value.length > 2_000_000) {
    throw new RangeError('Beat-map event arrays may contain at most 2000000 entries.');
  }

  let previous = -1;

  return Object.freeze(
    value.map(item => {
      const entry = record(item, 'Beat-map event');
      const time = entry.time;

      if (typeof time !== 'number' || !Number.isFinite(time) || time < 0 || time >= duration || time <= previous) {
        throw new RangeError('Beat-map event times must increase strictly within the recording.');
      }

      previous = time;

      return Object.freeze(extend(entry, { time, score: score(entry.score) }));
    }),
  );
};

const lastAt = (entries: readonly BeatMapEvent[], time: number): number => {
  let left = 0;
  let right = entries.length;

  while (left < right) {
    const middle = Math.floor((left + right) / 2);

    if (entries[middle]!.time <= time) {
      left = middle + 1;
    } else {
      right = middle;
    }
  }

  return left - 1;
};

/** Immutable analyzed or authored recording metadata; no PCM, graph, timer or resource cache is owned. */
export class BeatMap {
  public readonly source: BeatMapSource;
  public readonly origin: BeatMapData['origin'];
  public readonly duration: number;
  public readonly analysis: BeatMapAnalysis | undefined;
  public readonly onsets: readonly BeatMapEvent[];
  public readonly beats: readonly BeatMapBeat[];
  public readonly downbeats: readonly BeatMapBeat[];
  public readonly tempoSegments: readonly BeatMapTempoSegment[];
  public readonly meterSegments: readonly BeatMapMeterSegment[];
  private readonly _data: BeatMapData;

  public constructor(data: BeatMapData) {
    const input = record(data, 'Beat map');

    if (input.format !== 'exojs.beat-map' || input.version !== 1) {
      throw new RangeError('Unsupported beat-map format or version.');
    }

    const origin = input.origin;

    if (origin !== 'analysed' && origin !== 'authored' && origin !== 'corrected') {
      throw new RangeError('Unknown beat-map origin.');
    }

    this.origin = origin;
    const source = record(input.source, 'Beat-map source');
    this.source = Object.freeze({
      id: text(source.id, 'Recording identity'),
      sampleRate: positive(source.sampleRate, 'Sample rate'),
      frames: integer(source.frames, 0, Number.MAX_SAFE_INTEGER, 'Frame count'),
      channels: integer(source.channels, 1, 32, 'Channel count'),
    });
    this.duration = this.source.frames / this.source.sampleRate;

    if (!Number.isFinite(this.duration)) {
      throw new RangeError('Recording duration must be finite.');
    }

    this.onsets = events(input.onsets, this.duration, (_entry, event) => event);
    this.beats = events(input.beats, this.duration, (entry, event) => {
      const beatOrigin = entry.origin;

      if (beatOrigin !== 'detected' && beatOrigin !== 'interpolated' && beatOrigin !== 'authored') {
        throw new RangeError('Unknown beat event origin.');
      }

      if (entry.downbeat !== undefined && typeof entry.downbeat !== 'boolean') {
        throw new TypeError('Beat-map downbeat flags must be booleans.');
      }

      return { ...event, origin: beatOrigin, ...(typeof entry.downbeat === 'boolean' ? { downbeat: entry.downbeat } : {}) };
    });
    this.downbeats = Object.freeze(this.beats.filter(beat => beat.downbeat));
    this.tempoSegments = events(input.tempoSegments, this.duration, (entry, event) => {
      const alternatives = entry.alternatives;

      if (!Array.isArray(alternatives) || alternatives.length > 8) {
        throw new RangeError('At most eight alternative tempo hypotheses may be retained.');
      }

      return {
        ...event,
        bpm: positive(entry.bpm, 'Tempo'),
        alternatives: Object.freeze(
          alternatives.map(alternative => {
            const candidate = record(alternative, 'Tempo hypothesis');

            return Object.freeze({ bpm: positive(candidate.bpm, 'Tempo'), score: score(candidate.score) });
          }),
        ),
      };
    });
    this.meterSegments = events(input.meterSegments, this.duration, (entry, event) => {
      const cyclePulses = entry.cyclePulses === null ? null : integer(entry.cyclePulses, 1, 32, 'Meter cycle');
      const phasePulses = entry.phasePulses === null ? null : integer(entry.phasePulses, 0, (cyclePulses ?? 0) - 1, 'Meter phase');
      const denominator = entry.denominator === null ? null : integer(entry.denominator, 1, 128, 'Meter denominator');

      if (denominator !== null && (denominator & (denominator - 1)) !== 0) {
        throw new RangeError('Meter denominator must be a power of two.');
      }

      return { ...event, cyclePulses, phasePulses, denominator };
    });

    if (input.analysis !== undefined) {
      const analysis = record(input.analysis, 'Analysis provenance');
      const configuration = record(analysis.configuration, 'Analysis configuration');
      const copy = Object.create(null) as Record<string, number | string | boolean | readonly number[]>;

      if (Object.keys(configuration).length > 64) {
        throw new RangeError('Analysis configuration may contain at most 64 settings.');
      }

      for (const key of Object.keys(configuration).sort()) {
        const value = configuration[key];

        if (typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))) {
          copy[key] = value;
        } else if (typeof value === 'string') {
          copy[key] = text(value, 'Analysis setting');
        } else if (Array.isArray(value) && value.length <= 64 && value.every(item => typeof item === 'number' && Number.isFinite(item))) {
          copy[key] = Object.freeze([...(value as number[])]);
        } else {
          throw new TypeError('Analysis configuration contains an unsupported value.');
        }
      }

      this.analysis = Object.freeze({
        algorithm: text(analysis.algorithm, 'Analysis algorithm'),
        version: text(analysis.version, 'Analysis version'),
        configuration: Object.freeze(copy),
      });
    }

    if (this.origin === 'analysed' && !this.analysis) {
      throw new TypeError('An analysed beat map must identify its algorithm, version and configuration.');
    }

    this._data = Object.freeze({
      format: 'exojs.beat-map',
      version: 1,
      origin: this.origin,
      source: this.source,
      ...(this.analysis ? { analysis: this.analysis } : {}),
      onsets: this.onsets,
      beats: this.beats,
      tempoSegments: this.tempoSegments,
      meterSegments: this.meterSegments,
    });
    Object.freeze(this);
  }

  /** Validates untrusted parsed JSON and snapshots all supported fields. */
  public static fromJSON(data: unknown): BeatMap {
    return new BeatMap(data as BeatMapData);
  }

  public toJSON(): BeatMapData {
    return this._data;
  }

  /** A deterministic analysis lookup identity; callers retain metadata in the existing asset cache. */
  public get analysisKey(): string | null {
    return this.analysis ? JSON.stringify([this.source, this.analysis]) : null;
  }

  /** Last beat at or before recording time, or null before the first beat or outside the recording. */
  public beatAt(time: number): BeatMapBeat | null {
    return Number.isFinite(time) && time >= 0 && time < this.duration ? (this.beats[lastAt(this.beats, time)] ?? null) : null;
  }

  /** First beat strictly after recording time. */
  public nextBeatAt(time: number): BeatMapBeat | null {
    return Number.isFinite(time) ? (this.beats[lastAt(this.beats, time) + 1] ?? null) : null;
  }

  public nextDownbeatAt(time: number): BeatMapBeat | null {
    return Number.isFinite(time) ? (this.downbeats[lastAt(this.downbeats, time) + 1] ?? null) : null;
  }

  /** Continuous phase between two measured beats. No extrapolation beyond measured support. */
  public phaseAt(time: number): number | null {
    if (!Number.isFinite(time)) {
      return null;
    }

    const index = lastAt(this.beats, time);
    const before = this.beats[index];
    const after = this.beats[index + 1];

    return before && after ? (time - before.time) / (after.time - before.time) : null;
  }
}
