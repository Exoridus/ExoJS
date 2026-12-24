import { AudioInstrument, Sound, Time } from '@codexo/exojs';
import { type MidiFileControlEvent, type MusicalControlChange, MusicalSequence, TempoMap, TimeSignatureMap } from '@codexo/exojs/audio-fx';

import catalog from './catalog.json';
import takes from './transcriptions.json';

export type Note = { beat: number; note: number; duration: number; velocity: number };
export type Clip = { start: number; length: number; notes: Note[] };

export const region = (sample: string, rootNote = 60, low = 0, high = 127) => ({
  sample,
  rootNote,
  keyRange: [low, high] as [number, number],
  velocityRange: [0, 1] as [number, number],
  tune: 0,
  transpose: 0,
  gain: 1,
  pan: 0,
  oneShot: false,
  fixedPitch: false,
  loop: undefined as [number, number] | undefined,
  envelope: { attack: Time.seconds(0.002), decay: Time.seconds(0.05), sustainLevel: 1, release: Time.seconds(0.12) },
});

export type Region = ReturnType<typeof region>;
const roots: Record<string, number[]> = {
  Upright: [36, 48, 60, 72],
  Violin: [62, 72, 79],
  Flute: [69, 81, 93],
  Pizzicato: [57, 69],
  Bass: [36, 49],
  Percussion: [36, 38, 42],
  Circuit: [36, 38, 42],
  Synth: [36, 29],
  Bell: [60],
};
export const library = Object.keys(roots);

export const preset = (name: string) => {
  if (!library.includes(name)) {
    throw Error('Unknown instrument');
  }

  const keys = roots[name];

  return keys.map((root, i) => {
    const r = region(
      `${name + i}.wav`,
      root,
      i ? Math.floor((keys[i - 1] + root) / 2) + 1 : 0,
      i === keys.length - 1 ? 127 : Math.floor((root + keys[i + 1]) / 2),
    );

    if (name === 'Synth') {
      r.keyRange = i === 0 ? [33, 127] : [0, 32];
    }

    if (name === 'Percussion' || name === 'Circuit') {
      r.fixedPitch = r.oneShot = true;
    }

    return r;
  });
};

export const track = (name: string, index: number) => ({
  name,
  instrument: name,
  color: index % 6,
  regions: preset(name),
  maxVoices: 24,
  volume: 0.7,
  pan: 0,
  muted: false,
  solo: false,
  intensity: 0,
  channel: index % 16,
  program: 0,
  bankMsb: 0,
  bankLsb: 0,
  events: [] as MidiFileControlEvent[],
  controls: [] as MusicalControlChange[],
  clips: [{ start: 0, length: 16, notes: [] } as Clip],
});

export type Track = ReturnType<typeof track>;

export const project = (demo = -1) => {
  const names = [
    ['Flute', 'Violin', 'Upright'],
    ['Bell', 'Pizzicato'],
    ['Upright', 'Bass', 'Pizzicato'],
  ][demo] ?? ['Upright'];
  const tracks = names.map(track);

  if (demo >= 0) {
    tracks.forEach((t, i) => {
      t.volume = [0.72, 0.38, 0.32][i];
      t.intensity = i;
      const notes = takes[demo];
      t.clips = [0, 8].map(start => ({
        start,
        length: 8,
        notes: notes
          .filter(n => n.beat >= start && n.beat < start + 8)
          .map(n => ({ ...n, beat: n.beat - start, duration: Math.min(n.duration, start + 8 - n.beat) })),
      }));
    });
  }

  return {
    version: 1,
    division: 'bar' as 'beat' | 'bar',
    title: ['Glass canopy', 'Signal lights', 'Last crossing'][demo] ?? 'Untitled',
    tempo: [{ beat: 0, bpm: demo === 0 ? 96 : 120 }],
    meter: [{ beat: 0, numerator: 4, denominator: 4 }],
    loop: true,
    start: 0,
    end: 16,
    master: 0.72,
    pan: 0,
    cutoff: 18000,
    tracks,
    samples: {} as Record<string, string>,
    markers: [
      { beat: 0, name: 'Intro' },
      { beat: 8, name: 'Theme' },
    ],
    sourceMidi: '',
  };
};

export type Project = ReturnType<typeof project>;

export const score = (p: Project) => {
  let length = p.end;
  const tracks = p.tracks.map(t => {
    const notes = t.clips.flatMap(c => {
      length = Math.max(length, c.start + c.length);

      return c.notes
        .filter(n => n.beat < c.length)
        .map(n => ({ ...n, beat: c.start + n.beat, duration: Math.min(n.duration, c.length - n.beat) }));
    });

    return { name: t.name, notes, controls: t.controls };
  });

  return new MusicalSequence({ tempo: new TempoMap(p.tempo), timeSignatures: new TimeSignatureMap(p.meter), length, tracks });
};

const check = (ok: unknown) => {
  if (!ok) {
    throw Error('Invalid project field or limit exceeded');
  }
};

const num = (v: number, min = 0, max = 1, whole = false) => {
  check(Number.isFinite(v) && v >= min && v <= max && (!whole || Number.isInteger(v)));
};

const label = (value: string) => {
  check(typeof value === 'string' && value.length <= 128);
};

const list = (a: unknown[], max: number, min = 0) => {
  check(Array.isArray(a) && a.length <= max && a.length >= min);
};

export const validate = (p: Project) => {
  check(p.version === 1 && typeof p.loop === 'boolean');
  check(p.division === 'bar' || p.division === 'beat');
  label(p.title);
  num(p.master);
  num(p.pan, -1);
  num(p.cutoff, 20, 20000);
  num(p.start, 0, 4096);
  num(p.end, p.start + 0.001, 4096);
  list(p.tempo, 4096, 1);
  list(p.meter, 4096, 1);
  list(p.markers, 256);

  for (const m of p.meter) {
    num(m.beat, 0, 4096);
    num(m.numerator, 1, 32, true);
    num(m.denominator, 1, 32, true);
  }

  for (const m of p.tempo) {
    num(m.beat, 0, 4096);
    num(m.bpm, 1, 1000);
  }

  for (const m of p.markers) {
    num(m.beat, 0, 4096);
    label(m.name);
  }

  check(typeof p.sourceMidi === 'string' && /^[A-Za-z0-9+/]*={0,2}$/.test(p.sourceMidi));
  check(p.samples && typeof p.samples === 'object' && !Array.isArray(p.samples));
  let bytes = 0;

  for (const [key, data] of Object.entries(p.samples)) {
    check(/^user-\d+\.(?:wav|mp3|m4a|flac|ogg|aac|opus)$/.test(key) && typeof data === 'string' && /^[A-Za-z0-9+/]+=*$/.test(data));
    bytes += data.length;
  }

  check(bytes <= 24000000 && typeof p.sourceMidi === 'string' && p.sourceMidi.length <= 22500000);
  list(p.tracks, 32, 1);
  let count = 0;
  const empty = new Sound();

  try {
    for (const t of p.tracks) {
      label(t.name);
      num(t.color, 0, 5, true);
      label(t.instrument);
      num(t.volume);
      num(t.pan, -1);
      num(t.maxVoices, 1, 128, true);
      num(t.channel, 0, 15, true);
      num(t.intensity, 0, 2, true);
      check(typeof t.muted === 'boolean' && typeof t.solo === 'boolean');

      for (const v of [t.program, t.bankMsb, t.bankLsb]) {
        num(v, 0, 127, true);
      }

      list(t.events, 50000);
      list(t.controls, 50000);
      list(t.regions, 64, 1);
      list(t.clips, 512, 1);
      count += t.events.length + t.controls.length;

      for (const e of t.events) {
        num(e.beat, 0, 4096);
        check(['controller', 'pitch-bend', 'key-pressure', 'channel-pressure'].includes(e.type));
        num(e.value, e.type === 'pitch-bend' ? -1 : 0);

        if (e.number !== undefined) {
          num(e.number, 0, 127, true);
        }
      }

      const regions = t.regions.map(r => {
        num(r.rootNote, 0, 127, true);
        num(r.pan, -1);
        num(r.gain);
        num(r.transpose, -127, 127);
        num(r.tune, -1200, 1200);
        check(typeof r.sample === 'string');
        check(catalog.samples.some(s => s.file === r.sample) || Object.hasOwn(p.samples, r.sample));
        check(typeof r.oneShot === 'boolean' && typeof r.fixedPitch === 'boolean' && r.envelope);

        for (const v of [r.envelope.attack, r.envelope.decay, r.envelope.release]) {
          num(v, 0, 600);
        }

        num(r.envelope.sustainLevel);
        list(r.keyRange, 2, 2);
        list(r.velocityRange, 2, 2);

        if (r.loop !== undefined) {
          list(r.loop, 2, 2);
        }

        return { ...r, sound: empty };
      });
      new AudioInstrument({ regions }).destroy();

      for (const c of t.clips) {
        num(c.start, 0, 4096);
        num(c.length, 0.001, 4096);
        check(c.start + c.length <= 4096);
        list(c.notes, 50000);
        count += c.notes.length;
        check(count <= 50000);

        for (const n of c.notes) {
          num(n.note, 0, 127, true);
          num(n.velocity, 0.000001);
          num(n.beat, 0, 4096);
          num(n.duration, 0.000001, 4096);
        }
      }
    }

    score(p);

    return p;
  } finally {
    empty.destroy();
  }
};

export class History {
  past: Project[] = [];
  future: Project[] = [];

  constructor(public current: Project) {}

  edit(change: (draft: Project) => void) {
    const draft = {
      ...structuredClone({ ...this.current, samples: undefined, sourceMidi: undefined }),
      samples: { ...this.current.samples },
      sourceMidi: this.current.sourceMidi,
    };
    change(draft);
    validate(draft);
    this.past.push(this.current);

    if (this.past.length > 40) {
      this.past.shift();
    }

    this.future = [];
    this.current = draft;
  }

  undo(redo = false) {
    const next = (redo ? this.future : this.past).pop();

    if (next) {
      (redo ? this.past : this.future).push(this.current);
      this.current = next;
    }
  }
}
