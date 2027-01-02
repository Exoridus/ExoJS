import type { AudioBus } from '#audio/AudioBus';
import type { AudioInstrument } from '#audio/AudioInstrument';
import type { AudioSystem } from '#audio/AudioSystem';
import { InstrumentPerformance } from '#audio/InstrumentPerformance';

/** Carries a MIDI controller number and value for a channel at the input timestamp. */
export interface MidiControlEvent {
  /** Zero-based MIDI channel. */
  readonly channel: number;
  readonly controller: number;
  readonly value: number;
  /** Original input timestamp in the performance.now() domain, in milliseconds. */
  readonly receivedTime: number;
}

/** Reports channel pressure or pressure on an individual note, together with the time of receipt. */
export interface MidiPressureEvent {
  readonly channel: number;
  /** Undefined for channel pressure; otherwise the MIDI key receiving polyphonic pressure. */
  readonly note: number | undefined;
  readonly pressure: number;
  readonly receivedTime: number;
}

/** Identifies a received clock or transport message with its timestamp and optional song position. */
export interface MidiClockEvent {
  readonly type: 'clock' | 'start' | 'continue' | 'stop' | 'position';
  /** Song position in MIDI beats (six clock pulses), only for a position message. */
  readonly position: number | undefined;
  readonly receivedTime: number;
}

const clockMessages = new Map<number, MidiClockEvent['type']>([
  [0xf8, 'clock'],
  [0xfa, 'start'],
  [0xfb, 'continue'],
  [0xfc, 'stop'],
]);

/** Routes selected MIDI channels to an instrument bus and connects control, pressure and clock handlers. */
export interface MidiInstrumentInputOptions {
  /** Optional destination for notes received through this input. */
  readonly bus?: AudioBus;
  /** Restrict input to these zero-based channels. Omit to listen on all sixteen. */
  readonly channels?: readonly number[];
  /** Pitch-wheel range in semitones. Default 2; supported range [0, 48]. */
  readonly pitchBendRange?: number;
  /** Receives valid controllers, including modulation (CC1), for application-owned mapping. */
  readonly onControl?: (event: MidiControlEvent) => void;
  /** Pressure has no universal sampler mapping. Use this callback to apply per-note expression. */
  readonly onPressure?: (event: MidiPressureEvent) => void;
  /** External transport messages are reported without changing an authored ExoJS transport. */
  readonly onClock?: (event: MidiClockEvent) => void;
}

/**
 * Attaches an instrument to a caller-selected Web MIDI input.
 * The caller obtains MIDI access and owns the port, instrument and audio system.
 */
export class MidiInstrumentInput {
  private readonly _channels = new Map<number, InstrumentPerformance>();
  private readonly _bus: AudioBus | undefined;
  private readonly _acceptedChannels: ReadonlySet<number> | undefined;
  private readonly _pitchBendRange: number;
  private readonly _volume = new Float64Array(16).fill(1);
  private readonly _expression = new Float64Array(16).fill(1);
  private readonly _onControl: MidiInstrumentInputOptions['onControl'];
  private readonly _onPressure: MidiInstrumentInputOptions['onPressure'];
  private readonly _onClock: MidiInstrumentInputOptions['onClock'];
  private _destroyed = false;

  public constructor(
    public readonly input: MIDIInput,
    private readonly _audio: AudioSystem,
    private readonly _instrument: AudioInstrument,
    { bus, channels, pitchBendRange = 2, onControl, onPressure, onClock }: MidiInstrumentInputOptions = {},
  ) {
    if (
      !Number.isFinite(pitchBendRange) ||
      pitchBendRange < 0 ||
      pitchBendRange > 48 ||
      channels?.some(channel => !Number.isInteger(channel) || channel < 0 || channel > 15)
    ) {
      throw new RangeError('MIDI input requires channels 0..15 and a finite pitch-bend range in [0, 48].');
    }

    this._bus = bus;
    this._acceptedChannels = channels === undefined ? undefined : new Set(channels);
    this._pitchBendRange = pitchBendRange;
    this._onControl = onControl;
    this._onPressure = onPressure;
    this._onClock = onClock;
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

  /** Existing performer for a zero-based channel, useful for optional modulation and pressure mappings. */
  public getPerformance(channel: number): InstrumentPerformance | undefined {
    return this._channels.get(channel);
  }

  private readonly _onStateChange = (): void => {
    if (this.input.state === 'disconnected' || this.input.connection === 'closed') {
      this._clear();
    }
  };

  private readonly _onMessage = ({ data, timeStamp }: MIDIMessageEvent): void => {
    if (this._destroyed || this.input.state !== 'connected' || this.input.connection !== 'open' || !data?.length) {
      return;
    }

    const status = data[0]!;

    if (status >= 0xf0) {
      this._clock(data, timeStamp);

      return;
    }

    const type = status & 0xf0;
    const channel = status & 0x0f;

    if (
      status < 0x80 ||
      data.length !== (type === 0xc0 || type === 0xd0 ? 2 : 3) ||
      (this._acceptedChannels && !this._acceptedChannels.has(channel))
    ) {
      return;
    }

    const key = data[1]!;
    const value = data[2] ?? 0;

    if (key >= 128 || value >= 128) {
      return;
    }

    switch (type) {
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
        this._onControl?.({ channel, controller: key, value: value / 127, receivedTime: timeStamp });
        break;
      case 0xe0: {
        const bend = (value << 7) | key;
        const normalized = (bend - 8192) / (bend < 8192 ? 8192 : 8191);
        this._channel(channel).setExpression({ pitchBend: normalized * this._pitchBendRange });
        break;
      }
      case 0xa0:
        this._onPressure?.({ channel, note: key, pressure: value / 127, receivedTime: timeStamp });
        break;
      case 0xd0:
        this._onPressure?.({ channel, note: undefined, pressure: key / 127, receivedTime: timeStamp });
        break;
    }
  };

  private _clock(data: Uint8Array, receivedTime: number): void {
    if (!this._onClock) {
      return;
    }

    if (data.length === 3 && data[0] === 0xf2 && data[1]! < 128 && data[2]! < 128) {
      this._onClock({ type: 'position', position: data[1]! | (data[2]! << 7), receivedTime });

      return;
    }

    if (data.length !== 1) {
      return;
    }

    const type = clockMessages.get(data[0]!);

    if (type !== undefined) {
      this._onClock({ type, position: undefined, receivedTime });
    }
  }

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

    if (controller === 7 || controller === 11) {
      (controller === 7 ? this._volume : this._expression)[channel] = value / 127;
      this._channel(channel).setExpression({ expression: this._volume[channel]! * this._expression[channel]! });

      return;
    }

    if (controller === 10) {
      this._channel(channel).setExpression({ pan: (value - 64) / (value < 64 ? 64 : 63) });

      return;
    }

    const performance = this._channels.get(channel);

    if (!performance) {
      return;
    }

    switch (controller) {
      case 120:
        performance.allSoundOff();
        break;
      case 121:
        this._expression[channel] = 1;
        performance.sustain = false;
        performance.setExpression({ expression: this._volume[channel]!, pitchBend: 0 });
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
    this._volume.fill(1);
    this._expression.fill(1);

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
