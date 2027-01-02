import type { AudioInstrument } from './AudioInstrument';
import type { PlaybackPreparationOptions } from './PreparedPlayback';

/** Addresses a bank entry by numeric program or by name. */
export type InstrumentProgram = number | string;

/** Registry of borrowed instruments with numeric and named program identities. */
export class AudioInstrumentBank {
  private readonly _programs = new Map<InstrumentProgram, AudioInstrument>();
  private _destroyed = false;

  public constructor(entries: Iterable<readonly [InstrumentProgram, AudioInstrument]> = []) {
    for (const [program, instrument] of entries) {
      this.set(program, instrument);
    }
  }

  public set(program: InstrumentProgram, instrument: AudioInstrument): this {
    if (this._destroyed) {
      throw new Error('Cannot register programs on a destroyed AudioInstrumentBank.');
    }

    if (typeof program === 'number' ? !Number.isSafeInteger(program) || program < 0 : !program.trim()) {
      throw new RangeError('An instrument program must be a nonnegative integer or nonempty name.');
    }

    this._programs.set(program, instrument);

    return this;
  }

  public get(program: InstrumentProgram): AudioInstrument | undefined {
    return this._programs.get(program);
  }

  public delete(program: InstrumentProgram): boolean {
    return this._programs.delete(program);
  }

  public async prepare(options: PlaybackPreparationOptions = {}): Promise<this> {
    if (this._destroyed) {
      throw new Error('Cannot prepare a destroyed AudioInstrumentBank.');
    }

    options.signal?.throwIfAborted();
    await Promise.all([...new Set(this._programs.values())].map(instrument => instrument.prepare(options)));

    if (this._destroyed) {
      throw new Error('The instrument bank was destroyed during preparation.');
    }

    return this;
  }

  /** Forget registrations. Borrowed instruments, samples and active notes stay alive. */
  public destroy(): void {
    this._destroyed = true;
    this._programs.clear();
  }
}
