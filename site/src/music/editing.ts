import { type MusicalControlChange, TempoMap, TimeSignatureMap } from '@codexo/exojs/audio/music';

import type { Clip, Note, Project, Track } from './project';

const EPS = 1e-6;

export type Span = { start: number; end: number };
export type Slice = Span & { kind: 'time'; tracks: number[] };
export type Ref = { track: number; clip: number };
export type NoteRef = { track: number; clip: number; index: number };
export type Selection =
  | { kind: 'none' }
  | { kind: 'tracks'; items: number[] }
  | { kind: 'clips'; items: Ref[] }
  | ({ kind: 'notes'; items: number[] } & Ref)
  | { kind: 'multinotes'; items: NoteRef[] }
  | Slice;

export const clear: Selection = { kind: 'none' };
export const indices = (a: number, b: number) => Array.from({ length: Math.abs(b - a) + 1 }, (_, i) => Math.min(a, b) + i);
export const same = (a: Ref, b: Ref) => a.track === b.track && a.clip === b.clip;
export const sameNote = (a: NoteRef, b: NoteRef) => a.track === b.track && a.clip === b.clip && a.index === b.index;
export const getClip = (p: Project, r: Ref) => p.tracks[r.track].clips[r.clip];

export const snapValue = (beat: number, grid: number, snap: boolean, free = false): number => {
  if (snap && !free) {
    return Math.round(beat / grid) * grid;
  }

  return Math.round(beat * 10000) / 10000;
};

export const noteEntries = (s: Selection): NoteRef[] => {
  if (s.kind === 'notes') {
    return s.items.map(index => ({ track: s.track, clip: s.clip, index }));
  }

  if (s.kind === 'multinotes') {
    return s.items;
  }

  return [];
};

export const normalizeNotes = (entries: NoteRef[]): Selection => {
  const unique: NoteRef[] = [];

  for (const item of entries) {
    if (!unique.some(other => sameNote(other, item))) {
      unique.push(item);
    }
  }

  if (!unique.length) {
    return clear;
  }

  const first = unique[0];

  if (unique.every(item => same(item, first))) {
    return { kind: 'notes', track: first.track, clip: first.clip, items: unique.map(item => item.index) };
  }

  return { kind: 'multinotes', items: unique };
};

export type RulerTick = {
  beat: number;
  kind: 'bar' | 'beat' | 'sub';
  label?: string;
  timeLabel?: string;
};

export const formatElapsedTime = (seconds: number, withTenths = true): string => {
  const s = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
  const mins = Math.floor(s / 60);
  const rem = s - mins * 60;

  if (withTenths) {
    return `${mins}:${rem.toFixed(1).padStart(4, '0')}`;
  }

  return `${mins}:${String(Math.floor(rem)).padStart(2, '0')}`;
};

export type DestinationResult = { kind: 'clip'; clip: number; ambiguous: boolean; candidates: number[] } | { kind: 'gap' };

/** Returns true if [start, end) overlaps any clip on track not in ignore. */
export const hasClipOverlap = (track: Track, start: number, end: number, ignore?: Set<Clip>): boolean =>
  track.clips.some(c => !ignore?.has(c) && c.start < end - EPS && c.start + c.length > start + EPS);

/** Clamps right-edge clip resize delta so no clip shrinks below minDur or overlaps a following clip. */
export const clampClipResize = (p: Project, refs: Ref[], requestedDelta: number, minDur: number): number => {
  let minDelta = -Infinity;
  let maxDelta = Infinity;

  for (const ref of refs) {
    const t = p.tracks[ref.track];
    const c = t?.clips[ref.clip];

    if (!t || !c) {
      continue;
    }

    minDelta = Math.max(minDelta, minDur - c.length);
    let rightLimit = 4096;

    for (const other of t.clips) {
      if (other !== c && other.start >= c.start + c.length - EPS && other.start < rightLimit) {
        rightLimit = other.start;
      }
    }

    maxDelta = Math.min(maxDelta, rightLimit - (c.start + c.length));
  }

  if (minDelta > maxDelta) {
    return 0;
  }

  return Math.max(minDelta, Math.min(maxDelta, requestedDelta));
};

/**
 * Resolves a non-overlapping, non-destructive clip group move.
 * Clamps cleanly against neighbor boundaries and vaults past an obstacle into open space
 * once dragged past the obstacle's midpoint.
 */
export const resolveClipGroupMove = (
  p: Project,
  refs: Ref[],
  requestedDx: number,
  requestedRowDelta: number,
  options?: { clone?: boolean },
): { dx: number; rowDelta: number } => {
  if (!refs.length) {
    return { dx: 0, rowDelta: 0 };
  }

  const clips = refs.map(r => getClip(p, r));
  const minTrack = Math.min(...refs.map(r => r.track));
  const maxTrack = Math.max(...refs.map(r => r.track));
  const minStart = Math.min(...clips.map(c => c.start));
  const maxEnd = Math.max(...clips.map(c => c.start + c.length));
  const rowDelta = Math.max(-minTrack, Math.min(p.tracks.length - 1 - maxTrack, requestedRowDelta));
  const dx = Math.max(-minStart, Math.min(4096 - maxEnd, requestedDx));
  const ignore = options?.clone ? undefined : new Set(clips);

  const fits = (candDx: number, candRow: number): boolean => {
    for (let i = 0; i < refs.length; i++) {
      const destTrackIdx = refs[i].track + candRow;
      const destTrack = p.tracks[destTrackIdx];

      if (!destTrack) {
        return false;
      }

      const ns = clips[i].start + candDx;
      const ne = ns + clips[i].length;

      if (ns < -EPS || ne > 4096 + EPS) {
        return false;
      }

      if (hasClipOverlap(destTrack, ns, ne, ignore)) {
        return false;
      }
    }

    return true;
  };

  if (fits(dx, rowDelta)) {
    return { dx, rowDelta };
  }

  const solveRow = (candRow: number): number | undefined => {
    const candidates = new Set<number>([-minStart, 4096 - maxEnd]);

    if (candRow === 0 && !options?.clone) {
      candidates.add(0);
    }

    for (let i = 0; i < refs.length; i++) {
      const destTrack = p.tracks[refs[i].track + candRow];

      if (!destTrack) {
        continue;
      }

      const c = clips[i];

      for (const obs of destTrack.clips) {
        if (ignore?.has(obs)) {
          continue;
        }

        // Flush before obstacle or vault past obstacle end.
        candidates.add(obs.start - (c.start + c.length));
        candidates.add(obs.start + obs.length - c.start);
      }
    }

    let best: number | undefined;
    let bestDist = Infinity;

    for (const candDx of candidates) {
      if (!fits(candDx, candRow)) {
        continue;
      }

      const dist = Math.abs(candDx - dx);

      if (dist < bestDist - EPS || (Math.abs(dist - bestDist) <= EPS && Math.abs(candDx) < Math.abs(best ?? Infinity))) {
        bestDist = dist;
        best = candDx;
      }
    }

    return best;
  };

  const resolvedOnTarget = solveRow(rowDelta);

  if (resolvedOnTarget !== undefined) {
    return { dx: resolvedOnTarget, rowDelta };
  }

  if (rowDelta !== 0) {
    const resolvedOnOrigin = solveRow(0);

    if (resolvedOnOrigin !== undefined) {
      return { dx: resolvedOnOrigin, rowDelta: 0 };
    }
  }

  return { dx: 0, rowDelta: 0 };
};

/**
 * Splits any control ramp crossing cutBeat into two continuous segments so
 * linear-in-score-seconds playback is invariant and clip boundaries partition cleanly.
 */
const splitControlsAt = (controls: MusicalControlChange[], tempo: TempoMap, cutBeat: number): MusicalControlChange[] => {
  const sorted = controls.slice().sort((a, b) => a.beat - b.beat);
  const crosses = sorted.some(v => v.beat < cutBeat - EPS && v.beat + (v.transition ?? 0) > cutBeat + EPS);

  if (!crosses) {
    return sorted;
  }

  const curves = new Map<string, { start: number; end: number; from: number; to: number }>();
  const out: MusicalControlChange[] = [];

  for (let idx = 0; idx < sorted.length; idx++) {
    const v = sorted[idx];
    const end = v.beat + (v.transition ?? 0);
    const startSec = tempo.beatToTime(v.beat);
    const endSec = tempo.beatToTime(end);
    const preemptedBeforeCut = (key: 'expression' | 'pan' | 'pitchBend') =>
      sorted.some((other, oi) => oi > idx && other[key] !== undefined && other.beat > v.beat + EPS && other.beat <= cutBeat + EPS);
    const activeKeys = (['expression', 'pan', 'pitchBend'] as const).filter(key => v[key] !== undefined && !preemptedBeforeCut(key));
    const cutCross = v.beat < cutBeat - EPS && end > cutBeat + EPS && activeKeys.length > 0;
    const first: { -readonly [K in keyof MusicalControlChange]: MusicalControlChange[K] } = cutCross
      ? { ...v, transition: cutBeat - v.beat }
      : { ...v };
    const second: { -readonly [K in keyof MusicalControlChange]: MusicalControlChange[K] } | undefined = cutCross
      ? { beat: cutBeat, transition: end - cutBeat }
      : undefined;

    for (const key of ['expression', 'pan', 'pitchBend'] as const) {
      const target = v[key];

      if (target === undefined) {
        continue;
      }

      const prev = curves.get(key);
      let from = Number(key !== 'pan');

      if (prev) {
        from =
          startSec >= prev.end
            ? prev.to
            : prev.from + ((prev.to - prev.from) * (startSec - prev.start)) / Math.max(EPS, prev.end - prev.start);
      }

      const to = key === 'pitchBend' ? 2 ** (target / 12) : target;
      curves.set(key, { start: startSec, end: endSec, from, to });

      if (cutCross && activeKeys.includes(key) && endSec > startSec) {
        const cutSec = tempo.beatToTime(cutBeat);
        const level = from + ((to - from) * (cutSec - startSec)) / (endSec - startSec);
        first[key] = key === 'pitchBend' ? 12 * Math.log2(level) : level;

        if (second) {
          second[key] = target;
        }
      }
    }

    out.push(first);

    if (second) {
      out.push(second);
    }
  }

  return out.sort((a, b) => a.beat - b.beat);
};

const extractControlsSpan = (
  track: Track,
  tempo: TempoMap,
  start: number,
  end: number,
  removeFromTrack: boolean,
): MusicalControlChange[] => {
  if (!track.controls.length) {
    return [];
  }

  let list = splitControlsAt(track.controls, tempo, start);
  list = splitControlsAt(list, tempo, end);
  const owned: MusicalControlChange[] = [];
  const kept: MusicalControlChange[] = [];

  for (const v of list) {
    if (v.beat >= start - EPS && v.beat < end - EPS) {
      owned.push({ ...v, beat: Math.max(0, v.beat - start) });
    } else {
      kept.push(v);
    }
  }

  if (removeFromTrack) {
    track.controls = kept;

    if (owned.some(v => v.expression !== undefined)) {
      track.expressionEdited = true;
    }
  }

  return owned;
};

const insertControlsSpan = (track: Track, relControls: MusicalControlChange[], destStart: number) => {
  if (!relControls.length) {
    return;
  }

  for (const v of relControls) {
    const absBeat = destStart + v.beat;

    if (absBeat >= -EPS && absBeat <= 4096 + EPS) {
      const clampedBeat = Math.max(0, Math.min(4096, absBeat));
      const maxTrans = Math.max(0, 4096 - clampedBeat);
      const next: MusicalControlChange = {
        ...v,
        beat: clampedBeat,
        ...(v.transition !== undefined ? { transition: Math.min(v.transition, maxTrans) } : {}),
      };

      track.controls.push(next);

      if (next.expression !== undefined) {
        track.expressionEdited = true;
      }
    }
  }

  track.controls.sort((a, b) => a.beat - b.beat);
};

/** Returns clip-local expression polyline segments [beatOffset, endOffset, from, to] if the clip owns expression points. */
export const clipExpressionSegments = (
  t: Track,
  c: Clip,
  anchors: ReturnType<typeof expressionCurve>,
): Array<{ beat: number; end: number; from: number; to: number }> => {
  const clipEnd = c.start + c.length;
  const hasOwn = t.controls.some(v => v.expression !== undefined && v.beat >= c.start - EPS && v.beat < clipEnd - EPS);

  if (!hasOwn) {
    return [];
  }

  const segs: Array<{ beat: number; end: number; from: number; to: number }> = [];

  for (const a of anchors) {
    const isStep = a.end <= a.beat + EPS;

    if (isStep) {
      if (a.beat < c.start - EPS || a.beat >= clipEnd - EPS) {
        continue;
      }
    } else if (a.end <= c.start + EPS || a.beat >= clipEnd - EPS) {
      continue;
    }

    const span = a.end - a.beat;
    const s = Math.max(c.start, a.beat);
    const e = Math.min(clipEnd, a.end);
    const from = span > EPS ? a.from + ((a.to - a.from) * (s - a.beat)) / span : a.from;
    const to = span > EPS ? a.from + ((a.to - a.from) * (e - a.beat)) / span : a.to;
    segs.push({ beat: s - c.start, end: e - c.start, from, to });
  }

  return segs;
};

/** Returns track-level expression points strictly outside all clips on the track (for visually distinct track automation rendering). */
export const trackOnlyExpressionPoints = (t: Track): Array<{ beat: number; expression: number; transition: number }> =>
  t.controls
    .filter(v => v.expression !== undefined && !t.clips.some(c => v.beat >= c.start - EPS && v.beat < c.start + c.length - EPS))
    .map(v => ({ beat: v.beat, expression: v.expression!, transition: v.transition ?? 0 }))
    .sort((a, b) => a.beat - b.beat);

/**
 * Resolves the owning clip on a track at an absolute project beat.
 * Prefers the explicitly targeted clip if it contains absBeat; otherwise uses
 * a deterministic latest-start, lowest-index tie-break across overlapping clips.
 */
export const resolveClipAtBeat = (track: Track, absBeat: number, preferredClip?: number): DestinationResult => {
  const candidates: number[] = [];

  for (let i = 0; i < track.clips.length; i++) {
    const c = track.clips[i];

    if (absBeat >= c.start && absBeat < c.start + c.length) {
      candidates.push(i);
    }
  }

  if (!candidates.length) {
    return { kind: 'gap' };
  }

  if (preferredClip !== undefined && candidates.includes(preferredClip)) {
    return { kind: 'clip', clip: preferredClip, ambiguous: candidates.length > 1, candidates };
  }

  candidates.sort((a, b) => track.clips[b].start - track.clips[a].start || a - b);

  return { kind: 'clip', clip: candidates[0], ambiguous: candidates.length > 1, candidates };
};

/** Computes navigation extent with ~15% right-side breathing room, bounded to max project length. */
export const navigationExtent = (projectEnd: number): number => {
  const base = Math.max(4, projectEnd);

  return Math.min(4096, Number((base * 1.15).toFixed(3)));
};

/** Computes a bar-aligned clip around rawBeat on trackIndex, clamped safely between any neighboring clips. */
export const barAlignedClipBounds = (
  p: Project,
  trackIndex: number,
  rawBeat: number,
  minDuration = 0.25,
): { start: number; length: number } | undefined => {
  const track = p.tracks[trackIndex];

  if (!track || rawBeat < 0 || rawBeat >= 4096) {
    return undefined;
  }

  const map = new TimeSignatureMap(p.meter);
  const bar = map.barAt(rawBeat);
  const barStart = map.positionToBeat({ bar, beat: 0 });
  const barEnd = Math.min(4096, map.positionToBeat({ bar: bar + 1, beat: 0 }));

  let leftBound = 0;
  let rightBound = 4096;

  for (const clip of track.clips) {
    const end = clip.start + clip.length;

    if (rawBeat >= clip.start && rawBeat < end) {
      return undefined;
    }

    if (end <= rawBeat && end > leftBound) {
      leftBound = end;
    }

    if (clip.start >= rawBeat && clip.start < rightBound) {
      rightBound = clip.start;
    }
  }

  const start = Math.max(leftBound, Math.min(rawBeat, barStart));
  const end = Math.min(rightBound, Math.max(barEnd, rawBeat + minDuration));
  const length = end - start;

  if (length < 0.02) {
    return undefined;
  }

  return { start, length };
};

/** Generates aligned meter-aware bar, beat, and subdivision ticks adapted to zoom density, with optional elapsed-time captions. */
export const buildRulerTicks = (meter: Project['meter'], length: number, zoom: number, tempo?: Project['tempo']): RulerTick[] => {
  const map = new TimeSignatureMap(meter);
  const tempoMap = tempo ? new TempoMap(tempo) : undefined;
  const ticks: RulerTick[] = [];
  const totalBars = Math.max(1, map.barAt(length) + 1);
  const sampleBarLen = map.positionToBeat({ bar: 1, beat: 0 }) - map.positionToBeat({ bar: 0, beat: 0 });
  const sampleBarPx = Math.max(0.01, sampleBarLen * zoom);

  let labelStride = 1;

  while (sampleBarPx * labelStride < 42 && labelStride < 256) {
    labelStride *= 2;
  }

  const timeStride = Math.max(labelStride, Math.ceil(96 / Math.max(0.01, sampleBarPx) / labelStride) * labelStride);

  for (let bar = 0; bar <= totalBars; bar++) {
    const barStart = map.positionToBeat({ bar, beat: 0 });

    if (barStart > length + 1e-6) {
      break;
    }

    const nextBarStart = map.positionToBeat({ bar: bar + 1, beat: 0 });
    const barLen = Math.max(0.25, nextBarStart - barStart);
    const barPx = barLen * zoom;
    const isLabeled = bar % labelStride === 0;
    const showTime = !!tempoMap && isLabeled && bar % timeStride === 0;

    if (isLabeled || barPx >= 10) {
      ticks.push({
        beat: barStart,
        kind: 'bar',
        label: isLabeled ? String(bar + 1) : undefined,
        timeLabel: showTime ? formatElapsedTime(tempoMap.beatToTime(barStart), false) : undefined,
      });
    }

    if (barStart >= length) {
      break;
    }

    // Active meter at barStart
    let active = meter[0];

    for (const m of meter) {
      if (m.beat <= barStart + 1e-6) {
        active = m;
      }
    }

    const beatStep = 4 / active.denominator;
    const beatPx = beatStep * zoom;

    if (beatPx >= 16) {
      const beatsInBar = Math.max(1, Math.round(barLen / beatStep));
      const showBeatLabel = beatPx >= 46;
      let subDiv = 1;

      if (beatPx >= 112) {
        subDiv = 4;
      } else if (beatPx >= 56) {
        subDiv = 2;
      }

      for (let b = 0; b < beatsInBar; b++) {
        const beatPos = barStart + b * beatStep;

        if (b > 0 && beatPos < length) {
          ticks.push({
            beat: beatPos,
            kind: 'beat',
            label: showBeatLabel ? `${bar + 1}.${b + 1}` : undefined,
          });
        }

        if (subDiv > 1) {
          const subStep = beatStep / subDiv;

          for (let sub = 1; sub < subDiv; sub++) {
            const subPos = beatPos + sub * subStep;

            if (subPos < nextBarStart - 1e-6 && subPos < length) {
              ticks.push({ beat: subPos, kind: 'sub' });
            }
          }
        }
      }
    }
  }

  return ticks;
};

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
    case 'multinotes': {
      const spans = s.items.map(ref => {
        const c = getClip(p, ref);
        const n = c.notes[ref.index];

        return [c.start + n.beat, c.start + n.beat + n.duration] as const;
      });

      return { start: Math.min(...spans.map(x => x[0])), end: Math.max(...spans.map(x => x[1])) };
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

type Fragment = { track: number; clip: Clip; controls?: MusicalControlChange[] };
type MultiNotePart = { track: number; clip: number; offset: number; note: Note };
export type BufferData =
  | { kind: 'tracks'; tracks: Track[] }
  | { kind: 'notes'; notes: Note[]; start: number }
  | { kind: 'multinotes'; parts: MultiNotePart[]; start: number; end: number }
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

  if (s.kind === 'multinotes') {
    const parts = s.items.map(ref => {
      const c = getClip(p, ref);
      const n = c.notes[ref.index];

      return { track: ref.track, clip: ref.clip, offset: c.start + n.beat - start, note: n };
    });

    return { kind: 'multinotes', parts, start, end };
  }

  const tempo = new TempoMap(p.tempo);
  const refs = s.kind === 'clips' ? s.items : clipsIn(p, s);
  const tracks = s.kind === 'time' ? s.tracks : [...new Set(refs.map(i => i.track))];
  const parts = refs.map(ref => {
    const clip = s.kind === 'clips' ? getClip(p, ref) : fragment(getClip(p, ref), start, end);
    const controls = extractControlsSpan(p.tracks[ref.track], tempo, clip.start, clip.start + clip.length, false);

    return { track: ref.track, clip, controls };
  });

  return { kind: s.kind, tracks, parts, start, end };
};

const eraseTime = (p: Project, r: Slice) => {
  const tempo = new TempoMap(p.tempo);

  for (const i of r.tracks) {
    const t = p.tracks[i];
    extractControlsSpan(t, tempo, r.start, r.end, true);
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
    case 'multinotes': {
      const byClip = new Map<Clip, Set<number>>();

      for (const ref of s.items) {
        const c = p.tracks[ref.track]?.clips[ref.clip];

        if (!c) {
          continue;
        }

        let set = byClip.get(c);

        if (!set) {
          set = new Set<number>();
          byClip.set(c, set);
        }

        set.add(ref.index);
      }

      for (const [c, set] of byClip) {
        c.notes = c.notes.filter((_, i) => !set.has(i));
      }

      break;
    }
    case 'tracks':
      p.tracks = p.tracks.filter((_, i) => !s.items.includes(i));
      break;
    case 'clips': {
      const tempo = new TempoMap(p.tempo);
      const clips = new Set(s.items.map(r => getClip(p, r)));

      for (const t of p.tracks) {
        const removing = t.clips.filter(c => clips.has(c));
        const keeping = t.clips.filter(c => !clips.has(c));

        for (const c of removing) {
          // Remove clip-bound controls not shared with any remaining clip on this track.
          const extracted = extractControlsSpan(t, tempo, c.start, c.start + c.length, true);
          const shared = extracted.filter(v =>
            keeping.some(k => c.start + v.beat >= k.start - EPS && c.start + v.beat < k.start + k.length - EPS),
          );
          insertControlsSpan(t, shared, c.start);
        }

        t.clips = keeping;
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
    const targetTrack = p.tracks[at.track];

    if (!targetTrack) {
      throw Error('Destination track no longer exists');
    }

    // Preflight every destination before mutating so invalid pastes reject atomically.
    const plan = b.notes.map(n => {
      const absBeat = beat + (n.beat - b.start);
      const dest = resolveClipAtBeat(targetTrack, absBeat, at.clip);

      if (dest.kind === 'gap') {
        throw Error('Paste would put notes outside a clip');
      }

      return { note: n, clipIdx: dest.clip, absBeat };
    });

    const placed: NoteRef[] = plan.map(({ note, clipIdx, absBeat }) => {
      const dest = targetTrack.clips[clipIdx];
      detach(note);
      note.beat = absBeat - dest.start;

      return { track: at.track, clip: clipIdx, index: dest.notes.push(note) - 1 };
    });

    return normalizeNotes(placed);
  }

  if (b.kind === 'multinotes') {
    // Preflight EVERY track and clip destination before mutating so partial commits are impossible.
    const plan = b.parts.map(part => {
      const targetTrack = p.tracks[part.track];

      if (!targetTrack) {
        throw Error('Destination track no longer exists');
      }

      const absBeat = beat + part.offset;
      const dest = resolveClipAtBeat(targetTrack, absBeat, part.clip);

      if (dest.kind === 'gap') {
        throw Error('Paste would put notes outside a clip');
      }

      return { part, targetTrack, clipIdx: dest.clip, absBeat };
    });

    const placed: NoteRef[] = plan.map(({ part, targetTrack, clipIdx, absBeat }) => {
      const dest = targetTrack.clips[clipIdx];
      detach(part.note);
      part.note.beat = absBeat - dest.start;

      return { track: part.track, clip: clipIdx, index: dest.notes.push(part.note) - 1 };
    });

    return normalizeNotes(placed);
  }

  const offset = at.track - Math.min(...b.tracks);
  const tracks = b.tracks.map(i => i + offset);

  if (tracks.some(i => !p.tracks[i])) {
    throw Error('Not enough destination tracks');
  }

  const range = slice(beat, beat + (b.end - b.start), tracks);

  if (b.kind === 'clips') {
    for (const { track, clip } of b.parts) {
      const destTrack = p.tracks[track + offset];
      const ns = beat + (clip.start - b.start);
      const ne = ns + clip.length;

      if (ns < -EPS || ne > 4096 + EPS) {
        throw Error('Clip would exceed project bounds');
      }

      if (hasClipOverlap(destTrack, ns, ne)) {
        throw Error('Destination overlaps an existing clip');
      }
    }
  }

  if (b.kind === 'time') {
    eraseTime(p, range);
  }

  const items = b.parts.map(({ track, clip, controls }) => {
    clip.notes.forEach(detach);
    track += offset;
    clip.start = beat + (clip.start - b.start);

    if (controls?.length) {
      insertControlsSpan(p.tracks[track], controls, clip.start);
    }

    return { track, clip: p.tracks[track].clips.push(clip) - 1 };
  });
  ensureClip(p);

  return b.kind === 'time' ? range : { kind: 'clips', items };
};

export const shift = (p: Project, s: Selection, beats: number, steps: number, resize = false, edge: 'end' | 'start' = 'end'): Selection => {
  if (!Number.isInteger(steps) || !Number.isFinite(beats)) {
    throw Error('Invalid move');
  }

  if ((s.kind === 'tracks' && (resize || beats !== 0)) || (resize && steps !== 0) || (!steps && !beats)) {
    throw Error('Use horizontal movement to resize or integer rows to reorder tracks');
  }

  if (s.kind === 'notes' || s.kind === 'multinotes') {
    const entries = noteEntries(s);
    const relocated: Array<{ from: NoteRef; toClip: number; absBeat: number; note: Note }> = [];
    const nextRefs: NoteRef[] = [];

    for (const ref of entries) {
      const trackObj = p.tracks[ref.track];
      const c = trackObj.clips[ref.clip];
      const n = c.notes[ref.index];

      if (resize) {
        if (edge === 'start') {
          const oldEnd = n.beat + n.duration;
          const nextBeat = Math.max(0, Math.min(oldEnd - 0.001, n.beat + beats));
          n.beat = nextBeat;
          n.duration = oldEnd - nextBeat;
        } else {
          n.duration = Math.max(0.001, n.duration + beats);
          const neededEnd = c.start + n.beat + n.duration;

          if (neededEnd > c.start + c.length) {
            // Bounded auto-extend: grow clip right edge up to next sibling clip on same track, never overwriting neighbors.
            let rightLimit = 4096;

            for (const other of trackObj.clips) {
              if (other !== c && other.start >= c.start + c.length - 1e-6 && other.start < rightLimit) {
                rightLimit = other.start;
              }
            }

            const extendedEnd = Math.min(rightLimit, neededEnd);

            if (extendedEnd > c.start + c.length) {
              c.length = extendedEnd - c.start;
            }
          }
        }

        nextRefs.push(ref);
      } else {
        const absBeat = c.start + n.beat + beats;
        const nextPitch = n.note + steps;

        if (nextPitch < 0 || nextPitch > 127) {
          throw Error('Pitch out of range');
        }

        if (absBeat >= c.start && absBeat < c.start + c.length) {
          n.beat = absBeat - c.start;
          n.note = nextPitch;
          nextRefs.push(ref);
        } else {
          const resolved = resolveClipAtBeat(trackObj, absBeat, ref.clip);

          if (resolved.kind === 'clip') {
            relocated.push({
              from: ref,
              toClip: resolved.clip,
              absBeat,
              note: { ...n, note: nextPitch },
            });
          } else if (absBeat >= c.start + c.length && absBeat < 4096) {
            // Bounded auto-extend right into open space without overlapping any sibling clip.
            let rightLimit = 4096;

            for (const other of trackObj.clips) {
              if (other !== c && other.start >= c.start + c.length - 1e-6 && other.start < rightLimit) {
                rightLimit = other.start;
              }
            }

            if (absBeat >= rightLimit) {
              throw Error('Outside clip');
            }

            const neededEnd = Math.min(rightLimit, Math.max(absBeat + n.duration, absBeat + 0.25));
            c.length = Math.max(c.length, neededEnd - c.start);
            n.beat = absBeat - c.start;
            n.note = nextPitch;
            nextRefs.push(ref);
          } else if (absBeat >= 0 && absBeat < c.start) {
            // Bounded auto-extend left into open space without overlapping any sibling clip.
            let leftLimit = 0;

            for (const other of trackObj.clips) {
              const otherEnd = other.start + other.length;

              if (other !== c && otherEnd <= c.start + 1e-6 && otherEnd > leftLimit) {
                leftLimit = otherEnd;
              }
            }

            if (absBeat < leftLimit) {
              throw Error('Outside clip');
            }

            const shiftLeft = c.start - absBeat;
            c.start = absBeat;
            c.length += shiftLeft;

            for (const existing of c.notes) {
              existing.beat += shiftLeft;
            }

            n.beat = 0;
            n.note = nextPitch;
            nextRefs.push(ref);
          } else {
            throw Error('Outside clip');
          }
        }
      }
    }

    if (relocated.length) {
      // Remove relocated notes from source clips without shifting indices prematurely
      const toRemove = new Map<string, Set<number>>();
      const stayedNotes = nextRefs.map(ref => ({ ref, obj: p.tracks[ref.track].clips[ref.clip].notes[ref.index] }));

      for (const item of relocated) {
        const key = `${item.from.track}:${item.from.clip}`;
        let set = toRemove.get(key);

        if (!set) {
          set = new Set<number>();
          toRemove.set(key, set);
        }

        set.add(item.from.index);
      }

      for (const [key, set] of toRemove) {
        const [tr, cl] = key.split(':').map(Number);
        p.tracks[tr].clips[cl].notes = p.tracks[tr].clips[cl].notes.filter((_, idx) => !set.has(idx));
      }

      const finalRefs: NoteRef[] = stayedNotes.map(({ ref, obj }) => ({
        track: ref.track,
        clip: ref.clip,
        index: p.tracks[ref.track].clips[ref.clip].notes.indexOf(obj),
      }));

      for (const item of relocated) {
        const dest = p.tracks[item.from.track].clips[item.toClip];
        const placed = { ...item.note, beat: Math.max(0, item.absBeat - dest.start) };
        finalRefs.push({ track: item.from.track, clip: item.toClip, index: dest.notes.push(placed) - 1 });
      }

      return normalizeNotes(finalRefs);
    }

    return s;
  } else if (s.kind === 'clips') {
    const tempo = new TempoMap(p.tempo);
    const movingClips = new Set(s.items.map(r => getClip(p, r)));

    if (resize) {
      // Preflight non-overlapping right-edge resize before mutating.
      for (const ref of s.items) {
        const t = p.tracks[ref.track];
        const c = getClip(p, ref);
        const nextLen = c.length + beats;

        if (nextLen < 0.001 || c.start + nextLen > 4096 + EPS) {
          throw Error('Invalid clip length');
        }

        if (hasClipOverlap(t, c.start, c.start + nextLen, new Set([c]))) {
          throw Error('Resize would overlap another clip');
        }
      }

      for (const ref of s.items) {
        getClip(p, ref).length += beats;
      }

      return s;
    }

    // Preflight non-overlapping destination for single-track and cross-track clip moves.
    for (const ref of s.items) {
      const destTrack = p.tracks[ref.track + steps];

      if (!destTrack) {
        throw Error('Not enough destination tracks');
      }

      const c = getClip(p, ref);
      const ns = c.start + beats;
      const ne = ns + c.length;

      if (ns < -EPS || ne > 4096 + EPS) {
        throw Error('Clip would exceed project bounds');
      }

      if (hasClipOverlap(destTrack, ns, ne, movingClips)) {
        throw Error('Move would overlap another clip');
      }
    }

    if (steps) {
      const data = copy(p, s);
      const at = bounds(p, s).start + beats;

      for (const ref of s.items) {
        const t = p.tracks[ref.track];
        const c = getClip(p, ref);
        extractControlsSpan(t, tempo, c.start, c.start + c.length, true);
      }

      for (const t of p.tracks) {
        t.clips = t.clips.filter(c => !movingClips.has(c));
      }

      return paste(p, data, { track: Math.min(...s.items.map(r => r.track)) + steps, clip: 0 }, at);
    }

    // Same-track move: extract clip-bound controls first, shift clip starts, then reinsert at new beats.
    const movedControls = s.items.map(ref => {
      const t = p.tracks[ref.track];
      const c = getClip(p, ref);

      return { track: t, clip: c, controls: extractControlsSpan(t, tempo, c.start, c.start + c.length, true) };
    });

    for (const { clip } of movedControls) {
      clip.start += beats;
    }

    for (const { track, clip, controls } of movedControls) {
      insertControlsSpan(track, controls, clip.start);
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

  if (s.kind === 'notes' || s.kind === 'multinotes') {
    return noteEntries(s).some(ref => {
      const c = p.tracks[ref.track]?.clips[ref.clip];
      const n = c?.notes[ref.index];

      return !!c && !!n && c.start + n.beat < beat && c.start + n.beat + n.duration > beat;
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

/**
 * Quantizes selected notes against the absolute project grid, relocating across
 * same-track clip boundaries when needed and clamping cleanly if a gap would occur.
 */
export const quantizeNotes = (p: Project, s: Selection, grid: number): Selection => {
  const entries = noteEntries(s);

  if (!entries.length || !Number.isFinite(grid) || grid <= 0) {
    return s;
  }

  const relocated: Array<{ from: NoteRef; toClip: number; absBeat: number; note: Note }> = [];
  const stayedRefs: NoteRef[] = [];

  for (const ref of entries) {
    const trackObj = p.tracks[ref.track];
    const clip = trackObj?.clips[ref.clip];
    const n = clip?.notes[ref.index];

    if (!trackObj || !clip || !n) {
      continue;
    }

    const absBeat = clip.start + n.beat;
    const quantizedAbs = Math.max(0, Math.round(absBeat / grid) * grid);
    const dest = resolveClipAtBeat(trackObj, quantizedAbs, ref.clip);

    if (dest.kind === 'clip') {
      if (dest.clip === ref.clip) {
        n.beat = quantizedAbs - clip.start;
        stayedRefs.push(ref);
      } else {
        relocated.push({ from: ref, toClip: dest.clip, absBeat: quantizedAbs, note: { ...n } });
      }
    } else {
      // Quantized beat fell into a gap outside any clip on this track: keep safely inside owning clip.
      const maxLocal = Math.max(0, clip.length - Math.min(grid, 0.02));
      n.beat = Math.min(maxLocal, Math.max(0, quantizedAbs - clip.start));
      stayedRefs.push(ref);
    }
  }

  if (!relocated.length) {
    return s;
  }

  const toRemove = new Map<string, Set<number>>();
  const stayedNotes = stayedRefs.map(ref => ({ ref, obj: p.tracks[ref.track].clips[ref.clip].notes[ref.index] }));

  for (const item of relocated) {
    const key = `${item.from.track}:${item.from.clip}`;
    let set = toRemove.get(key);

    if (!set) {
      set = new Set<number>();
      toRemove.set(key, set);
    }

    set.add(item.from.index);
  }

  for (const [key, set] of toRemove) {
    const [tr, cl] = key.split(':').map(Number);
    p.tracks[tr].clips[cl].notes = p.tracks[tr].clips[cl].notes.filter((_, idx) => !set.has(idx));
  }

  const finalRefs: NoteRef[] = stayedNotes.map(({ ref, obj }) => ({
    track: ref.track,
    clip: ref.clip,
    index: p.tracks[ref.track].clips[ref.clip].notes.indexOf(obj),
  }));

  for (const item of relocated) {
    const dest = p.tracks[item.from.track].clips[item.toClip];
    const placed = { ...item.note, beat: Math.max(0, item.absBeat - dest.start) };
    finalRefs.push({ track: item.from.track, clip: item.toClip, index: dest.notes.push(placed) - 1 });
  }

  return normalizeNotes(finalRefs);
};

export const split = (p: Project, s: Selection, beat: number): Selection => {
  if (s.kind === 'notes' || s.kind === 'multinotes') {
    const entries = noteEntries(s);
    const items: NoteRef[] = [];
    const incomingByTrack = new Map<number, Map<string, string>>();

    for (const ref of entries) {
      const c = getClip(p, ref);
      const n = c.notes[ref.index];
      const at = beat - c.start;

      if (n.beat < at && n.beat + n.duration > at) {
        if (n.tie) {
          let map = incomingByTrack.get(ref.track);

          if (!map) {
            map = new Map<string, string>();
            incomingByTrack.set(ref.track, map);
          }

          map.set(n.tie, crypto.randomUUID());
        }

        const addedIndex = c.notes.push({ ...n, beat: at, duration: n.beat + n.duration - at }) - 1;
        n.duration = at - n.beat;
        items.push(ref, { track: ref.track, clip: ref.clip, index: addedIndex });
      }
    }

    // A new attack keeps its outgoing continuation. Earlier fragments form a separate chain.
    for (const [trackIdx, incoming] of incomingByTrack) {
      for (const clip of p.tracks[trackIdx].clips) {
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

    return normalizeNotes(items);
  }

  if (s.kind === 'none') {
    throw Error('Select clips, tracks or time first');
  }

  const tempo = new TempoMap(p.tempo);
  const items: Ref[] = [];
  const selected = s.kind === 'clips' ? new Set(s.items.map(ref => getClip(p, ref))) : undefined;
  p.tracks.forEach((t, track) => {
    if ((s.kind === 'tracks' && !s.items.includes(track)) || (s.kind === 'time' && !s.tracks.includes(track))) {
      return;
    }

    const fragments = new Set<Clip>();
    const appliedCuts = new Set<number>();
    t.clips = t.clips.flatMap(c => {
      if (selected && !selected.has(c)) {
        return [c];
      }

      const cuts = (s.kind === 'time' ? [s.start, s.end] : [beat]).filter(x => x > c.start && x < c.start + c.length);

      if (!cuts.length) {
        return [c];
      }

      for (const cut of cuts) {
        appliedCuts.add(cut);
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

    for (const cut of [...appliedCuts].sort((a, b) => a - b)) {
      t.controls = splitControlsAt(t.controls, tempo, cut);
    }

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
