import { library, preset, type Project, track, validate } from './project';

const note = { track: 0, clip: 0, beat: 0, note: 0, duration: 1, velocity: 1 };
const schema = {
  get_project_summary: {},
  list_instruments: {},
  inspect_instrument: { track: 0 },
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
export type Host = { read(): Project; edit(change: (p: Project) => void): void; transport(action: string): Promise<void>; save(): void };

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

    if (['track', 'clip', 'index'].includes(key) && (!Number.isInteger(v) || v < 0)) {
      throw Error('Invalid index');
    }
  }

  return { name, ...input } as Command;
};

export const execute = async (host: Host, c: Command) => {
  const p = host.read();

  switch (c.name) {
    case 'get_project_summary':
      return {
        title: p.title,
        bpm: p.tempo[0].bpm,
        tracks: p.tracks.map(t => ({ name: t.name, instrument: t.instrument, clips: t.clips.length })),
      };
    case 'list_instruments':
      return { instruments: library };
    case 'inspect_instrument': {
      const t = p.tracks[c.track];

      return { name: t.instrument, roots: t.regions.map(r => r.rootNote) };
    }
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
            d.tempo = [{ beat: 0, bpm: c.bpm }];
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

  return { ok: true };
};

export interface Manager {
  registerTool(
    tool: { name: string; execute: (input: unknown) => Promise<unknown> },
    options: { signal: AbortSignal },
  ): Promise<void> | void;
}

export const register = (host: Host, manager: Manager, draft: boolean, onError: (e: unknown) => void) => {
  const controller = new AbortController();
  const { signal } = controller;

  const install = async (name: Name) => {
    const fields = schema[name];
    const inputSchema = {
      type: 'object',
      properties: Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, { type: typeof v }])),
      required: Object.keys(fields),
      additionalProperties: false,
    };
    const readOnly = ['get_project_summary', 'inspect_instrument', 'list_instruments', 'validate_project'].includes(name);
    const description = `${name.replaceAll('_', ' ')} in ExoJS Music Studio. Zero-based indices, quarter-note beats, MIDI keys 0-127, velocity and volume 0-1. Playback actions are play, pause and stop.`;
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

          if (!readOnly && !window.confirm(`Allow ${name}? ${JSON.stringify(input)}`)) {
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
