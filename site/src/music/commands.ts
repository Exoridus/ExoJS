import type { AuditionBridge } from './audition';
import { hasClipOverlap, shift } from './editing';
import { type Clip, compileNotes, library, type Note, preset, type Project, score, track, validate } from './project';

const note = { track: 0, clip: 0, beat: 0, note: 0, duration: 1, velocity: 1 };
const schema = {
  get_project_summary: {},
  select_revision: { revision: 0, target: '' },
  capture_audio: { revision: 0, start: 0, end: 0, tracks: 'master' },
  inspect_harmony: { start: 0, end: 4, offset: 0 },
  inspect_range: { track: 0, start: 0, end: 0, offset: 0 },
  list_instruments: {},
  inspect_instrument: { track: 0 },
  inspect_track: { track: 0, offset: 0 },
  inspect_pattern: { track: 0, clip: 0, offset: 0 },
  inspect_note: { track: 0, clip: 0, index: 0 },
  inspect_selection: {},
  select_track: { track: 0, mode: '' },
  select_clip: { track: 0, clip: 0, mode: '' },
  select_note: { track: 0, clip: 0, index: 0, mode: '' },
  select_time: { start: 0, end: 4, first: 0, last: 0 },
  edit_selection: { action: '' },
  move_selection: { beats: 0, steps: 0, resize: false },
  seek: { beat: 0 },
  repeat_selection: { enabled: false },
  set_expression: { track: 0, beat: 0, value: 1, transition: 0 },
  remove_expression: { track: 0, beat: 0 },
  set_tempo_point: { beat: 0, bpm: 120 },
  remove_tempo_point: { beat: 0 },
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
const extra = {
  remove_note: { track: 0, clip: 0, index: 0 },
  arrange_clip: { track: 0, clip: 0, start: 0, length: 4 },
  shape_phrase: { track: 0, clip: 0, start: 0, end: 4, low: 0, high: 127, offsetBeats: 0, transpose: 0, gate: 1, fromGain: 1, toGain: 1 },
  transform_phrase: { track: 0, clip: 0, start: 0, end: 4, transpose: 0, offsetBeats: 0, gain: 1 },
};
const fields = { ...schema, ...extra };
type Flat = { [K in keyof typeof fields]: { name: K } & (typeof fields)[K] };
const edits = [
  'create_track',
  'assign_instrument',
  'create_clip',
  'arrange_clip',
  'add_note',
  'update_note',
  'remove_note',
  'transform_phrase',
  'shape_phrase',
  'set_track_mix',
  'set_expression',
  'remove_expression',
  'set_tempo_point',
  'remove_tempo_point',
] as const;
export type ScoreEdit = Flat[(typeof edits)[number]];
type Batch = { name: 'edit_score'; revision: number; changes: ScoreEdit[] };
export type Command =
  | Flat[Exclude<keyof typeof schema, 'capture_audio'>]
  | (Flat['capture_audio'] & { mode?: 'live' | 'offline'; version?: 'A' | 'B' })
  | Batch;
type Name = Command['name'];
export type EditCommand = Extract<
  Command,
  {
    name:
      | 'select_track'
      | 'select_clip'
      | 'select_note'
      | 'select_time'
      | 'edit_selection'
      | 'move_selection'
      | 'seek'
      | 'repeat_selection';
  }
>;
export type Host = {
  bridge?: AuditionBridge;
  dispatch(c: EditCommand): void;
  read(): Project;
  edit(change: (p: Project) => void, mode?: string): void;
  transport(action: string): Promise<void>;
  save(): void;
  local(save: boolean): Promise<void>;
  undo(redo?: boolean): void;
  status(): { revision?: number; playing: string; beat: number; canUndo: boolean; canRedo: boolean; saved: boolean };
};

const indices = ['track', 'clip', 'index', 'offset', 'first', 'last', 'revision'];

const parse = <K extends keyof Flat>(name: K, input: unknown): Flat[K] => {
  if (!input || typeof input !== 'object' || Array.isArray(input) || !Object.hasOwn(fields, name)) {
    throw Error('Invalid command');
  }

  const expected = Object.entries(fields[name]);

  if (Object.keys(input).length !== expected.length) {
    throw Error('Unexpected fields');
  }

  for (const [key, value] of expected) {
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

  return { name, ...input } as Flat[K];
};

const inspectNote = (clip: Clip, index: number, tempo: ReturnType<typeof score>['tempo'], timing: Map<Note, Note>) => {
  const n = clip.notes[index];

  if (!n) {
    throw Error('Unknown note');
  }

  const event = timing.get(n);
  const start = event?.beat ?? 0;
  const gate = event?.duration ?? 0;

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

const harmony = (p: Project, start: number, end: number, offset: number) => {
  const { tracks, tempo } = score(p);
  const solo = p.tracks.some(t => t.solo);
  // Adding a gate to its onset can round past the next attack (0.1 + 0.2 vs 0.3).
  const epsilon = 1e-9;
  const boundaries = new Set<number>();
  const events = tracks.flatMap((t, track) => {
    const part = p.tracks[track];

    if (part.muted || (solo && !part.solo)) {
      return [];
    }

    return t.notes
      .filter(n => n.beat < end && n.beat + n.duration > start)
      .map(n => {
        const off = n.beat + n.duration;
        boundaries.add(Math.max(start, n.beat));
        boundaries.add(Math.min(end, off));

        return { track, note: n.note, beat: n.beat, off };
      });
  });
  events.sort((a, b) => a.note - b.note);
  const beats = [start];

  for (const beat of [...boundaries].sort((a, b) => a - b)) {
    if (beat > beats.at(-1)! + epsilon && beat < end - epsilon) {
      beats.push(beat);
    }
  }

  beats.push(end);
  const count = beats.length - 1;
  const frames = beats.slice(offset, Math.min(count, offset + 32)).map((beat, i) => {
    const attacks: number[][] = [],
      held: number[][] = [],
      intervals: number[] = [];
    let bass: number | undefined;

    for (const n of events) {
      if (n.beat > beat + epsilon || n.off <= beat + epsilon) {
        continue;
      }

      if (attacks.length + held.length >= 32) {
        throw Error('More than 32 simultaneous notes. Solo fewer parts.');
      }

      (Math.abs(n.beat - beat) <= epsilon ? attacks : held).push([n.track, n.note]);

      if (bass === undefined) {
        bass = n.note;
      } else {
        intervals.push(n.note - bass);
      }
    }

    return [beat, beats[offset + i + 1] - beat, tempo.beatToTime(beat), attacks, held, intervals] as const;
  });

  return { count, columns: ['beat', 'duration', 'seconds', 'attacks', 'held', 'intervals'], frames };
};

const applyEdit = (d: Project, c: ScoreEdit | Flat['set_loop' | 'set_tempo'], changed?: (n: Note) => void) => {
  switch (c.name) {
    case 'arrange_clip': {
      const clip = d.tracks[c.track]?.clips[c.clip];

      if (!clip) {
        throw Error('Unknown clip');
      }

      if (hasClipOverlap(d.tracks[c.track], c.start, c.start + c.length, new Set([clip]))) {
        throw Error('Clip would overlap another clip on this track');
      }

      const selection = { kind: 'clips' as const, items: [{ track: c.track, clip: c.clip }] };
      const resize = c.length - clip.length;

      if (resize < 0) {
        shift(d, selection, resize, 0, true);
      }

      if (c.start !== clip.start) {
        shift(d, selection, c.start - clip.start, 0);
      }

      if (resize > 0) {
        shift(d, selection, resize, 0, true);
      }

      break;
    }
    case 'remove_note': {
      const clip = d.tracks[c.track]?.clips[c.clip];

      if (!clip?.notes[c.index]) {
        throw Error('Unknown note');
      }

      clip.notes.splice(c.index, 1);
      break;
    }
    case 'shape_phrase':
    case 'transform_phrase': {
      const clip = d.tracks[c.track]?.clips[c.clip];

      if (!clip || c.start < 0 || c.end > clip.length || c.start >= c.end || !Number.isInteger(c.transpose)) {
        throw Error('Invalid phrase');
      }

      if (
        c.name === 'shape_phrase' &&
        (!Number.isInteger(c.low) ||
          !Number.isInteger(c.high) ||
          c.low < 0 ||
          c.high > 127 ||
          c.low > c.high ||
          c.gate <= 0 ||
          c.fromGain <= 0 ||
          c.toGain <= 0)
      ) {
        throw Error('Invalid phrase shape');
      }

      let count = 0;

      for (const n of clip.notes) {
        if (n.beat < c.start || n.beat >= c.end) {
          continue;
        }

        if (c.name === 'shape_phrase') {
          if (n.note < c.low || n.note > c.high) {
            continue;
          }

          if (n.tie) {
            throw Error('Shape untied notes only');
          }

          n.duration *= c.gate;
          n.velocity *= c.fromGain + (c.toGain - c.fromGain) * ((n.beat - c.start) / (c.end - c.start));
        } else {
          n.velocity *= c.gain;
        }

        n.note += c.transpose;
        n.beat += c.offsetBeats;
        changed?.(n);

        if (++count > 256 || n.beat < 0 || n.beat >= clip.length) {
          throw Error('Phrase exceeds bounds');
        }
      }

      if (!count) {
        throw Error('Empty phrase');
      }

      break;
    }
    case 'create_track':
      d.tracks.push(track(c.instrument, d.tracks.length));
      break;
    case 'assign_instrument':
      if (d.tracks[c.track].name === d.tracks[c.track].instrument) {
        d.tracks[c.track].name = c.instrument;
      }

      Object.assign(d.tracks[c.track], { instrument: c.instrument, regions: preset(c.instrument) });
      break;
    case 'set_expression':
    case 'remove_expression': {
      if (
        c.beat < 0 ||
        c.beat > 4096 ||
        (c.name === 'set_expression' && (c.value < 0 || c.value > 1 || c.transition < 0 || c.beat + c.transition > 4096))
      ) {
        throw Error('Invalid expression');
      }

      const t = d.tracks[c.track];
      const found = t.controls.some(v => v.beat === c.beat && v.expression !== undefined);

      if (c.name === 'remove_expression' && !found) {
        throw Error('No expression point at this beat');
      }

      const initial = t.controls.find(v => v.beat === c.beat && v.expression !== undefined && !v.transition);
      t.controls = t.controls.flatMap(v => {
        if (v.beat !== c.beat || v.expression === undefined) {
          return [v];
        }

        if (v.pitchBend === undefined && v.pan === undefined) {
          return [];
        }

        const point = { ...v };
        delete point.expression;

        return [point];
      });

      if (c.name === 'set_expression') {
        if (c.transition && initial) {
          t.controls.push({ beat: c.beat, expression: initial.expression });
        }

        t.controls.push({ beat: c.beat, expression: c.value, transition: c.transition });
      }

      t.controls.sort((a, b) => a.beat - b.beat);
      t.expressionEdited = true;
      break;
    }
    case 'set_tempo_point':
    case 'remove_tempo_point':
      if (c.name === 'remove_tempo_point' && (!c.beat || !d.tempo.some(t => t.beat === c.beat))) {
        throw Error('Select a tempo change after beat zero');
      }

      d.tempo = d.tempo.filter(t => t.beat !== c.beat);

      if (c.name === 'set_tempo_point') {
        d.tempo.push({ beat: c.beat, bpm: c.bpm });
      }

      d.tempo.sort((a, b) => a.beat - b.beat);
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
      if (hasClipOverlap(d.tracks[c.track], c.start, c.start + c.length)) {
        throw Error('Clip would overlap another clip on this track');
      }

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

        Object.assign(clip.notes[c.index], n);
      }

      break;
    }
  }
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
    case 'edit_score':
      if (!host.bridge) {
        throw Error('No local session');
      }

      await host.bridge.edit(c.revision, c.changes, applyEdit);
      break;
    case 'select_revision':
      if (!host.bridge) {
        throw Error('No local session');
      }

      host.bridge.selectRevision(c.revision, c.target);
      break;
    case 'capture_audio':
      if (!host.bridge) {
        throw Error('No local audition session');
      }

      return host.bridge.capture(c);
    case 'inspect_harmony':
    case 'inspect_range': {
      if (!(c.start >= 0 && c.start < c.end && c.end <= 4096)) {
        throw Error('Invalid beat range');
      }

      if (c.name === 'inspect_harmony') {
        return { revision: host.status().revision, ...harmony(p, c.start, c.end, c.offset) };
      }

      const t = p.tracks[c.track];
      const { timing } = compileNotes(t);
      const { tempo } = score(p);
      const notes = [];
      let count = 0;

      for (const [clip, pattern] of t.clips.entries()) {
        for (const [index, n] of pattern.notes.entries()) {
          const start = pattern.start + n.beat;
          const end = Math.min(start + n.duration, pattern.start + pattern.length);

          if (end <= start || start >= c.end || end <= c.start) {
            continue;
          }

          count++;

          if (count > c.offset && notes.length < 32) {
            notes.push({ clip, ...inspectNote(pattern, index, tempo, timing) });
          }
        }
      }

      return { revision: host.status().revision, track: c.track, count, notes };
    }
    case 'inspect_selection':
      return host.status();
    case 'seek':
    case 'select_track':
    case 'select_clip':
    case 'select_note':
    case 'select_time':
    case 'edit_selection':
    case 'move_selection':
    case 'repeat_selection':
      host.dispatch(c);
      break;
    case 'get_project_summary':
      return {
        title: p.title,
        bpm: p.tempo[0].bpm,
        tempoChanges: p.tempo.length,
        sections: p.markers.slice(0, 32),
        tempo: p.tempo.slice(0, 32),
        meter: p.meter.slice(0, 8),
        agent: host.bridge?.label,
        loop: { enabled: p.loop, start: p.start, end: p.end },
        ...host.status(),
        tracks: p.tracks.map((t, track) => ({
          track,
          name: t.name,
          instrument: t.instrument,
          clips: t.clips.length,
          notes: t.clips.reduce((n, c) => n + c.notes.length, 0),
          muted: t.muted,
          solo: t.solo,
        })),
      };
    case 'list_instruments':
      return { instruments: library };
    case 'inspect_instrument': {
      const t = p.tracks[c.track];

      return {
        name: t.instrument,
        roots: t.regions.map(r => r.rootNote),
        layers: t.regions.map(r => ({
          keyRange: r.keyRange,
          velocityRange: r.velocityRange,
          start: r.start ?? 0,
          gain: r.gain,
          attack: r.envelope.attack,
          release: r.envelope.release,
        })),
      };
    }
    case 'inspect_track': {
      const t = p.tracks[c.track];

      return {
        revision: host.status().revision,
        track: c.track,
        name: t.name,
        instrument: t.instrument,
        volume: t.volume,
        pan: t.pan,
        muted: t.muted,
        solo: t.solo,
        controls: t.controls
          .slice(c.offset, c.offset + 32)
          .map(({ beat, expression, pan, pitchBend, transition }) => ({ beat, expression, pan, pitchBend, transition })),
        controlCount: t.controls.length,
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
      const { timing } = compileNotes(p.tracks[c.track]);
      const ref = { track: c.track, clip: c.clip };

      if (c.name === 'inspect_note') {
        return { ...ref, ...inspectNote(clip, c.index, tempo, timing) };
      }

      return {
        ...ref,
        start: clip.start,
        length: clip.length,
        count: clip.notes.length,
        notes: clip.notes.slice(c.offset, c.offset + 32).map((_, i) => ({ ...ref, ...inspectNote(clip, c.offset + i, tempo, timing) })),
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
      if (!['play', 'pause', 'stop', 'audition'].includes(c.action)) {
        throw Error('Use play, pause, stop or audition');
      }

      await host.transport(c.action);
      break;
    case 'export_project':
      host.save();
      break;
    default:
      host.edit(
        d => {
          applyEdit(d, c);
        },
        c.name === 'set_tempo' && p.tempo.length === 1 ? 'tempo' : 'edit',
      );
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
  edit_score:
    'Local session only. One undo step, 1-256 ordered native edits. Reinspect indices after each revision. Note and phrase beats are clip-relative. ',
  inspect_harmony:
    'Up to 32 chronological spans of unmuted score gates. Attacks and held are [track,key] pairs, intervals in semitones above bass. ',
  inspect_range: 'Up to 32 notes overlapping [start,end) in project beats, in clip/index order. ',
  select_revision: 'Choose A to keep the previous score with B undoable, or B to resume the latest gesture. Requires current revision. ',
  capture_audio:
    'Optional version A or B auditions the latest comparison without changing the score. Local one-shot WAV handle for 5-15 seconds. Use current revision, absolute [start,end) beats and tracks "master" or comma-separated indices. ',
  inspect_selection: 'Read temporary selection, repeat and transport state. ',
  select_track: 'Modes replace, toggle, extend. ',
  select_note: 'Modes replace, toggle, extend within one pattern. ',
  select_clip: 'Modes replace, toggle, extend across tracks. ',
  select_time:
    'Temporary editing and audition range on tracks first through last inclusive, independent of ordinary playback and set_loop. ',
  edit_selection: 'Actions copy, cut, paste, duplicate, delete, split, clear, all, loop, reset_loop, legato, shorten. Paste at cursor. ',
  move_selection: 'Beats shift timing or resize. Integer steps transpose notes or move tracks. ',
  repeat_selection: 'Repeat the temporary time range when explicitly auditioned via playback_control audition. ',
  set_expression: 'Track expression target 0-1 with transition starting at beat, in quarter notes. ',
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
    const scoped = name === 'select_revision' || name === 'capture_audio' || name === 'edit_score';

    const readOnly = name.startsWith('inspect_') || ['get_project_summary', 'list_instruments', 'validate_project'].includes(name);

    if ((scoped && !host.bridge) || (host.bridge && !scoped && !readOnly)) {
      return;
    }

    const describe = (shape: object) =>
      Object.fromEntries(
        Object.entries(shape).map(([k, v]) => [k, indices.includes(k) ? { type: 'integer', minimum: 0 } : { type: typeof v }]),
      );
    const properties: Record<string, unknown> =
      name === 'edit_score'
        ? {
            revision: { type: 'integer', minimum: 0 },
            changes: {
              type: 'array',
              minItems: 1,
              maxItems: 256,
              items: {
                oneOf: edits.map(op => ({
                  type: 'object',
                  properties: { name: { const: op, type: 'string' }, ...describe(fields[op]) },
                  required: ['name', ...Object.keys(fields[op])],
                  additionalProperties: false,
                })),
              },
            },
          }
        : describe(schema[name]);

    if (scoped) {
      properties.session = { type: 'string' };
    }

    const inputSchema = { type: 'object', properties, required: Object.keys(properties), additionalProperties: false };

    if (name === 'capture_audio') {
      properties.version = { type: 'string', enum: ['A', 'B'] };
      properties.mode = { type: 'string', enum: ['live', 'offline'] };
    }

    const description = `${
      help[name] ?? ''
    }${name.replaceAll('_', ' ')} in ExoJS Music Studio. Zero-based indices, quarter-note beats, MIDI keys 0-127, velocity and volume 0-1. Playback actions are play, pause, stop and audition.`;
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

          if (scoped) {
            try {
              if (!host.bridge || !input || typeof input !== 'object') {
                throw Error('Session required');
              }

              const { session, ...args } = input as Record<string, unknown>;
              host.bridge.authorize(session);

              if (name === 'edit_score') {
                const { revision, changes } = args;

                if (
                  Object.keys(args).length !== 2 ||
                  typeof revision !== 'number' ||
                  !Number.isSafeInteger(revision) ||
                  !Array.isArray(changes) ||
                  !changes.length ||
                  changes.length > 256
                ) {
                  throw Error('Expected 1-256 edits and revision');
                }

                return await execute(host, {
                  name,
                  revision,
                  changes: changes.map(({ name: op, ...params }) => {
                    if (!edits.includes(op)) {
                      throw Error('Unsupported edit');
                    }

                    return parse(op as ScoreEdit['name'], params);
                  }),
                });
              }

              if (name === 'select_revision') {
                return await execute(host, parse(name, args));
              }

              const { mode = 'offline', version, ...params } = args;

              if (version !== undefined && version !== 'A' && version !== 'B') {
                throw Error('Unknown comparison version');
              }

              if (mode !== 'live' && mode !== 'offline') {
                throw Error('Unknown render mode');
              }

              return await execute(host, { ...parse('capture_audio', params), mode, version });
            } catch (error) {
              return { error: error instanceof Error ? error.message : 'Agent request failed' };
            }
          }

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

  void Promise.all(([...Object.keys(schema), 'edit_score'] as Name[]).map(install)).catch(e => {
    if (!signal.aborted) {
      controller.abort();
      onError(e);
    }
  });

  return () => controller.abort();
};
