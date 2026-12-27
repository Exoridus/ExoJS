import { Time } from '@codexo/exojs';
import { AudioInstrument, Sound } from '@codexo/exojs/audio';
import {
  type MidiFileControlEvent,
  type MusicalControlChange,
  MusicalSequence,
  TempoMap,
  TimeSignatureMap,
} from '@codexo/exojs/audio/music';

import catalog from './catalog.json';
import grieg from './grieg.json';
import mappings from './presets.json';

export type MixerFx = {
  eq: { enabled: boolean; low: number; mid: number; high: number };
  compressor: { enabled: boolean; threshold: number; ratio: number; attack: number; release: number };
  limiter: { enabled: boolean; threshold: number; release: number };
};

export const defaultMixerFx = (): MixerFx => ({
  eq: { enabled: false, low: 0, mid: 0, high: 0 },
  compressor: { enabled: false, threshold: -18, ratio: 3, attack: 0.01, release: 0.2 },
  limiter: { enabled: false, threshold: -1, release: 0.08 },
});

export type Note = { tie?: string; beat: number; note: number; duration: number; velocity: number };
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
  start: 0,
  oneShot: false,
  fixedPitch: false,
  loop: undefined as [number, number] | undefined,
  envelope: { attack: Time.seconds(0.002), decay: Time.seconds(0.05), sustainLevel: 1, release: Time.seconds(0.12) },
});

export type Region = ReturnType<typeof region>;
type Mapping = {
  group: string;
  release: number;
  zones: { sample: string; root: number; cents: number; start?: number; loop?: number[] }[];
};
const banks: Record<string, Mapping> = mappings;
const classic: Record<string, number[]> = { Percussion: [36, 38, 42], Circuit: [36, 38, 42], Synth: [36, 29], Bell: [60] };
const sampleNames = new Set([...catalog.samples.map(s => s.file), ...Object.values(banks).flatMap(b => b.zones.map(z => z.sample))]);
export const library = [...Object.keys(banks), ...Object.keys(classic)];
export const category = (name: string) => banks[name]?.group ?? 'Classic';
export const demos = [{ title: 'The Death of Åse', genre: 'Grieg, Op. 46/II' }];

export const preset = (name: string, lite = false) => {
  if (!library.includes(name)) {
    throw Error('Unknown instrument');
  }

  const bank = banks[name];

  if (!bank) {
    const keys = classic[name];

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
  }

  const kit = bank.group === 'Drums';
  const keys = [...new Set(bank.zones.map(z => z.root))].filter(
    (_, i, a) => !lite || kit || a.length <= 10 || i % 2 === 0 || i === a.length - 1,
  );

  return keys.flatMap((root, i) => {
    const layers = bank.zones.filter(z => z.root === root);

    return (lite ? layers.slice(-1) : layers).map((z, j) => {
      const low = i ? Math.floor((keys[i - 1] + root) / 2) + 1 : 0;
      const high = i === keys.length - 1 ? 127 : Math.floor((keys[i + 1] + root) / 2);
      const r = region(z.sample, root, kit ? root : low, kit ? root : high);
      r.fixedPitch = r.oneShot = kit;
      r.tune = z.cents;

      if (z.start) {
        // Fade into the recorded attack when skipping the slow lead-in.
        r.start = z.start;
        r.envelope.attack = Time.seconds(0.018);
      }

      r.envelope.release = Time.seconds(bank.release);

      if (z.loop) {
        r.loop = [z.loop[0], z.loop[1]];
      }

      // AudioRegion includes both endpoints. Use adjacent doubles so exactly one layer matches.
      if (!lite && layers.length === 2) {
        r.velocityRange = j === 0 ? [0, 0.75] : [0.7500000000000001, 1];
      }

      return r;
    });
  });
};

const defaultVoices = 24;

export const track = (name: string, index: number) => ({
  name,
  instrument: name,
  color: index % 6,
  regions: preset(name),
  maxVoices: defaultVoices,
  volume: 0.7,
  pan: 0,
  muted: false,
  solo: false,
  intensity: 0,
  channel: index % 16,
  program: 0,
  bankMsb: 0,
  bankLsb: 0,
  expressionEdited: undefined as true | undefined,
  events: [] as MidiFileControlEvent[],
  controls: [] as MusicalControlChange[],
  clips: [{ start: 0, length: 16, notes: [] } as Clip],
});

export type Track = ReturnType<typeof track>;

export const project = (demo = -1) => {
  const reference = demo === 0;
  const end = reference ? 96 : 16;
  const tracks = reference
    ? grieg.parts.map(({ bars, ...part }, i) => {
        const t = { ...track(part.instrument, i), ...part };
        const trims: Record<string, number> = grieg.trims;

        for (const r of t.regions) {
          r.gain = trims[r.sample] ?? 1;
          r.envelope.attack = Time.seconds(0.055);
          r.envelope.release = Time.seconds(0.38);
        }

        // The engraved hairpins continue through sustained notes between attacks.
        t.controls = [
          [32, 0.65, 0],
          [32, 1, 2.25],
          [35, 0.65, 1],
          [36, 1, 2.25],
          [48, 0.6, 0],
          [48, 0.92, 2.25],
          [51, 0.6, 1],
          [52, 0.92, 2.25],
          [56, 0.68, 0],
          [56, 1, 4],
          [62, 0.5, 0],
          [62, 1, 1],
          [72, 0.65, 0],
          [72, 1, 3.75],
        ].map(([beat, expression, transition]) => ({ beat, expression, transition }));
        t.expressionEdited = true;
        t.clips = [0, 8, 16].map(first => {
          const notes: Note[] = [];
          // Each group holds eighth-note length, attack velocity and simultaneous sounding pitches.
          bars.slice(first, first + 8).forEach((bar, j) => {
            let beat = j * 4;

            for (const [eighths, velocity, ...pitches] of bar) {
              const duration = eighths / 2;

              for (const note of pitches) {
                notes.push({ beat, duration, note, velocity });
              }

              beat += duration;
            }
          });

          return { start: first * 4, length: 32, notes };
        });

        return t;
      })
    : [track('Upright', 0)];

  return {
    version: 1,
    division: 'bar' as 'beat' | 'bar',
    title: reference ? demos[0].title : 'Untitled',
    tempo: [{ beat: 0, bpm: reference ? 50 : 120 }],
    meter: [{ beat: 0, numerator: 4, denominator: 4 }],
    loop: !reference,
    start: 0,
    end,
    master: 0.72,
    pan: 0,
    cutoff: reference ? 4200 : 18000,
    fx: undefined as MixerFx | undefined,
    tracks,
    samples: {} as Record<string, string>,
    markers: reference
      ? [
          { beat: 0, name: 'Andante doloroso' },
          { beat: 32, name: 'Mezzo forte' },
          { beat: 64, name: 'Divisi' },
          { beat: 80, name: 'Fortissimo' },
        ]
      : [
          { beat: 0, name: 'Intro' },
          { beat: end / 2, name: 'Theme' },
        ],
    sourceMidi: '',
  };
};

export type Project = ReturnType<typeof project>;

export const playbackLookAhead = (p: Project, sequence: MusicalSequence) => {
  const { tempo, tracks } = sequence;
  const ahead = 0.5;

  if (p.loop && tempo.beatToTime(p.end) - tempo.beatToTime(p.start) < ahead) {
    return 0.1;
  }

  // Scheduling reserves voices immediately. Keep the native window for reduced caps and
  // dense passages, allowing for attacks from both sides of a loop boundary.
  for (const [i, { notes }] of tracks.entries()) {
    const limit = p.tracks[i].maxVoices;
    const half = Math.floor(limit / 2);

    if (
      limit < defaultVoices ||
      notes.some((n, j) => j >= half && tempo.beatToTime(n.beat) - tempo.beatToTime(notes[j - half].beat) < ahead)
    ) {
      return 0.1;
    }
  }

  return ahead;
};

// A clip boundary inside a sounding note is not a new attack. Moving either
// fragment away, or changing pitch or velocity, makes it independent.
export const compileNotes = (t: Track) => {
  const events = t.clips.flatMap(c =>
    c.notes.filter(n => n.beat < c.length).map(n => ({ n, beat: c.start + n.beat, duration: Math.min(n.duration, c.length - n.beat) })),
  );
  const ties = new Map<string, Note>();
  const notes: Note[] = [];
  const timing = new Map<Note, Note>();

  for (const { n, beat, duration } of events.sort((a, b) => a.beat - b.beat)) {
    const last = n.tie ? ties.get(n.tie) : undefined;

    if (last?.note === n.note && last.velocity === n.velocity && Math.abs(last.beat + last.duration - beat) < 1e-8) {
      last.duration = beat + duration - last.beat;
      timing.set(n, last);
    } else {
      const event = { note: n.note, velocity: n.velocity, beat, duration };
      notes.push(event);
      timing.set(n, event);

      if (n.tie) {
        ties.set(n.tie, event);
      }
    }
  }

  return { notes, timing };
};

export const score = (p: Project) => {
  let length = p.end;
  const tracks = p.tracks.map(t => {
    for (const c of t.clips) {
      length = Math.max(length, c.start + c.length);
    }

    return { name: t.name, notes: compileNotes(t).notes, controls: t.controls };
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

  if (p.fx !== undefined) {
    check(p.fx && typeof p.fx === 'object');
    check(p.fx.eq && typeof p.fx.eq.enabled === 'boolean');
    num(p.fx.eq.low, -24, 24);
    num(p.fx.eq.mid, -24, 24);
    num(p.fx.eq.high, -24, 24);
    check(p.fx.compressor && typeof p.fx.compressor.enabled === 'boolean');
    num(p.fx.compressor.threshold, -60, 0);
    num(p.fx.compressor.ratio, 1, 20);
    num(p.fx.compressor.attack, 0.001, 1);
    num(p.fx.compressor.release, 0.01, 1);
    check(p.fx.limiter && typeof p.fx.limiter.enabled === 'boolean');
    num(p.fx.limiter.threshold, -24, 0);
    num(p.fx.limiter.release, 0.01, 1);
  }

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

      check(t.expressionEdited === undefined || t.expressionEdited === true);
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
        if (r.start !== undefined) {
          num(r.start, 0, 600);
        }

        num(r.rootNote, 0, 127, true);
        num(r.pan, -1);
        num(r.gain);
        num(r.transpose, -127, 127);
        num(r.tune, -1200, 1200);
        check(typeof r.sample === 'string');
        check(sampleNames.has(r.sample) || Object.hasOwn(p.samples, r.sample));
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
          if (n.tie !== undefined) {
            label(n.tie);
          }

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

  edit(change: (draft: Project) => void, beforeCommit?: () => void) {
    const draft = {
      ...structuredClone({ ...this.current, samples: undefined, sourceMidi: undefined }),
      samples: { ...this.current.samples },
      sourceMidi: this.current.sourceMidi,
    };
    change(draft);
    validate(draft);
    beforeCommit?.();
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
