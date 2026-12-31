import type { AudioInstrument, AudioSystem } from '@codexo/exojs/audio';
import { describe, expect, it, vi } from 'vitest';

import { MidiInstrumentInput, type MidiInstrumentInputOptions } from '../../../src/audio/music/MidiInstrumentInput';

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

const setup = (options: MidiInstrumentInputOptions = {}) => {
  const input = new FakeMidiInput();
  const audio = {
    play: vi.fn((_instrument: AudioInstrument, _options: { note: number; noteVelocity: number }) => {
      const voice = {
        ended: false,
        noteOff: vi.fn(),
        stop: vi.fn(),
        setExpression: vi.fn(),
        onEnd: { add: vi.fn<(handler: () => void) => void>() },
      };

      voice.stop.mockImplementation(() => {
        voice.ended = true;
        voice.onEnd.add.mock.calls[0]?.[0]();
      });

      return voice;
    }),
  };
  const instrument = {} as AudioInstrument;
  const adapter = new MidiInstrumentInput(input as unknown as MIDIInput, audio as unknown as AudioSystem, instrument, options);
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

    expect(audio.play.mock.calls).toMatchObject([
      [instrument, { note: 60, noteVelocity: 1 }],
      [instrument, { note: 60, noteVelocity: 64 / 127 }],
    ]);
    expect(voice(0).noteOff).not.toHaveBeenCalled();
    expect(voice(1).noteOff).toHaveBeenCalledOnce();

    input.send(0xb0, 64, 63);
    expect(voice(0).noteOff).toHaveBeenCalledOnce();
    adapter.destroy();
  });

  it('applies channel-isolated bend, volume, expression and pan to active and later notes', () => {
    const { input, audio, adapter, voice } = setup({ pitchBendRange: 12 });
    input.send(0x90, 60, 127);
    input.send(0x91, 60, 127);
    input.send(0xe0, 127, 127);
    expect(voice(0).setExpression).toHaveBeenLastCalledWith({ pitchBend: 12 }, undefined, undefined);
    expect(voice(1).setExpression).not.toHaveBeenCalled();
    input.send(0xb0, 7, 100);
    input.send(0xb0, 11, 64);
    expect(voice(0).setExpression).toHaveBeenLastCalledWith({ expression: (100 * 64) / (127 * 127) }, undefined, undefined);
    input.send(0xb0, 10, 0);
    input.send(0x90, 64, 80);
    expect(audio.play.mock.calls[2]![1]).toMatchObject({ pitchBend: 12, pan: -1, expression: (100 * 64) / (127 * 127) });
    input.send(0xb0, 121, 0);
    expect(adapter.getPerformance(0)).toMatchObject({ pitchBend: 0, pan: -1, expression: 100 / 127, sustain: false });
    input.send(0xe0, 0, 0);
    expect(voice(2).setExpression).toHaveBeenLastCalledWith({ pitchBend: -12 }, undefined, undefined);
    adapter.destroy();
  });

  it('reports modulation, pressure and external clock without assuming musical or synthesis mappings', () => {
    const onControl = vi.fn();
    const onPressure = vi.fn();
    const onClock = vi.fn();
    const { input, audio, adapter } = setup({ channels: [0], onControl, onPressure, onClock });
    input.send(0x91, 60, 127);
    input.send(0xb1, 1, 127);
    input.send(0xb0, 1, 80);
    input.send(0xa0, 60, 50);
    input.send(0xd0, 90);
    input.send(0xfa);
    input.send(0xf8);
    input.send(0xf2, 1, 2);
    input.send(0xfc);
    input.send(0xf0, 1, 2);
    expect(audio.play).not.toHaveBeenCalled();
    expect(onControl).toHaveBeenCalledOnce();
    expect(onControl.mock.calls[0]![0]).toMatchObject({ channel: 0, controller: 1, value: 80 / 127 });
    expect(onPressure.mock.calls.map(call => call[0])).toMatchObject([
      { channel: 0, note: 60, pressure: 50 / 127 },
      { channel: 0, note: undefined, pressure: 90 / 127 },
    ]);
    expect(onClock.mock.calls.map(call => call[0])).toMatchObject([
      { type: 'start' },
      { type: 'clock' },
      { type: 'position', position: 257 },
      { type: 'stop' },
    ]);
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
