import { type AudioBus, type AudioInstrument, type AudioSystem, InstrumentPerformance } from '@codexo/exojs';

export interface MidiInstrumentInputOptions {
  /** Optional destination for notes received through this input. */
  readonly bus?: AudioBus;
}

/**
 * Attaches an instrument to a caller-selected Web MIDI input.
 * The caller obtains MIDI access and owns the port, instrument and audio system.
 */
export class MidiInstrumentInput {
  private readonly _channels = new Map<number, InstrumentPerformance>();
  private readonly _bus: AudioBus | undefined;
  private _destroyed = false;

  public constructor(
    public readonly input: MIDIInput,
    private readonly _audio: AudioSystem,
    private readonly _instrument: AudioInstrument,
    { bus }: MidiInstrumentInputOptions = {},
  ) {
    this._bus = bus;
    input.addEventListener('midimessage', this._onMessage);
    input.addEventListener('statechange', this._onStateChange);
  }

  /** Detaches the adapter and stops its notes immediately. */
  public destroy(): void {
    if (this._destroyed) {
      return;
    }

    this._destroyed = true;
    this.input.removeEventListener('midimessage', this._onMessage);
    this.input.removeEventListener('statechange', this._onStateChange);
    this._clear();
  }

  private readonly _onStateChange = (): void => {
    if (this.input.state === 'disconnected' || this.input.connection === 'closed') {
      this._clear();
    }
  };

  private readonly _onMessage = ({ data }: MIDIMessageEvent): void => {
    if (this._destroyed || this.input.state !== 'connected' || this.input.connection !== 'open' || data?.length !== 3) {
      return;
    }

    const status = data[0]!;
    const key = data[1]!;
    const value = data[2]!;

    if (key >= 128 || value >= 128) {
      return;
    }

    const channel = status & 0x0f;

    switch (status & 0xf0) {
      case 0x80:
        this._channels.get(channel)?.noteOff(key);
        break;
      case 0x90:
        if (value === 0) {
          this._channels.get(channel)?.noteOff(key);
        } else {
          this._channel(channel).noteOn(key, { noteVelocity: value / 127, ...(this._bus ? { bus: this._bus } : {}) });
        }

        break;
      case 0xb0:
        this._control(channel, key, value);
        break;
    }
  };

  private _channel(channel: number): InstrumentPerformance {
    let performance = this._channels.get(channel);

    if (!performance) {
      performance = new InstrumentPerformance(this._audio, this._instrument);
      this._channels.set(channel, performance);
    }

    return performance;
  }

  private _control(channel: number, controller: number, value: number): void {
    if (controller === 64) {
      this._channel(channel).sustain = value >= 64;

      return;
    }

    const performance = this._channels.get(channel);

    if (!performance) {
      return;
    }

    switch (controller) {
      case 120:
        this._channels.delete(channel);
        performance.destroy();

        if (performance.sustain && !this._destroyed) {
          this._channel(channel).sustain = true;
        }

        break;
      case 123:
        // Channel note-offs still pass through the currently held sustain pedal.
        for (let note = 0; note < 128; note++) {
          performance.noteOff(note);
        }

        break;
    }
  }

  private _clear(): void {
    const performances = [...this._channels.values()];
    const errors: unknown[] = [];

    this._channels.clear();

    for (const performance of performances) {
      try {
        performance.destroy();
      } catch (error) {
        errors.push(error);
      }
    }

    if (errors.length > 0) {
      throw new AggregateError(errors, 'MIDI instrument input cleanup failed.');
    }
  }
}
