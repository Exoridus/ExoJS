import { MidiFileError } from './MidiFileError';

export interface MidiReadOptions {
  /** Maximum encoded file size. Default 16 MiB. */
  readonly maxBytes?: number;
  /** Maximum events, including metadata and skipped SysEx. Default 500,000. */
  readonly maxEvents?: number;
  /** Maximum track chunks. Default 256. */
  readonly maxTracks?: number;
  readonly signal?: AbortSignal;
}

/** Locates a MIDI parsing issue by track, tick or byte offset when available. */
export interface MidiDiagnostic {
  readonly code: string;
  readonly message: string;
  readonly track: number;
  readonly tick: number;
  readonly offset: number;
}

/** Records a meter change at a beat, including metronome timing and the written note division. */
export interface MidiTimeSignature {
  readonly beat: number;
  readonly numerator: number;
  readonly denominator: number;
  /** MIDI clocks per metronome click; this is not necessarily a quarter note. */
  readonly clocksPerClick: number;
  /** Supported notation uses eight notated 32nd notes per MIDI quarter note. */
  readonly thirtySecondsPerQuarter: number;
}

/** Associates text metadata with its track, beat and event kind. */
export interface MidiTextEvent {
  readonly beat: number;
  readonly track: number;
  readonly kind: 'text' | 'copyright' | 'name' | 'instrument' | 'lyric' | 'marker' | 'cue';
  readonly text: string;
}

export interface MidiChannelEvent {
  readonly tick: number;
  readonly track: number;
  readonly order: number;
  readonly offset: number;
  readonly status: number;
  readonly first: number;
  readonly second: number;
}

export interface ReadMidiFile {
  readonly format: 0 | 1;
  readonly ticksPerQuarter: number;
  readonly trackCount: number;
  readonly lastTick: number;
  readonly events: readonly MidiChannelEvent[];
  readonly tempos: ReadonlyArray<{ readonly beat: number; readonly bpm: number }>;
  readonly timeSignatures: readonly MidiTimeSignature[];
  readonly text: readonly MidiTextEvent[];
  readonly trackNames: readonly string[];
  readonly diagnostics: MidiDiagnostic[];
}

const bound = (value: number | undefined, fallback: number, label: string): number => {
  const limit = value ?? fallback;

  if (!Number.isSafeInteger(limit) || limit < 1) {
    throw new RangeError(`${label} must be a positive safe integer.`);
  }

  return limit;
};

/** Reads bounded SMF chunks; all times remain integer ticks until conversion. */
export const readMidiFile = (input: ArrayBuffer | Uint8Array, options: MidiReadOptions = {}): ReadMidiFile => {
  options.signal?.throwIfAborted();
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const maxBytes = bound(options.maxBytes, 16 * 1024 * 1024, 'MIDI byte limit');
  const maxEvents = bound(options.maxEvents, 500_000, 'MIDI event limit');
  const maxTracks = bound(options.maxTracks, 256, 'MIDI track limit');

  if (bytes.byteLength > maxBytes) {
    throw new MidiFileError(`file exceeds ${maxBytes} bytes`, 0);
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let position = 0;
  let limit = bytes.length;
  let eventCount = 0;

  const fail = (message: string): never => {
    throw new MidiFileError(message, position);
  };

  const requireBytes = (count: number): void => {
    if (count < 0 || count > limit - position) {
      fail('truncated chunk or event');
    }
  };

  const byte = (): number => {
    requireBytes(1);

    return bytes[position++]!;
  };

  const word = (): number => {
    requireBytes(2);
    const value = view.getUint16(position);
    position += 2;

    return value;
  };

  const dword = (): number => {
    requireBytes(4);
    const value = view.getUint32(position);
    position += 4;

    return value;
  };

  const tag = (): string => String.fromCharCode(byte(), byte(), byte(), byte());

  const variable = (): number => {
    let value = 0;

    for (let index = 0; index < 4; index++) {
      const current = byte();
      value = value * 128 + (current & 127);

      if (current < 128) {
        return value;
      }
    }

    return fail('variable-length quantity exceeds four bytes');
  };

  const data = (): number => {
    const value = byte();

    if (value >= 128) {
      fail('channel data byte has its status bit set');
    }

    return value;
  };

  if (tag() !== 'MThd') {
    fail('expected an MThd header (RIFF/RMID is not supported)');
  }

  const headerLength = dword();
  requireBytes(headerLength);

  if (headerLength < 6) {
    fail('header must contain at least six bytes');
  }

  const headerEnd = position + headerLength;
  const format = word();
  const trackCount = word();
  const division = word();

  if (format !== 0 && format !== 1) {
    fail(`format ${format} is unsupported; use a synchronous format 0 or 1 file`);
  }

  if (trackCount < 1 || trackCount > maxTracks || (format === 0 && trackCount !== 1)) {
    fail('invalid or excessive track count');
  }

  if ((division & 0x8000) !== 0) {
    fail('SMPTE time division is unsupported; export ticks per quarter note');
  }

  if (division === 0) {
    fail('ticks per quarter note must be positive');
  }

  position = headerEnd;
  const events: MidiChannelEvent[] = [];
  const tempoEvents: Array<{ tick: number; order: number; bpm: number }> = [];
  const meterEvents: Array<MidiTimeSignature & { tick: number; order: number }> = [];
  const text: MidiTextEvent[] = [];
  const trackNames: string[] = [];
  const diagnostics: MidiDiagnostic[] = [];
  const diagnosticKinds = new Set<string>();

  const diagnose = (code: string, message: string, track: number, tick: number, offset: number): void => {
    const key = `${track}:${code}`;

    if (!diagnosticKinds.has(key) && diagnostics.length < 256) {
      diagnosticKinds.add(key);
      diagnostics.push(Object.freeze({ code, message, track, tick, offset }));
    }
  };

  let lastTick = 0;
  let track = 0;

  while (position < bytes.length) {
    limit = bytes.length;
    const chunk = tag();
    const length = dword();
    requireBytes(length);
    const end = position + length;

    if (chunk !== 'MTrk') {
      diagnose('unknown-chunk', `Skipped ${chunk} chunk.`, track, 0, position - 8);
      position = end;
      continue;
    }

    if (track >= trackCount) {
      fail('more track chunks than the header declares');
    }

    limit = end;
    let tick = 0;
    let running = 0;
    let ended = false;
    trackNames.push('');

    while (position < end) {
      const offset = position;
      tick += variable();

      if (!Number.isSafeInteger(tick)) {
        fail('tick position exceeds safe integer precision');
      }

      lastTick = Math.max(lastTick, tick);

      if (++eventCount > maxEvents) {
        fail(`event count exceeds ${maxEvents}`);
      }

      if (eventCount % 1024 === 0) {
        options.signal?.throwIfAborted();
      }

      let status = byte();

      if (status < 128) {
        if (running === 0) {
          fail('data byte without channel running status');
        }

        position--;
        status = running;
      }

      if (status < 0xf0) {
        running = status;
        const family = status & 0xf0;
        const first = data();
        const second = family === 0xc0 || family === 0xd0 ? 0 : data();
        events.push({ tick, track, order: eventCount, offset, status, first, second });
        continue;
      }

      running = 0;

      if (status === 0xf0 || status === 0xf7) {
        const size = variable();
        requireBytes(size);
        position += size;
        diagnose('sysex', 'System-exclusive data was skipped; no device configuration or permission is requested.', track, tick, offset);
        continue;
      }

      if (status !== 0xff) {
        fail(`unsupported system status 0x${status.toString(16)}`);
      }

      const type = byte();
      const size = variable();
      requireBytes(size);
      const payload = position;
      position += size;

      if (type === 0x2f) {
        if (size !== 0) {
          fail('end-of-track metadata must be empty');
        }

        ended = true;

        if (position !== end) {
          diagnose('after-end', 'Bytes after the end-of-track event were ignored.', track, tick, offset);
        }

        position = end;
      } else if (type === 0x51) {
        if (size !== 3) {
          fail('tempo metadata must contain three bytes');
        }

        const microseconds = bytes[payload]! * 65536 + bytes[payload + 1]! * 256 + bytes[payload + 2]!;

        if (microseconds === 0) {
          fail('tempo microseconds per quarter note must be positive');
        }

        tempoEvents.push({ tick, order: eventCount, bpm: 60_000_000 / microseconds });

        if (format === 1 && track !== 0) {
          diagnose('tempo-outside-conductor', 'Tempo outside track zero was merged in stable track order.', track, tick, offset);
        }
      } else if (type === 0x58) {
        if (size !== 4 || bytes[payload] === 0 || bytes[payload]! > 64 || bytes[payload + 1]! > 7) {
          fail('invalid or unsupported time-signature metadata');
        }

        if (bytes[payload + 3] !== 8) {
          throw new MidiFileError('time signatures require eight notated 32nd notes per MIDI quarter note', offset);
        }

        meterEvents.push({
          tick,
          order: eventCount,
          beat: tick / division,
          numerator: bytes[payload]!,
          denominator: 2 ** bytes[payload + 1]!,
          clocksPerClick: bytes[payload + 2]!,
          thirtySecondsPerQuarter: bytes[payload + 3]!,
        });
      } else if (type >= 1 && type <= 7) {
        const kinds = ['text', 'copyright', 'name', 'instrument', 'lyric', 'marker', 'cue'] as const;
        const decoded = new TextDecoder().decode(bytes.subarray(payload, payload + Math.min(size, 4096)));
        text.push(Object.freeze({ beat: tick / division, track, kind: kinds[type - 1]!, text: decoded }));

        if (type === 3) {
          trackNames[track] = decoded;
        }

        if (size > 4096) {
          diagnose('text-truncated', 'Text metadata was limited to 4096 bytes.', track, tick, offset);
        }
      } else {
        diagnose(`meta-${type}`, `Metadata 0x${type.toString(16)} is not interpreted.`, track, tick, offset);
      }
    }

    if (!ended) {
      diagnose('missing-end', 'Track ended at its chunk boundary without end-of-track metadata.', track, tick, end);
    }

    track++;
  }

  if (track !== trackCount) {
    fail('fewer track chunks than the header declares');
  }

  const byTime = (first: { tick: number; order: number }, second: { tick: number; order: number }): number =>
    first.tick - second.tick || first.order - second.order;
  tempoEvents.sort(byTime);
  meterEvents.sort(byTime);
  events.sort(byTime);
  const tempos: Array<{ beat: number; bpm: number }> = [{ beat: 0, bpm: 120 }];

  for (const event of tempoEvents) {
    const change = { beat: event.tick / division, bpm: event.bpm };

    if (tempos.at(-1)!.beat === change.beat) {
      tempos[tempos.length - 1] = change;
    } else {
      tempos.push(change);
    }
  }

  const timeSignatures: MidiTimeSignature[] = [];

  for (const { tick: _tick, order: _order, ...event } of meterEvents) {
    if (timeSignatures.at(-1)?.beat === event.beat) {
      timeSignatures[timeSignatures.length - 1] = Object.freeze(event);
    } else {
      timeSignatures.push(Object.freeze(event));
    }
  }

  return {
    format: format as 0 | 1,
    ticksPerQuarter: division,
    trackCount,
    lastTick,
    events,
    tempos,
    timeSignatures,
    text,
    trackNames,
    diagnostics,
  };
};
