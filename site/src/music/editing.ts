import { TempoMap } from '@codexo/exojs/audio-fx';

import type { Clip, Note, Project, Track } from './project';

export type Span = { start: number; end: number };
export type Slice = Span & { kind: 'time'; tracks: number[] };
export type Ref = { track: number; clip: number };
export type Selection =
  | { kind: 'none' }
  | { kind: 'tracks'; items: number[] }
  | { kind: 'clips'; items: Ref[] }
  | ({ kind: 'notes'; items: number[] } & Ref)
  | Slice;

export const clear: Selection = { kind: 'none' };
export const indices = (a: number, b: number) => Array.from({ length: Math.abs(b - a) + 1 }, (_, i) => Math.min(a, b) + i);
export const same = (a: Ref, b: Ref) => a.track === b.track && a.clip === b.clip;
export const getClip = (p: Project, r: Ref) => p.tracks[r.track].clips[r.clip];

export const pick = <T>(items: T[], value: T, mode: string, span: (anchor: T) => T[], eq = (a: T, b: T) => a === b) => {
  const has = items.some(i => eq(i, value));

  if (mode === 'toggle') {
    return has ? items.filter(i => !eq(i, value)) : [...items, value];
  }

  if (mode === 'extend' && items.length) {
    return [items[0], ...span(items[0]).filter(i => !eq(i, items[0]))];
  }

  if (mode === 'keep' && has) {
    return items;
  }

  if (!['replace', 'extend', 'keep'].includes(mode)) {
    throw Error('Use replace, extend, keep or toggle');
  }

  return [value];
};

export const inTime = (c: Clip, r: Span) => c.start < r.end && c.start + c.length > r.start;

export const clipsIn = (p: Project, r: Slice) =>
  r.tracks.flatMap(track => p.tracks[track].clips.flatMap((c, clip) => (inTime(c, r) ? [{ track, clip }] : [])));

export const bounds = (p: Project, s: Selection): Span => {
  switch (s.kind) {
    case 'time':
      return { start: s.start, end: s.end };
    case 'notes': {
      const c = getClip(p, s);
      const notes = s.items.map(i => c.notes[i]);

      return { start: c.start + Math.min(...notes.map(n => n.beat)), end: c.start + Math.max(...notes.map(n => n.beat + n.duration)) };
    }
    case 'clips': {
      const clips = s.items.map(i => getClip(p, i));

      return { start: Math.min(...clips.map(c => c.start)), end: Math.max(...clips.map(c => c.start + c.length)) };
    }
    default:
      throw Error('Select notes, clips or time');
  }
};

export const slice = (start: number, end: number, tracks: number[]): Slice => {
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end > 4096 || end - start < 0.001 || !tracks.length) {
    throw Error('Choose a positive time range within 4096 beats');
  }

  return { kind: 'time', start, end, tracks };
};

type Fragment = { track: number; clip: Clip };
export type BufferData =
  | { kind: 'tracks'; tracks: Track[] }
  | { kind: 'notes'; notes: Note[]; start: number }
  | { kind: 'clips' | 'time'; tracks: number[]; parts: Fragment[]; start: number; end: number };

// Right-edge trimming hides later notes. Keep hidden material on the final fragment.
const fragment = (c: Clip, start: number, end: number): Clip => {
  const a = Math.max(0, start - c.start),
    b = Math.min(c.length, end - c.start);
  const notes = c.notes.flatMap(n => {
    if (n.beat >= c.length && b === c.length) {
      return [{ ...n, beat: n.beat - a }];
    }

    if (n.beat >= b || n.beat + n.duration <= a) {
      return [];
    }

    const beat = Math.max(a, n.beat);
    const stop = b === c.length ? n.beat + n.duration : Math.min(b, n.beat + n.duration);

    return [{ ...n, beat: beat - a, duration: stop - beat }];
  });

  return { start: c.start + a, length: b - a, notes };
};

export const copy = (p: Project, s: Selection): BufferData => {
  if (s.kind === 'none') {
    throw Error('Nothing selected');
  }

  if (s.kind === 'tracks') {
    return {
      kind: s.kind,
      tracks: s.items
        .slice()
        .sort((a, b) => a - b)
        .map(i => p.tracks[i]),
    };
  }

  const { start, end } = bounds(p, s);

  if (s.kind === 'notes') {
    const c = getClip(p, s);

    return { kind: s.kind, start: start - c.start, notes: s.items.map(i => c.notes[i]) };
  }

  const refs = s.kind === 'clips' ? s.items : clipsIn(p, s);
  const tracks = s.kind === 'time' ? s.tracks : [...new Set(refs.map(i => i.track))];
  const parts = refs.map(ref => ({ track: ref.track, clip: s.kind === 'clips' ? getClip(p, ref) : fragment(getClip(p, ref), start, end) }));

  return { kind: s.kind, tracks, parts, start, end };
};

const eraseTime = (p: Project, r: Slice) => {
  for (const i of r.tracks) {
    const t = p.tracks[i];
    t.clips = t.clips.flatMap(c => {
      if (!inTime(c, r)) {
        return [c];
      }

      const parts = [];

      if (c.start < r.start) {
        parts.push(fragment(c, c.start, r.start));
      }

      if (c.start + c.length > r.end) {
        parts.push(fragment(c, r.end, Infinity));
      }

      return parts;
    });
  }
};

const ensureClip = (p: Project) => {
  for (const t of p.tracks) {
    if (!t.clips.length) {
      t.clips.push({ start: 0, length: p.end, notes: [] });
    }
  }
};

export const remove = (p: Project, s: Selection) => {
  switch (s.kind) {
    case 'notes': {
      const c = getClip(p, s),
        selected = new Set(s.items);
      c.notes = c.notes.filter((_, i) => !selected.has(i));
      break;
    }
    case 'tracks':
      p.tracks = p.tracks.filter((_, i) => !s.items.includes(i));
      break;
    case 'clips': {
      const clips = new Set(s.items.map(r => getClip(p, r)));

      for (const t of p.tracks) {
        t.clips = t.clips.filter(c => !clips.has(c));
      }

      break;
    }
    case 'time':
      eraseTime(p, s);
      break;
    case 'none':
      throw Error('Nothing selected');
  }

  ensureClip(p);
};

export const paste = (p: Project, data: BufferData, at: Ref, beat: number): Selection => {
  const b = structuredClone(data);
  const ties = new Map<string, string>();

  const detach = (n: Note) => {
    if (n.tie) {
      const id = ties.get(n.tie) ?? crypto.randomUUID();
      ties.set(n.tie, id);
      n.tie = id;
    }
  };

  if (b.kind === 'tracks') {
    const first = p.tracks.length;

    for (const t of b.tracks) {
      p.tracks.push({ ...t, color: p.tracks.length % 6, channel: p.tracks.length % 16 });
    }

    return { kind: 'tracks', items: indices(first, p.tracks.length - 1) };
  }

  if (b.kind === 'notes') {
    const c = getClip(p, at);
    const items = b.notes.map(n => {
      detach(n);
      n.beat += beat - c.start - b.start;

      if (n.beat < 0 || n.beat >= c.length) {
        throw Error('Paste would put notes outside this clip');
      }

      return c.notes.push(n) - 1;
    });

    return { ...at, kind: 'notes', items };
  }

  const offset = at.track - Math.min(...b.tracks);
  const tracks = b.tracks.map(i => i + offset);

  if (tracks.some(i => !p.tracks[i])) {
    throw Error('Not enough destination tracks');
  }

  const range = slice(beat, beat + (b.end - b.start), tracks);

  if (b.kind === 'time') {
    eraseTime(p, range);
  }

  const items = b.parts.map(({ track, clip }) => {
    clip.notes.forEach(detach);
    track += offset;
    clip.start = beat + (clip.start - b.start);

    return { track, clip: p.tracks[track].clips.push(clip) - 1 };
  });
  ensureClip(p);

  return b.kind === 'time' ? range : { kind: 'clips', items };
};

export const shift = (p: Project, s: Selection, beats: number, steps: number, resize = false): Selection => {
  if (!Number.isInteger(steps) || !Number.isFinite(beats)) {
    throw Error('Invalid move');
  }

  if ((s.kind === 'tracks' && (resize || beats !== 0)) || (resize && steps !== 0) || (!steps && !beats)) {
    throw Error('Use horizontal movement to resize or integer rows to reorder tracks');
  }

  if (s.kind === 'notes') {
    const c = getClip(p, s);

    for (const i of s.items) {
      const n = c.notes[i];

      if (resize) {
        n.duration += beats;
      } else {
        n.beat += beats;
        n.note += steps;

        if (n.beat >= c.length) {
          throw Error('Outside clip');
        }
      }
    }
  } else if (s.kind === 'clips') {
    if (steps && !resize) {
      const data = copy(p, s);
      const at = bounds(p, s).start + beats;
      const clips = new Set(s.items.map(r => getClip(p, r)));

      for (const t of p.tracks) {
        t.clips = t.clips.filter(c => !clips.has(c));
      }

      return paste(p, data, { track: Math.min(...s.items.map(r => r.track)) + steps, clip: 0 }, at);
    }

    for (const ref of s.items) {
      const c = getClip(p, ref);

      if (resize) {
        c.length += beats;
      } else {
        c.start += beats;
      }
    }
  } else if (s.kind === 'time') {
    if (resize) {
      throw Error('Use select_time to adjust temporary boundaries');
    }

    const data = copy(p, s);
    eraseTime(p, s);

    return paste(p, data, { track: Math.min(...s.tracks) + steps, clip: 0 }, s.start + beats);
  } else if (s.kind === 'tracks') {
    const order = p.tracks.slice();
    const selected = new Set(s.items);

    for (const i of s.items.slice().sort((a, b) => (steps > 0 ? b - a : a - b))) {
      if (!order[i + steps]) {
        throw Error('Outside track list');
      }

      order.splice(i + steps, 0, ...order.splice(i, 1));
    }

    const items = order.flatMap((t, i) => (selected.has(p.tracks.indexOf(t)) ? [i] : []));
    p.tracks = order;

    return { kind: 'tracks', items };
  } else {
    throw Error('Nothing selected');
  }

  return s;
};

export const canSplit = (p: Project, s: Selection, beat: number): boolean => {
  if (s.kind === 'none') {
    return false;
  }

  if (s.kind === 'notes') {
    const c = p.tracks[s.track]?.clips[s.clip];

    if (!c) {
      return false;
    }

    return s.items.some(i => {
      const n = c.notes[i];

      return !!n && c.start + n.beat < beat && c.start + n.beat + n.duration > beat;
    });
  }

  if (s.kind === 'clips') {
    return s.items.some(ref => {
      const c = p.tracks[ref.track]?.clips[ref.clip];

      return !!c && c.start < beat && c.start + c.length > beat;
    });
  }

  if (s.kind === 'tracks') {
    return s.items.some(track => p.tracks[track]?.clips.some(c => c.start < beat && c.start + c.length > beat));
  }

  return s.tracks.some(track =>
    p.tracks[track]?.clips.some(
      c => (c.start < s.start && c.start + c.length > s.start) || (c.start < s.end && c.start + c.length > s.end),
    ),
  );
};

export const split = (p: Project, s: Selection, beat: number): Selection => {
  if (s.kind === 'notes') {
    const c = getClip(p, s);
    const items: number[] = [];
    const incoming = new Map<string, string>();

    for (const i of s.items) {
      const n = c.notes[i],
        at = beat - c.start;

      if (n.beat < at && n.beat + n.duration > at) {
        if (n.tie) {
          incoming.set(n.tie, crypto.randomUUID());
        }

        items.push(i, c.notes.push({ ...n, beat: at, duration: n.beat + n.duration - at }) - 1);
        n.duration = at - n.beat;
      }
    }

    // A new attack keeps its outgoing continuation. Earlier fragments form a separate chain.
    if (incoming.size) {
      for (const clip of p.tracks[s.track].clips) {
        for (const other of clip.notes) {
          if (other.tie && clip.start + other.beat < beat) {
            other.tie = incoming.get(other.tie) ?? other.tie;
          }
        }
      }
    }

    if (!items.length) {
      throw Error('Place the cursor inside a selected note');
    }

    return { ...s, items };
  }

  if (s.kind === 'none') {
    throw Error('Select clips, tracks or time first');
  }

  const items: Ref[] = [];
  const selected = s.kind === 'clips' ? new Set(s.items.map(ref => getClip(p, ref))) : undefined;
  p.tracks.forEach((t, track) => {
    if ((s.kind === 'tracks' && !s.items.includes(track)) || (s.kind === 'time' && !s.tracks.includes(track))) {
      return;
    }

    const fragments = new Set<Clip>();
    t.clips = t.clips.flatMap(c => {
      if (selected && !selected.has(c)) {
        return [c];
      }

      const cuts = (s.kind === 'time' ? [s.start, s.end] : [beat]).filter(x => x > c.start && x < c.start + c.length);

      if (!cuts.length) {
        return [c];
      }

      for (const n of c.notes) {
        if (!n.tie && cuts.some(at => c.start + n.beat < at && c.start + n.beat + n.duration > at)) {
          n.tie = crypto.randomUUID();
        }
      }

      const parts = [...cuts, Infinity].map((end, i) => fragment(c, i ? cuts[i - 1] : c.start, end));

      for (const part of parts) {
        fragments.add(part);
      }

      return parts;
    });
    t.clips.forEach((c, clip) => {
      if (fragments.has(c) && (s.kind !== 'time' || inTime(c, s))) {
        items.push({ track, clip });
      }
    });
  });

  if (!items.length) {
    throw Error('Place the cursor inside a clip');
  }

  return { kind: 'clips', items };
};

// Automation is linear in score seconds, including across tempo changes.
export const expressionCurve = (t: Track, tempo: TempoMap) => {
  const anchors: { beat: number; end: number; from: number; to: number }[] = [];

  const value = (beat: number) => {
    const last = anchors.at(-1);

    if (!last) {
      return 1;
    }

    if (beat >= last.end) {
      return last.to;
    }

    return (
      last.from +
      ((last.to - last.from) * (tempo.beatToTime(beat) - tempo.beatToTime(last.beat))) /
        (tempo.beatToTime(last.end) - tempo.beatToTime(last.beat))
    );
  };

  for (const point of t.controls.slice().sort((a, b) => a.beat - b.beat)) {
    if (point.expression === undefined) {
      continue;
    }

    const from = value(point.beat);
    const previous = anchors.at(-1);

    if (previous && previous.end > point.beat) {
      previous.end = point.beat;
      previous.to = from;
    }

    anchors.push({ beat: point.beat, end: point.beat + (point.transition ?? 0), from, to: point.expression });
  }

  return anchors;
};

export const audition = (p: Project, r: Slice, repeat: boolean): Project => {
  const tempo = new TempoMap(p.tempo);
  const tracks = p.tracks.map((t, i) => {
    const clips = r.tracks.includes(i) ? t.clips.filter(c => inTime(c, r)).map(c => fragment(c, r.start, r.end)) : [];
    const controls = t.controls.filter(v => v.beat < r.end);
    const limited = controls.some(v => v.beat + (v.transition ?? 0) > r.end);

    if (!limited) {
      return { ...t, clips, controls };
    }

    // A cropped ramp must reach its interpolated value at the cut, not the original target.
    const curves = new Map<string, { start: number; end: number; from: number; to: number }>();
    const cropped = controls
      .slice()
      .sort((a, b) => a.beat - b.beat)
      .map(v => {
        const end = v.beat + (v.transition ?? 0);
        const point = { ...v, transition: Math.min(end, r.end) - v.beat };

        for (const key of ['expression', 'pan', 'pitchBend'] as const) {
          const target = v[key];

          if (target === undefined) {
            continue;
          }

          const prev = curves.get(key);
          const start = tempo.beatToTime(v.beat);
          let from = Number(key !== 'pan');

          if (prev) {
            from = start >= prev.end ? prev.to : prev.from + ((prev.to - prev.from) * (start - prev.start)) / (prev.end - prev.start);
          }

          const to = key === 'pitchBend' ? 2 ** (target / 12) : target;
          const stop = tempo.beatToTime(end);
          curves.set(key, { start, end: stop, from, to });

          if (end > r.end) {
            const level = from + ((to - from) * (tempo.beatToTime(r.end) - start)) / (stop - start);
            point[key] = key === 'pitchBend' ? 12 * Math.log2(level) : level;
          }
        }

        return point;
      });

    return { ...t, clips, controls: cropped };
  });

  return { ...p, start: r.start, end: r.end, loop: repeat, tracks };
};
