import type { AudioInstrument, AudioSystem } from '@codexo/exojs';
import { describe, expect, it, vi } from 'vitest';

import { MidiInstrumentInput } from '../src/MidiInstrumentInput';

class FakeMidiInput extends EventTarget {
  public state: MIDIPortDeviceState = 'connected';
  public connection: MIDIPortConnectionState = 'open';
  public readonly close = vi.fn();

  public send(...bytes: number[]): void {
    this.dispatchEvent(Object.assign(new Event('midimessage'), { data: Uint8Array.from(bytes) }));
  }

  public change(state: MIDIPortDeviceState, connection: MIDIPortConnectionState): void {
    this.state = state;
    this.connection = connection;
    this.dispatchEvent(new Event('statechange'));
  }
}

const setup = () => {
  const input = new FakeMidiInput();
  const audio = {
    play: vi.fn((_instrument: AudioInstrument, _options: { note: number; noteVelocity: number }) => {
      const voice = { ended: false, noteOff: vi.fn(), stop: vi.fn(), onEnd: { add: vi.fn<(handler: () => void) => void>() } };

      voice.stop.mockImplementation(() => {
        voice.ended = true;
        voice.onEnd.add.mock.calls[0]?.[0]();
      });

      return voice;
    }),
  };
  const instrument = {} as AudioInstrument;
  const adapter = new MidiInstrumentInput(input as unknown as MIDIInput, audio as unknown as AudioSystem, instrument);
  const voice = (index: number) => audio.play.mock.results[index]!.value;

  return { input, audio, instrument, adapter, voice };
};

describe('MidiInstrumentInput', () => {
  it('normalizes velocity and isolates identical pitches and sustain on separate channels', () => {
    const { input, instrument, audio, adapter, voice } = setup();

    input.send(0x90, 60, 127);
    input.send(0x91, 60, 64);
    input.send(0xb0, 64, 127);
    input.send(0x80, 60, 20);
    input.send(0x91, 60, 0);

    expect(audio.play.mock.calls).toEqual([
      [instrument, { note: 60, noteVelocity: 1 }],
      [instrument, { note: 60, noteVelocity: 64 / 127 }],
    ]);
    expect(voice(0).noteOff).not.toHaveBeenCalled();
    expect(voice(1).noteOff).toHaveBeenCalledOnce();

    input.send(0xb0, 64, 63);
    expect(voice(0).noteOff).toHaveBeenCalledOnce();
    adapter.destroy();
  });

  it('distinguishes sustained all-notes-off from immediate channel-local all-sound-off', () => {
    const { input, adapter, voice } = setup();

    input.send(0xb0, 64, 127);
    input.send(0x90, 60, 80);
    input.send(0x91, 67, 80);
    input.send(0xb0, 123, 0);
    expect(voice(0).noteOff).not.toHaveBeenCalled();
    expect(voice(1).noteOff).not.toHaveBeenCalled();

    input.send(0xb0, 120, 0);
    expect(voice(0).stop).toHaveBeenCalledOnce();
    expect(voice(1).stop).not.toHaveBeenCalled();

    input.send(0x90, 64, 80);
    input.send(0x80, 64, 0);
    expect(voice(2).noteOff).not.toHaveBeenCalled();
    input.send(0xb0, 64, 0);
    expect(voice(2).noteOff).toHaveBeenCalledOnce();
    adapter.destroy();
  });

  it('stops owned voices when the device disappears and detaches without closing the borrowed port', () => {
    const { input, audio, adapter, voice } = setup();

    input.send(0x90, 60, 127);
    input.send(0x91, 64, 127);
    input.change('disconnected', 'pending');
    expect(voice(0).stop).toHaveBeenCalledOnce();
    expect(voice(1).stop).toHaveBeenCalledOnce();
    input.send(0x90, 60, 127);
    expect(audio.play).toHaveBeenCalledTimes(2);

    input.change('connected', 'open');
    input.send(0x90, 60, 127);
    input.change('connected', 'closed');
    expect(voice(2).stop).toHaveBeenCalledOnce();

    input.change('connected', 'open');
    input.send(0x90, 64, 127);
    adapter.destroy();
    adapter.destroy();
    expect(voice(3).stop).toHaveBeenCalledOnce();
    input.send(0x90, 64, 127);
    expect(audio.play).toHaveBeenCalledTimes(4);
    expect(input.close).not.toHaveBeenCalled();
  });

  it('ignores malformed and unsupported messages', () => {
    const { audio, input, adapter } = setup();

    input.send(0x90, 60);
    input.send(0x90, 128, 120);
    input.send(0x90, 60, 255);
    input.send(0x90, 60, 40, 20);
    input.send(0xf8);
    input.send(0xb0, 99, 127);

    expect(audio.play).not.toHaveBeenCalled();
    adapter.destroy();
  });
});
