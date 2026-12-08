import type { AudioInstrument, InstrumentPlayOptions, InstrumentVoice } from './AudioInstrument';
import type { AudioSystem } from './AudioSystem';

/** Owns a group of live note handles and a sustain pedal for one performer. */
export class InstrumentPerformance {
  private readonly _pressed = new Map<number, InstrumentVoice>();
  private readonly _sustained = new Set<InstrumentVoice>();
  private readonly _voices = new Set<InstrumentVoice>();
  private _sustain = false;
  private _destroyed = false;

  public constructor(
    public readonly audio: AudioSystem,
    public readonly instrument: AudioInstrument,
  ) {}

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

    this.noteOff(note);
    const voice = this.audio.play(this.instrument, { ...options, note });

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

  public noteOff(note: number): void {
    const voice = this._pressed.get(note);

    if (!voice) {
      return;
    }

    this._pressed.delete(note);

    if (this.sustain) {
      this._sustained.add(voice);
    } else {
      voice.noteOff();
    }
  }

  /** Release held notes and drop the sustain pedal. */
  public allNotesOff(): void {
    this.sustain = false;

    for (const note of this._pressed.keys()) {
      this.noteOff(note);
    }
  }

  /** Cancel owned notes immediately without destroying the instrument or the audio system. */
  public destroy(): void {
    this._destroyed = true;
    const errors: unknown[] = [];

    for (const voice of this._voices) {
      try {
        voice.stop();
      } catch (error) {
        errors.push(error);
      }
    }

    this._voices.clear();
    this._pressed.clear();
    this._sustained.clear();

    if (errors.length > 0) {
      throw new AggregateError(errors, 'Instrument performance cleanup failed.');
    }
  }
}
