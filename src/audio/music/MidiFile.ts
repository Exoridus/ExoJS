import type { AssetFactory } from '#assets/AssetFactory';
import { binarySourceCodec } from '#assets/AssetSourceCodec';
import { AssetType } from '#assets/AssetType';
import { AudioInstrumentBank } from '#audio/AudioInstrumentBank';
import { midiFileFormat } from '#audio/formats/musicalFormats';

import { AudioTimeline } from './AudioTimeline';
import type { AudioTimelineOptions, AudioTimelineSource } from './audioTimelineTypes';
import { MidiFileError } from './MidiFileError';
import { type MusicalControlChange, MusicalSequence, type MusicalSequenceNote } from './MusicalSequence';
import { type MidiDiagnostic, type MidiReadOptions, type MidiTextEvent, type MidiTimeSignature, readMidiFile } from './readMidiFile';
import { TempoMap } from './TempoMap';
import { TimeSignatureMap } from './TimeSignatureMap';

/** Configures MIDI file decoding using the same read settings as the underlying parser. */
export type MidiFileOptions = MidiReadOptions;

/** Resolve a file's channel/program identity without assuming General MIDI sample coverage. */
export type MidiInstrumentResolver = (track: MidiTrack, index: number) => AudioTimelineSource | undefined;

/** Preserved channel automation in quarter-note beats, with normalized values. */
export interface MidiFileControlEvent {
  readonly beat: number;
  readonly type: 'controller' | 'pitch-bend' | 'channel-pressure' | 'key-pressure';
  /** Controller or key number; omitted for channel pressure and pitch bend. */
  readonly number?: number;
  /** Controllers/pressure in [0,1]; pitch bend in [-1,1]. */
  readonly value: number;
}

/** One native score track, partitioned by channel and program at note attack. */
export interface MidiTrack {
  readonly sourceTrack: number;
  /** Zero-based MIDI channel. Channel 9 conventionally addresses percussion. */
  readonly channel: number;
  readonly program: number;
  readonly bankMsb: number;
  readonly bankLsb: number;
  readonly percussion: boolean;
  readonly name: string;
  readonly controls: readonly MidiFileControlEvent[];
}

interface MutableTrack {
  sourceTrack: number;
  channel: number;
  program: number;
  bankMsb: number;
  bankLsb: number;
  percussion: boolean;
  name: string;
  notes: MusicalSequenceNote[];
}

interface Attack {
  tick: number;
  note: number;
  velocity: number;
  track: MutableTrack;
}

/**
 * A bounded Standard MIDI File import. Playback uses the ordinary native score
 * and timeline; this resource creates no audio context, timer or sample cache.
 */
export class MidiFile {
  public static get assetType(): MidiFileAssetType {
    return midiFileType;
  }

  public readonly format: 0 | 1;
  public readonly ticksPerQuarter: number;
  public readonly sourceTrackCount: number;
  /**
   * Pedal is compiled into note gates in file event order; raw CCs remain in
   * {@link tracks}. Release samples follow these gates. Physical key-up
   * articulations and implicit legato are not inferred.
   */
  public readonly sequence: MusicalSequence;
  public readonly tracks: readonly MidiTrack[];
  public readonly timeSignatures: readonly MidiTimeSignature[];
  public readonly text: readonly MidiTextEvent[];
  public readonly diagnostics: readonly MidiDiagnostic[];

  public constructor(input: ArrayBuffer | Uint8Array, options: MidiFileOptions = {}) {
    const parsed = readMidiFile(input, options);
    this.format = parsed.format;
    this.ticksPerQuarter = parsed.ticksPerQuarter;
    this.sourceTrackCount = parsed.trackCount;
    this.timeSignatures = Object.freeze([...parsed.timeSignatures]);
    this.text = Object.freeze([...parsed.text]);
    const diagnostics = parsed.diagnostics;
    const diagnosticKinds = new Set(diagnostics.map(item => `${item.track}:${item.code}`));

    const diagnose = (code: string, message: string, track: number, tick: number, offset = 0): void => {
      const key = `${track}:${code}`;

      if (!diagnosticKinds.has(key) && diagnostics.length < 256) {
        diagnosticKinds.add(key);
        diagnostics.push(Object.freeze({ code, message, track, tick, offset }));
      }
    };

    const channels = Array.from({ length: 16 }, () => ({
      program: 0,
      pendingMsb: 0,
      pendingLsb: 0,
      bankMsb: 0,
      bankLsb: 0,
      volume: 1,
      expression: 1,
      bend: 0,
      bendSemitones: 2,
      bendCents: 0,
      rpnMsb: 127,
      rpnLsb: 127,
      pedal: false,
      sustained: [] as Attack[],
      controls: [] as MidiFileControlEvent[],
      automation: [] as MusicalControlChange[],
    }));
    const groups = new Map<string, MutableTrack>();
    const held = new Map<number, { values: Attack[]; cursor: number }>();

    const finish = (attack: Attack, tick: number): void => {
      if (tick <= attack.tick) {
        diagnose('zero-duration', 'Zero-duration notes were omitted.', attack.track.sourceTrack, tick);

        return;
      }

      attack.track.notes.push({
        beat: attack.tick / parsed.ticksPerQuarter,
        duration: (tick - attack.tick) / parsed.ticksPerQuarter,
        note: attack.note,
        velocity: attack.velocity,
      });
    };

    const releaseNote = (attack: Attack, channel: number, tick: number): void => {
      const state = channels[channel]!;

      if (state.pedal) {
        state.sustained.push(attack);
      } else {
        finish(attack, tick);
      }
    };

    const releaseSustained = (channel: number, tick: number): void => {
      const sustained = channels[channel]!.sustained;

      for (const attack of sustained) {
        finish(attack, tick);
      }

      sustained.length = 0;
    };

    const releaseChannel = (channel: number, tick: number, force = false): void => {
      for (let note = 0; note < 128; note++) {
        const key = channel * 128 + note;
        const queue = held.get(key);

        if (queue) {
          for (let index = queue.cursor; index < queue.values.length; index++) {
            if (force) {
              finish(queue.values[index]!, tick);
            } else {
              releaseNote(queue.values[index]!, channel, tick);
            }
          }

          held.delete(key);
        }
      }

      if (force) {
        releaseSustained(channel, tick);
      }
    };

    const appendBend = (channel: number, beat: number, offset: number): void => {
      const state = channels[channel]!;
      const pitchBend = state.bend * (state.bendSemitones + state.bendCents / 100);

      if (Math.abs(pitchBend) > 48) {
        throw new MidiFileError(`pitch bend ${pitchBend} semitones exceeds the native [-48, 48] semitone range`, offset);
      }

      state.automation.push({ beat, pitchBend });
    };

    let visited = 0;

    for (const event of parsed.events) {
      if ((visited++ & 1023) === 0) {
        options.signal?.throwIfAborted();
      }

      const channel = event.status & 15;
      const state = channels[channel]!;
      const family = event.status & 0xf0;
      const beat = event.tick / parsed.ticksPerQuarter;

      if (family === 0x90 && event.second > 0) {
        const id = `${event.track}:${channel}:${state.bankMsb}:${state.bankLsb}:${state.program}`;
        let track = groups.get(id);

        if (!track) {
          if (groups.size >= 4096) {
            throw new MidiFileError('expanded score exceeds 4096 channel/program tracks', event.offset);
          }

          track = {
            sourceTrack: event.track,
            channel,
            program: state.program,
            bankMsb: state.bankMsb,
            bankLsb: state.bankLsb,
            percussion: channel === 9,
            name:
              parsed.trackNames[event.track] === '' ? `Track ${event.track + 1}, channel ${channel + 1}` : parsed.trackNames[event.track]!,
            notes: [],
          };
          groups.set(id, track);
        }

        const key = channel * 128 + event.first;
        let queue = held.get(key);

        if (!queue) {
          queue = { values: [], cursor: 0 };
          held.set(key, queue);
        }

        queue.values.push({ tick: event.tick, note: event.first, velocity: event.second / 127, track });
      } else if (family === 0x80 || family === 0x90) {
        const key = channel * 128 + event.first;
        const queue = held.get(key);
        const attack = queue?.values[queue.cursor];

        if (attack && queue) {
          releaseNote(attack, channel, event.tick);
          queue.cursor++;

          if (queue.cursor === queue.values.length) {
            held.delete(key);
          } else if (queue.cursor >= 1024 && queue.cursor * 2 >= queue.values.length) {
            queue.values = queue.values.slice(queue.cursor);
            queue.cursor = 0;
          }
        } else {
          diagnose(
            'unmatched-note-off',
            'A note-off without a held matching channel/key was ignored.',
            event.track,
            event.tick,
            event.offset,
          );
        }
      } else if (family === 0xc0) {
        state.program = event.first;
        state.bankMsb = state.pendingMsb;
        state.bankLsb = state.pendingLsb;
      } else if (family === 0xb0) {
        state.controls.push(Object.freeze({ beat, type: 'controller', number: event.first, value: event.second / 127 }));

        switch (event.first) {
          case 0:
            state.pendingMsb = event.second;
            break;
          case 32:
            state.pendingLsb = event.second;
            break;
          case 64:
            state.pedal = event.second >= 64;

            if (!state.pedal) {
              releaseSustained(channel, event.tick);
            }

            break;
          case 120:
            releaseChannel(channel, event.tick, true);
            diagnose(
              'all-sound-off',
              'All Sound Off releases native envelopes; immediate sample truncation is not inferred.',
              event.track,
              event.tick,
              event.offset,
            );
            break;
          case 121:
            state.pedal = false;
            releaseSustained(channel, event.tick);
            state.expression = 1;
            state.bend = 0;
            state.rpnMsb = 127;
            state.rpnLsb = 127;
            state.automation.push({ beat, expression: state.volume, pitchBend: 0 });
            break;
          case 123:
            releaseChannel(channel, event.tick);
            break;
          case 1:
            diagnose(
              'modulation',
              'Modulation is retained as metadata; the sample instrument does not infer a vibrato oscillator.',
              event.track,
              event.tick,
              event.offset,
            );
            break;
          case 7:
            state.volume = event.second / 127;
            state.automation.push({ beat, expression: state.volume * state.expression });
            break;
          case 10:
            state.automation.push({ beat, pan: (event.second - 64) / (event.second >= 64 ? 63 : 64) });
            break;
          case 11:
            state.expression = event.second / 127;
            state.automation.push({ beat, expression: state.volume * state.expression });
            break;
          case 6:
          case 38:
            if (state.rpnMsb === 0 && state.rpnLsb === 0) {
              if (event.first === 6) {
                state.bendSemitones = event.second;
              } else {
                state.bendCents = event.second;
              }

              appendBend(channel, beat, event.offset);
            } else {
              diagnose(
                'rpn',
                'Only registered parameter 0 (pitch-bend sensitivity) is interpreted.',
                event.track,
                event.tick,
                event.offset,
              );
            }

            break;
          case 100:
            state.rpnLsb = event.second;
            break;
          case 101:
            state.rpnMsb = event.second;
            break;
          case 98:
          case 99:
            // Either NRPN selector switches the active parameter family. Its
            // Data Entry must never mutate a previously selected RPN 0.
            state.rpnMsb = 127;
            state.rpnLsb = 127;
            diagnose('nrpn', 'Non-registered parameters are retained as metadata.', event.track, event.tick, event.offset);
            break;
          default:
            diagnose(
              `controller-${event.first}`,
              `Controller ${event.first} is retained as metadata.`,
              event.track,
              event.tick,
              event.offset,
            );
        }
      } else if (family === 0xe0) {
        const value = event.first + event.second * 128;
        state.bend = (value - 8192) / (value >= 8192 ? 8191 : 8192);
        state.controls.push(Object.freeze({ beat, type: 'pitch-bend', value: state.bend }));
        appendBend(channel, beat, event.offset);
      } else if (family === 0xa0 || family === 0xd0) {
        state.controls.push(
          Object.freeze({
            beat,
            type: family === 0xa0 ? 'key-pressure' : 'channel-pressure',
            ...(family === 0xa0 ? { number: event.first } : {}),
            value: (family === 0xa0 ? event.second : event.first) / 127,
          }),
        );
        diagnose('pressure', 'Aftertouch is retained as metadata; no articulation is inferred.', event.track, event.tick, event.offset);
      }
    }

    for (const queue of held.values()) {
      for (let index = queue.cursor; index < queue.values.length; index++) {
        const attack = queue.values[index]!;
        finish(attack, parsed.lastTick);
        diagnose('unclosed-note', 'A held note without note-off was closed at the file end.', attack.track.sourceTrack, parsed.lastTick);
      }
    }

    for (let channel = 0; channel < channels.length; channel++) {
      releaseSustained(channel, parsed.lastTick);
    }

    const ordered = [...groups.values()];
    const expandedControls = ordered.reduce((total, track) => total + channels[track.channel]!.automation.length, 0);

    if (expandedControls > (options.maxEvents ?? 500_000)) {
      throw new MidiFileError('channel automation expansion exceeds the configured event limit', 0);
    }

    const controls = channels.map(channel => Object.freeze(channel.controls));
    const meters = parsed.timeSignatures.map(({ beat, numerator, denominator }) => ({ beat, numerator, denominator }));

    if (meters[0]?.beat !== 0) {
      meters.unshift({ beat: 0, numerator: 4, denominator: 4 });
    }

    this.sequence = new MusicalSequence({
      tempo: new TempoMap(parsed.tempos),
      timeSignatures: new TimeSignatureMap(meters),
      length: parsed.lastTick / parsed.ticksPerQuarter,
      tracks: ordered.map(track => ({
        name: track.name,
        notes: track.notes,
        controls: channels[track.channel]!.automation,
      })),
    });
    this.tracks = Object.freeze(
      ordered.map(({ notes: _notes, ...track }) =>
        Object.freeze({
          ...track,
          controls: controls[track.channel]!,
        }),
      ),
    );
    this.diagnostics = Object.freeze(diagnostics);
    Object.freeze(this);
  }

  /** Parse format 0/1 using PPQ time division; malformed input fails with a byte offset. */
  public static parse(input: ArrayBuffer | Uint8Array, options: MidiFileOptions = {}): MidiFile {
    return new MidiFile(input, options);
  }

  /**
   * Bind imported tracks directly to a native timeline. Bank keys are `msb:lsb:program`,
   * or numeric programs for melodic bank zero. Percussion requires the explicit key
   * `percussion:msb:lsb:program`, or an application-owned resolver.
   */
  public createTimeline(
    instruments: AudioInstrumentBank | MidiInstrumentResolver,
    options: Pick<AudioTimelineOptions, 'loop' | 'seed'> = {},
  ): AudioTimeline {
    const sources = this.tracks.map((track, index) => {
      const key = `${track.percussion ? 'percussion:' : ''}${track.bankMsb}:${track.bankLsb}:${track.program}`;
      const source =
        instruments instanceof AudioInstrumentBank
          ? (instruments.get(key) ??
            (!track.percussion && track.bankMsb === 0 && track.bankLsb === 0 ? instruments.get(track.program) : undefined))
          : instruments(track, index);

      if (!source) {
        throw new MidiFileError(`no instrument bound for channel ${track.channel + 1}, bank/program ${key}`, 0);
      }

      return source;
    });

    return AudioTimeline.fromSequence(this.sequence, sources, options);
  }
}

/** Native Loader integration for `.mid` and `.midi`, without an independent registry. */
export class MidiFileAssetType extends AssetType<ArrayBuffer, MidiFile> {
  public readonly id = midiFileFormat.id;
  public override readonly extensions = midiFileFormat.extensions;
  public override readonly _token = MidiFile;
  public override readonly codec = binarySourceCodec;

  public createFactory(): AssetFactory<ArrayBuffer, MidiFile> {
    return {
      reload: 'value',
      create: (bytes, context) => Promise.resolve(MidiFile.parse(bytes, context.signal ? { signal: context.signal } : {})),
    };
  }
}

export const midiFileType = new MidiFileAssetType();
