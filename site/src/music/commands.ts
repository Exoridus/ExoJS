import { type Clip, library, preset, type Project, score, track, validate } from './project';

const note = { track: 0, clip: 0, beat: 0, note: 0, duration: 1, velocity: 1 };
const schema = {
  get_project_summary: {},
  list_instruments: {},
  inspect_instrument: { track: 0 },
  inspect_track: { track: 0, offset: 0 },
  inspect_pattern: { track: 0, clip: 0, offset: 0 },
  inspect_note: { track: 0, clip: 0, index: 0 },
  save_project: {},
  reopen_project: {},
  undo: {},
  redo: {},
  validate_project: {},
  create_track: { instrument: '' },
  assign_instrument: { track: 0, instrument: '' },
  create_clip: { track: 0, start: 0, length: 4 },
  add_note: note,
  update_note: { ...note, index: 0 },
  set_tempo: { bpm: 120 },
  set_loop: { enabled: true, start: 0, end: 4 },
  set_track_mix: { track: 0, volume: 1, pan: 0, muted: false, solo: false },
  playback_control: { action: '' },
  export_project: {},
};
type Name = keyof typeof schema;
export type Command = { [K in Name]: { name: K } & (typeof schema)[K] }[Name];
export type Host = {
  read(): Project;
  edit(change: (p: Project) => void): void;
  transport(action: string): Promise<void>;
  save(): void;
  local(save: boolean): Promise<void>;
  undo(redo?: boolean): void;
  status(): { playing: string; beat: number; canUndo: boolean; canRedo: boolean; saved: boolean };
};

const indices = ['track', 'clip', 'index', 'offset'];

const parse = (name: Name, input: unknown): Command => {
  if (!input || typeof input !== 'object' || Array.isArray(input) || !Object.hasOwn(schema, name)) {
    throw Error('Invalid command');
  }

  const fields = Object.entries(schema[name]);

  if (Object.keys(input).length !== fields.length) {
    throw Error('Unexpected fields');
  }

  for (const [key, value] of fields) {
    const v = Reflect.get(input, key);

    if (
      !Object.hasOwn(input, key) ||
      typeof v !== typeof value ||
      (typeof v === 'string' && v.length > 80) ||
      (typeof v === 'number' && !Number.isFinite(v))
    ) {
      throw Error(`Invalid ${key}`);
    }

    if (indices.includes(key) && (!Number.isInteger(v) || v < 0)) {
      throw Error('Invalid index');
    }
  }

  return { name, ...input } as Command;
};

const inspectNote = (clip: Clip, index: number, tempo: ReturnType<typeof score>['tempo']) => {
  const n = clip.notes[index];

  if (!n) {
    throw Error('Unknown note');
  }

  const start = clip.start + n.beat;
  const gate = Math.max(0, Math.min(n.duration, clip.length - n.beat));

  return {
    index,
    note: n.note,
    beat: n.beat,
    duration: n.duration,
    velocity: n.velocity,
    playback: gate
      ? {
          beat: start,
          duration: gate,
          seconds: tempo.beatToTime(start),
          durationSeconds: tempo.beatToTime(start + gate) - tempo.beatToTime(start),
        }
      : null,
  };
};

export const execute = async (host: Host, c: Command) => {
  const p = host.read();

  if ('track' in c && !p.tracks[c.track]) {
    throw Error('Unknown track');
  }

  if ('clip' in c && !p.tracks[c.track].clips[c.clip]) {
    throw Error('Unknown pattern');
  }

  switch (c.name) {
    case 'get_project_summary':
      return {
        title: p.title,
        bpm: p.tempo[0].bpm,
        tempoChanges: p.tempo.length,
        loop: { enabled: p.loop, start: p.start, end: p.end },
        ...host.status(),
        tracks: p.tracks.map((t, track) => ({ track, name: t.name, instrument: t.instrument, clips: t.clips.length })),
      };
    case 'list_instruments':
      return { instruments: library };
    case 'inspect_instrument': {
      const t = p.tracks[c.track];

      return { name: t.instrument, roots: t.regions.map(r => r.rootNote) };
    }
    case 'inspect_track': {
      const t = p.tracks[c.track];

      return {
        track: c.track,
        name: t.name,
        instrument: t.instrument,
        volume: t.volume,
        pan: t.pan,
        muted: t.muted,
        solo: t.solo,
        count: t.clips.length,
        patterns: t.clips
          .slice(c.offset, c.offset + 32)
          .map((clip, i) => ({ clip: c.offset + i, start: clip.start, length: clip.length, notes: clip.notes.length })),
      };
    }
    case 'inspect_pattern':
    case 'inspect_note': {
      const clip = p.tracks[c.track].clips[c.clip];
      const { tempo } = score(p);
      const ref = { track: c.track, clip: c.clip };

      if (c.name === 'inspect_note') {
        return { ...ref, ...inspectNote(clip, c.index, tempo) };
      }

      return {
        ...ref,
        start: clip.start,
        length: clip.length,
        count: clip.notes.length,
        notes: clip.notes.slice(c.offset, c.offset + 32).map((_, i) => ({ ...ref, ...inspectNote(clip, c.offset + i, tempo) })),
      };
    }
    case 'save_project':
    case 'reopen_project':
      await host.local(c.name === 'save_project');
      break;
    case 'undo':
    case 'redo':
      if (!(c.name === 'undo' ? host.status().canUndo : host.status().canRedo)) {
        throw Error('History is empty');
      }

      host.undo(c.name === 'redo');
      break;
    case 'validate_project':
      validate(p);
      break;
    case 'playback_control':
      if (!['play', 'pause', 'stop'].includes(c.action)) {
        throw Error('Use play, pause or stop');
      }

      await host.transport(c.action);
      break;
    case 'export_project':
      host.save();
      break;
    default:
      host.edit(d => {
        switch (c.name) {
          case 'create_track':
            d.tracks.push(track(c.instrument, d.tracks.length));
            break;
          case 'assign_instrument':
            Object.assign(d.tracks[c.track], { instrument: c.instrument, regions: preset(c.instrument) });
            break;
          case 'set_tempo':
            d.tempo[0].bpm = c.bpm;
            break;
          case 'set_loop':
            d.loop = c.enabled;
            d.start = c.start;
            d.end = c.end;
            break;
          case 'set_track_mix':
            Object.assign(d.tracks[c.track], { volume: c.volume, pan: c.pan, muted: c.muted, solo: c.solo });
            break;
          case 'create_clip':
            d.tracks[c.track].clips.push({ start: c.start, length: c.length, notes: [] });
            break;
          case 'add_note':
          case 'update_note': {
            const clip = d.tracks[c.track].clips[c.clip];

            if (c.beat >= clip.length) {
              throw Error('Outside clip');
            }

            const n = { beat: c.beat, note: c.note, duration: c.duration, velocity: c.velocity };

            if (c.name === 'add_note') {
              clip.notes.push(n);
            } else {
              if (!clip.notes[c.index]) {
                throw Error('Unknown note');
              }

              clip.notes[c.index] = n;
            }

            break;
          }
        }
      });
  }

  return { ok: true, action: c.name, title: host.read().title, ...host.status() };
};

export interface Manager {
  registerTool(
    tool: { name: string; execute: (input: unknown) => Promise<unknown> },
    options: { signal: AbortSignal },
  ): Promise<void> | void;
}

const help: Partial<Record<Name, string>> = {
  inspect_track: 'List up to 32 patterns (clips) from offset. ',
  inspect_pattern:
    'List up to 32 notes from offset. Beat is clip-relative. Playback is absolute, clipped to the pattern, or null outside it. ',
  inspect_note: 'Read one note by track, clip and index. Reinspect indices after structural edits. ',
  update_note: 'Replace a note at the inspected index. Use clip-relative timing. ',
  set_tempo: 'Change the initial BPM, retaining later tempo changes. ',
  save_project: 'Overwrite the browser save slot. ',
  reopen_project: 'Replace the current session from the browser save slot. ',
  export_project: 'Download the current version 1 JSON project. ',
};

export const register = (host: Host, manager: Manager, draft: boolean, onError: (e: unknown) => void) => {
  const controller = new AbortController();
  const { signal } = controller;

  const install = async (name: Name) => {
    const fields = schema[name];
    const inputSchema = {
      type: 'object',
      properties: Object.fromEntries(
        Object.entries(fields).map(([k, v]) => [k, indices.includes(k) ? { type: 'integer', minimum: 0 } : { type: typeof v }]),
      ),
      required: Object.keys(fields),
      additionalProperties: false,
    };
    const readOnly = name.startsWith('inspect_') || ['get_project_summary', 'list_instruments', 'validate_project'].includes(name);
    const description = `${
      help[name] ?? ''
    }${name.replaceAll('_', ' ')} in ExoJS Music Studio. Zero-based indices, quarter-note beats, MIDI keys 0-127, velocity and volume 0-1. Playback actions are play, pause and stop.`;
    const details = { description, inputSchema, outputSchema: { type: 'object' } };
    const metadata = draft
      ? {
          naturalLanguageProperties: {
            ...details,
            annotations: { effectHint: readOnly ? 'none' : 'consequential', outputTrustHint: 'untrusted' },
          },
        }
      : { ...details, annotations: { readOnlyHint: readOnly, untrustedContentHint: true } };
    await manager.registerTool(
      {
        name,
        ...metadata,
        execute: async input => {
          signal.throwIfAborted();
          const command = parse(name, input);

          if (!readOnly && name !== 'reopen_project' && !window.confirm(`Allow ${name}? ${JSON.stringify(input)}`)) {
            throw Error('Declined');
          }

          signal.throwIfAborted();

          return execute(host, command);
        },
      },
      { signal },
    );
  };

  void Promise.all((Object.keys(schema) as Name[]).map(install)).catch(e => {
    if (!signal.aborted) {
      controller.abort();
      onError(e);
    }
  });

  return () => controller.abort();
};
