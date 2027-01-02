import type { AudioInstrument, InstrumentExpression, InstrumentPlayOptions, InstrumentVoice } from './AudioInstrument';
import type { AudioSystem } from './AudioSystem';
import { validateInstrumentExpression } from './instrumentExpression';

/** Seeds the instrument's choices for repeatable playback across performances. */
export interface InstrumentPerformanceOptions {
  /** Independent reproducible sample-selection seed. Defaults to the instrument seed. */
  readonly seed?: number;
}

/** Owns a group of live note handles and a sustain pedal for one performer. */
export class InstrumentPerformance {
  private readonly _pressed = new Map<number, InstrumentVoice>();
  private readonly _sustained = new Set<InstrumentVoice>();
  private readonly _voices = new Set<InstrumentVoice>();
  private _sustain = false;
  private _destroyed = false;
  private readonly _seed: number;
  private readonly _occurrences = new Float64Array(128);
  private _pitchBend = 0;
  private _expression = 1;
  private _pan = 0;

  public constructor(
    public readonly audio: AudioSystem,
    public readonly instrument: AudioInstrument,
    { seed = instrument.seed ?? 0 }: InstrumentPerformanceOptions = {},
  ) {
    if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) {
      throw new RangeError('A performance seed must be an unsigned 32-bit integer.');
    }

    this._seed = seed;
  }

  public get pitchBend(): number {
    return this._pitchBend;
  }

  public get expression(): number {
    return this._expression;
  }

  public get pan(): number {
    return this._pan;
  }

  /** Apply controller targets to owned notes and use them for subsequent notes. */
  public setExpression(expression: InstrumentExpression, at?: number, transition?: number): void {
    validateInstrumentExpression(expression);
    this._pitchBend = expression.pitchBend ?? this._pitchBend;
    this._expression = expression.expression ?? this._expression;
    this._pan = expression.pan ?? this._pan;

    for (const voice of this._voices) {
      voice.setExpression(expression, at, transition);
    }
  }

  /** Apply per-key pressure or other expression to the currently held note. */
  public setNoteExpression(note: number, expression: InstrumentExpression, at?: number, transition?: number): void {
    validateInstrumentExpression(expression);
    this._pressed.get(note)?.setExpression(expression, at, transition);
  }

  public get sustain(): boolean {
    return this._sustain;
  }

  public set sustain(down: boolean) {
    this._sustain = down;

    if (!down) {
      for (const voice of this._sustained) {
        voice.noteOff();
      }

      this._sustained.clear();
    }
  }

  public noteOn(note: number, options: Omit<InstrumentPlayOptions, 'note'> = {}): InstrumentVoice {
    if (this._destroyed) {
      throw new Error('Cannot use a destroyed InstrumentPerformance.');
    }

    const legato = this._pressed.size > 0;
    this.noteOff(note);
    const voice = this.audio.play(this.instrument, {
      variationIndex: this._occurrences[note] ?? 0,
      variationSeed: this._seed,
      pitchBend: this._pitchBend,
      expression: this._expression,
      pan: this._pan,
      legato,
      ...options,
      note,
    });

    if (!this.audio.locked && (options.noteVelocity ?? 1) > 0) {
      const occurrence = this._occurrences[note]!;
      this._occurrences[note] = occurrence >= Number.MAX_SAFE_INTEGER ? 0 : occurrence + 1;
    }

    if (this._destroyed) {
      voice.stop();

      return voice;
    }

    if (!voice.ended) {
      this._pressed.set(note, voice);
      this._voices.add(voice);
      voice.onEnd.add(() => {
        if (this._pressed.get(note) === voice) {
          this._pressed.delete(note);
        }

        this._sustained.delete(voice);
        this._voices.delete(voice);
      });
    }

    return voice;
  }

  public noteOff(note: number, at?: number): void {
    const voice = this._pressed.get(note);

    if (!voice) {
      return;
    }

    this._pressed.delete(note);

    if (this.sustain) {
      this._sustained.add(voice);
    } else {
      voice.noteOff(at);
    }
  }

  /** Release held notes and drop the sustain pedal. */
  public allNotesOff(): void {
    this.sustain = false;

    for (const note of [...this._pressed.keys()]) {
      this.noteOff(note);
    }
  }

  /** Stop all owned notes immediately while retaining controller and selection state. */
  public allSoundOff(): void {
    const errors: unknown[] = [];

    for (const voice of [...this._voices]) {
      this._voices.delete(voice);
      this._sustained.delete(voice);

      if (this._pressed.get(voice.note) === voice) {
        this._pressed.delete(voice.note);
      }

      try {
        voice.stop();
      } catch (error) {
        errors.push(error);
      }
    }

    if (errors.length > 0) {
      throw new AggregateError(errors, 'Instrument performance cleanup failed.');
    }
  }

  /** Cancel owned notes immediately without destroying the instrument or the audio system. */
  public destroy(): void {
    this._destroyed = true;
    this.allSoundOff();
  }
}
