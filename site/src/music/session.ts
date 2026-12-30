import { AuditionBridge } from './audition';
import { type Command, type EditCommand, execute, type Manager, register } from './commands';
import {
  audition,
  bounds,
  type BufferData,
  canSplit,
  clear,
  clipsIn,
  copy,
  getClip,
  indices,
  navigationExtent,
  normalizeNotes,
  noteEntries,
  type NoteRef,
  paste,
  pick,
  quantizeNotes,
  type Ref,
  remove,
  resolveClipAtBeat,
  same,
  type Selection,
  shift,
  slice,
  split,
} from './editing';
import { Engine, trackLiveKey } from './engine';
import { bundle, download, readMidi, samples, writeMidi } from './files';
import { History, type Note, preset, type Project, project, validate } from './project';

const storage = (key: string, data?: Project) =>
  new Promise<Project | undefined>((resolve, reject) => {
    const request = indexedDB.open('exo-music-v1', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('sessions');
    request.onerror = () => reject(request.error ?? Error('Cannot open storage'));

    request.onsuccess = () => {
      const db = request.result;
      const tx = db.transaction('sessions', data ? 'readwrite' : 'readonly');
      const store = tx.objectStore('sessions');
      const read = data ? undefined : store.get(key);

      if (data) {
        store.put(data, key);
      }

      tx.oncomplete = () => {
        db.close();
        resolve(read?.result);
      };

      tx.onabort = () => {
        db.close();
        reject(tx.error ?? Error('Save failed'));
      };
    };
  });

const localAudition = () =>
  import.meta.env?.DEV &&
  typeof window !== 'undefined' &&
  window === window.top &&
  location.origin === 'http://127.0.0.1:4321' &&
  location.search === '?audition';

export class Session {
  bridge?: AuditionBridge;
  // A cancelled OfflineAudioContext can outlive the connection that started it.
  renderingAudition = false;
  revision = 0;
  private readonly recoveryKey = localAudition() ? 'audition-autosave' : 'autosave';
  history = new History(localAudition() ? project() : project(0));
  engine = new Engine();
  index = 0;
  ci = 0;
  ri = 0;
  focus: Selection = clear;
  clipboard?: BufferData;
  repeat = false;
  timeTool = false;
  additive = false;
  snap = true;
  auditionNotes = true;
  activePane: 'arrange' | 'piano' = 'arrange';
  pianoClips: Ref[] = this.history.current.tracks[0].clips.map((_, clip) => ({ track: 0, clip }));
  hasAuthoredLoop = false;
  instrumentError = '';
  errorBanner = '';
  private prevLoop = {
    loop: this.history.current.loop,
    start: this.history.current.start,
    end: this.history.current.end,
  };
  private preparing?: symbol;
  private switchAbort?: AbortController;
  private switchToken = 0;
  private pendingPreset = false;

  get agentBlocked() {
    return this.pendingPreset || this.recording;
  }

  private activeResync?: Promise<void>;
  private activeListen?: Promise<unknown>;
  private auditionScope?: Extract<Selection, { kind: 'time' }>;
  private focusPast: Array<{
    before: { focus: Selection; index: number; ci: number; ri: number; pianoClips: Ref[]; activePane: 'arrange' | 'piano' };
    after: { focus: Selection; index: number; ci: number; ri: number; pianoClips: Ref[]; activePane: 'arrange' | 'piano' };
  }> = [];
  private focusFuture: Array<{
    before: { focus: Selection; index: number; ci: number; ri: number; pianoClips: Ref[]; activePane: 'arrange' | 'piano' };
    after: { focus: Selection; index: number; ci: number; ri: number; pianoClips: Ref[]; activePane: 'arrange' | 'piano' };
  }> = [];

  private captureViewContext() {
    return {
      focus: structuredClone(this.focus),
      index: this.index,
      ci: this.ci,
      ri: this.ri,
      pianoClips: structuredClone(this.pianoClips),
      activePane: this.activePane,
    };
  }

  syncHistoryAfter() {
    const entry = this.focusPast.at(-1);

    if (entry) {
      entry.after = this.captureViewContext();
    }
  }

  private validateSelection(p: Project, sel: Selection): Selection {
    switch (sel.kind) {
      case 'none':
        return clear;
      case 'tracks': {
        const items = sel.items.filter(i => i >= 0 && i < p.tracks.length);

        return items.length ? { kind: 'tracks', items } : clear;
      }
      case 'clips': {
        const items = sel.items.filter(r => Boolean(p.tracks[r.track]?.clips[r.clip]));

        return items.length ? { kind: 'clips', items } : clear;
      }
      case 'notes': {
        const c = p.tracks[sel.track]?.clips[sel.clip];

        if (!c) {
          return clear;
        }

        const items = sel.items.filter(idx => idx >= 0 && idx < c.notes.length);

        return items.length ? { kind: 'notes', track: sel.track, clip: sel.clip, items } : clear;
      }
      case 'multinotes': {
        const items = sel.items.filter(r => Boolean(p.tracks[r.track]?.clips[r.clip]?.notes[r.index]));

        return normalizeNotes(items);
      }
      case 'time': {
        const tracks = sel.tracks.filter(i => i >= 0 && i < p.tracks.length);

        return tracks.length && sel.end > sel.start ? { ...sel, tracks } : clear;
      }
    }
  }

  clearAuditionScope() {
    this.auditionScope = undefined;
  }

  private interrupt() {
    this.preparing = undefined;
    this.engine.stop(false);
    this.clearKeys();
    this.message = 'Stopped';
  }

  get selection() {
    if (this.focus.kind === 'notes') {
      return this.focus.items;
    }

    return [];
  }

  set selection(items: number[]) {
    this.setFocus(items.length ? { kind: 'notes', ...this.ref, items } : clear);
  }

  get selectedNotes(): NoteRef[] {
    return noteEntries(this.focus);
  }

  setSelectedNotes(entries: NoteRef[]) {
    this.applySelection(normalizeNotes(entries));
  }

  setDrawTarget(ref: Ref) {
    const p = this.read();

    if (!p.tracks[ref.track]?.clips[ref.clip]) {
      return;
    }

    const prevTrack = this.index;
    this.index = ref.track;
    this.ci = ref.clip;
    this.pianoClips = this.normalizePianoClips(p, [...this.allClipsForTrack(p, ref.track), ...this.pianoClips, ref], ref.track);

    if (prevTrack !== this.index) {
      this.engine.detach();
      this.ri = 0;

      if (this.engine.input) {
        void this.engine.listen(p, this.track).catch(this.report);
      }
    }

    this.clearKeys();
    this.refresh();
  }

  private allClipsForTrack(p: Project, trackIndex: number): Ref[] {
    const tr = p.tracks[trackIndex];

    return tr ? tr.clips.map((_, clip) => ({ track: trackIndex, clip })) : [];
  }

  private normalizePianoClips(p: Project, candidate: Ref[], activeTrack = this.index): Ref[] {
    const out: Ref[] = [];
    const tIdx = Math.min(Math.max(0, activeTrack), p.tracks.length - 1);

    // Track-centric hybrid: always include every clip of the active track so sibling notes are never hidden.
    for (const ref of [...this.allClipsForTrack(p, tIdx), ...candidate]) {
      if (p.tracks[ref.track]?.clips[ref.clip] && !out.some(other => same(other, ref))) {
        out.push({ track: ref.track, clip: ref.clip });
      }
    }

    out.sort((a, b) => a.track - b.track || a.clip - b.clip);

    if (!out.length) {
      const c = Math.min(this.ci, p.tracks[tIdx].clips.length - 1);

      return [{ track: tIdx, clip: c }];
    }

    return out;
  }

  get ref() {
    return { track: this.index, clip: this.ci };
  }

  get range() {
    return this.focus.kind === 'time' ? this.focus : undefined;
  }

  get selectedTracks() {
    const s = this.focus;

    if (s.kind === 'time') {
      return s.tracks;
    }

    if (s.kind === 'tracks') {
      return s.items;
    }

    if (s.kind === 'clips') {
      return [...new Set(s.items.map(x => x.track))];
    }

    return [this.index];
  }

  setActivePane(pane: 'arrange' | 'piano') {
    this.activePane = pane;
  }

  private setFocus(next: Selection) {
    if (this.range && this.focus !== next) {
      this.repeat = false;

      if (this.auditionScope) {
        this.auditionScope = undefined;

        if (this.engine.playback?.state === 'playing') {
          const resyncPromise = this.engine.resync(this.read(), this.report);
          this.activeResync = resyncPromise;
          void resyncPromise.catch(this.report);
        } else if (this.engine.playback?.paused || this.preparing) {
          this.preparing = undefined;
          this.engine.stopPlayback(false);
        }
      }
    }

    this.focus = next;
  }

  applySelection(next: Selection) {
    if ('items' in next && !next.items.length) {
      next = clear;
    }

    this.setFocus(next);
    const p = this.read();

    if (next.kind === 'notes' || next.kind === 'multinotes') {
      this.activePane = 'piano';
      const refs = noteEntries(next).map(n => ({ track: n.track, clip: n.clip }));
      this.pianoClips = this.normalizePianoClips(p, [...this.pianoClips, ...refs]);
    } else if (next.kind !== 'none') {
      this.activePane = 'arrange';
    }

    if (next.kind === 'time') {
      // Editing/range selection must stay independent of transport: never stop playback or move playhead.
      const track = next.tracks[0];
      const clips = p.tracks[track].clips;
      const active = clips.findIndex(c => c.start <= next.start && next.start < c.start + c.length);
      const intersecting = active < 0 ? clips.findIndex(c => c.start < next.end && c.start + c.length > next.start) : active;
      this.pianoClips = this.normalizePianoClips(p, clipsIn(p, next), track);
      this.select(track, Math.max(0, intersecting), true);
    } else if (next.kind === 'tracks') {
      const allTrackClips = next.items.flatMap(track => p.tracks[track].clips.map((_, clip) => ({ track, clip })));
      const activeTrack = next.items.at(-1)!;
      this.pianoClips = this.normalizePianoClips(p, allTrackClips, activeTrack);
      this.select(activeTrack, 0, true);
    } else if (next.kind === 'clips') {
      const ref = next.items.at(-1)!;
      this.pianoClips = this.normalizePianoClips(p, next.items, ref.track);
      this.select(ref.track, ref.clip, true);
    } else if (next.kind === 'notes') {
      this.pianoClips = this.normalizePianoClips(p, this.pianoClips, next.track);
      this.select(next.track, next.clip, true);
    } else if (next.kind === 'multinotes') {
      const ref = next.items.at(-1)!;
      this.pianoClips = this.normalizePianoClips(p, this.pianoClips, ref.track);
      this.select(ref.track, ref.clip, true);
    } else {
      const keep = this.activePane === 'piano' ? this.pianoClips : this.allClipsForTrack(p, this.index);
      this.pianoClips = this.normalizePianoClips(p, keep, this.index);
      this.refresh();
    }
  }

  dispatch(c: EditCommand) {
    const s = this.focus,
      p = this.read();

    switch (c.name) {
      case 'select_track':
        this.applySelection({ kind: 'tracks', items: pick(s.kind === 'tracks' ? s.items : [], c.track, c.mode, i => indices(i, c.track)) });

        return;
      case 'select_clip': {
        const ref = { track: c.track, clip: c.clip };
        const items = pick(
          s.kind === 'clips' ? s.items : [],
          ref,
          c.mode,
          anchor => {
            const { start, end } = bounds(p, { kind: 'clips', items: [anchor, ref] });

            return clipsIn(p, slice(start, end, indices(anchor.track, c.track)));
          },
          same,
        );
        this.applySelection({ kind: 'clips', items });

        return;
      }
      case 'select_note': {
        const notes = getClip(p, c).notes;

        if (!notes[c.index]) {
          throw Error('Unknown note');
        }

        const items = pick(s.kind === 'notes' && same(s, c) ? s.items : [], c.index, c.mode, anchor => {
          const a = notes[anchor].beat,
            b = notes[c.index].beat;

          return notes.flatMap((n, i) => (n.beat >= Math.min(a, b) && n.beat <= Math.max(a, b) ? [i] : []));
        });
        this.applySelection({ kind: 'notes', track: c.track, clip: c.clip, items });

        return;
      }
      case 'select_time':
        if (!p.tracks[c.first] || !p.tracks[c.last]) {
          throw Error('Unknown tracks');
        }

        this.applySelection(slice(c.start, c.end, indices(c.first, c.last)));

        return;
      case 'seek':
        if (!Number.isFinite(c.beat) || c.beat < 0 || c.beat > 4096) {
          throw Error('Invalid beat');
        }

        this.seek(c.beat);

        return;
      case 'repeat_selection':
        if (!this.range) {
          throw Error('Select time first');
        }

        this.repeat = c.enabled;
        this.refresh();

        return;
      case 'move_selection':
        this.transaction(d => shift(d, s, c.beats, c.steps, c.resize));

        return;
      case 'edit_selection':
        this.action(c.action);
    }
  }

  private transaction(change: (p: Project) => Selection) {
    let result: Selection = clear;
    this.edit(d => {
      result = change(d);
    });
    this.applySelection(result);
    const entry = this.focusPast.at(-1);

    if (entry) {
      entry.after = this.captureViewContext();
    }
  }

  action(action: string) {
    const s = this.focus,
      p = this.read(),
      beat = this.engine.beat;

    switch (action) {
      case 'clear':
        this.applySelection(clear);

        return;
      case 'all':
        if (this.activePane === 'piano') {
          const allNotes: NoteRef[] = [];

          for (const ref of this.pianoClips) {
            const clip = p.tracks[ref.track]?.clips[ref.clip];

            if (!clip) {
              continue;
            }

            clip.notes.forEach((n, index) => {
              if (n.beat < clip.length) {
                allNotes.push({ track: ref.track, clip: ref.clip, index });
              }
            });
          }

          this.applySelection(normalizeNotes(allNotes));
        } else if (s.kind === 'tracks') {
          this.applySelection({ kind: 'tracks', items: p.tracks.map((_, i) => i) });
        } else {
          this.applySelection({ kind: 'clips', items: p.tracks.flatMap((t, track) => t.clips.map((_, clip) => ({ track, clip }))) });
        }

        return;
      case 'cut':
      case 'delete':
      case 'copy': {
        const data = action !== 'delete' ? copy(p, s) : undefined;

        if (action !== 'copy') {
          this.transaction(d => {
            remove(d, s);

            return clear;
          });
        }

        if (data) {
          this.clipboard = data;
        }

        this.refresh();

        return;
      }
      case 'duplicate':
      case 'paste': {
        const duplicate = action === 'duplicate';
        const buffer = duplicate ? copy(p, s) : this.clipboard;

        if (!buffer) {
          throw Error('Clipboard is empty');
        }

        const ref = this.ref;

        if (buffer.kind === 'clips' || buffer.kind === 'time') {
          ref.track = s.kind === 'none' ? Math.min(...buffer.tracks) : Math.min(...this.selectedTracks);
        }

        let at = this.range?.start ?? beat;

        if (duplicate && buffer.kind !== 'tracks') {
          at = bounds(p, s).end;

          if (buffer.kind === 'clips' || buffer.kind === 'time') {
            ref.track = Math.min(...buffer.tracks);
          }

          if (buffer.kind === 'clips') {
            const occupied = buffer.tracks.flatMap(i => p.tracks[i].clips);

            if (occupied.some(c => c.start < at + buffer.end - buffer.start && c.start + c.length > at)) {
              at = Math.max(...occupied.map(c => c.start + c.length));
            }
          }
        } else if (buffer.kind === 'notes' && (at < this.clip.start || at >= this.clip.start + this.clip.length)) {
          const dest = resolveClipAtBeat(this.track, at, this.ci);

          if (dest.kind === 'gap') {
            throw Error('Place the cursor inside a destination clip');
          }

          ref.clip = dest.clip;
        }

        this.transaction(d => paste(d, buffer, ref, at));

        return;
      }
      case 'split':
        this.transaction(d => split(d, s, beat));

        return;
      case 'reset_loop':
        this.hasAuthoredLoop = false;
        this.edit(d => {
          d.start = 0;
          d.end = Math.max(...d.tracks.flatMap(t => t.clips.map(c => c.start + c.length)));
          d.loop = false;
        });

        return;
      case 'loop': {
        const { start, end } = bounds(p, s);
        this.hasAuthoredLoop = true;
        this.edit(d => Object.assign(d, { loop: true, start, end }));
        this.applySelection(clear);
        this.syncHistoryAfter();

        return;
      }
      case 'shorten':
      case 'legato': {
        const entries = noteEntries(s);

        if (!entries.length) {
          throw Error('Select notes first');
        }

        this.edit(d => {
          const grouped = new Map<string, { ref: Ref; indices: number[] }>();

          for (const entry of entries) {
            const key = `${entry.track}:${entry.clip}`;
            let group = grouped.get(key);

            if (!group) {
              group = { ref: { track: entry.track, clip: entry.clip }, indices: [] };
              grouped.set(key, group);
            }

            group.indices.push(entry.index);
          }

          for (const group of grouped.values()) {
            const c = getClip(d, group.ref);
            const ends = new Map<number, number>();
            let end = c.length;

            for (const start of [...new Set(c.notes.map(n => n.beat))].sort((a, b) => b - a)) {
              if (start < c.length) {
                ends.set(start, end);
                end = start;
              }
            }

            for (const i of group.indices) {
              const n = c.notes[i];
              n.duration = action === 'shorten' ? n.duration / 2 : (ends.get(n.beat) ?? c.length) - n.beat;
            }
          }
        });

        return;
      }
      default:
        throw Error('Unknown edit');
    }
  }

  cloneClips(delta: number, steps: number) {
    const s = this.focus;

    if (s.kind !== 'clips') {
      return;
    }

    const data = copy(this.read(), s);
    const at = bounds(this.read(), s).start + delta;

    try {
      this.transaction(d => paste(d, data, { track: Math.min(...this.selectedTracks) + steps, clip: 0 }, at));
    } catch (e) {
      this.report(e);
    }
  }

  editSelection(action: string) {
    this.run({ name: 'edit_selection', action });
  }

  createClipAndAddNote(
    trackIndex: number,
    start: number,
    length: number,
    localBeat: number,
    note: number,
    duration: number,
    velocity: number,
  ): NoteRef | undefined {
    let created: NoteRef | undefined;

    try {
      this.edit(d => {
        const trackObj = d.tracks[trackIndex];

        if (!trackObj) {
          return;
        }

        const clipIdx =
          trackObj.clips.push({
            start,
            length,
            notes: [{ beat: localBeat, note, duration, velocity }],
          }) - 1;
        created = { track: trackIndex, clip: clipIdx, index: 0 };
      });
    } catch (e) {
      this.report(e);

      return undefined;
    }

    if (created) {
      this.index = created.track;
      this.ci = created.clip;
      this.pianoClips = this.normalizePianoClips(this.read(), [...this.pianoClips, { track: created.track, clip: created.clip }]);
      this.applySelection({ kind: 'notes', track: created.track, clip: created.clip, items: [created.index] });
      this.syncHistoryAfter();
    }

    return created;
  }

  move(beats: number, steps = 0, resize = false, edge: 'end' | 'start' = 'end') {
    if (this.bridge?.enabled) {
      return;
    }

    if (edge === 'start') {
      try {
        this.transaction(d => shift(d, this.focus, beats, steps, resize, 'start'));
      } catch (e) {
        this.report(e);
      }

      return;
    }

    this.run({ name: 'move_selection', beats, steps, resize });
  }

  commitLoop(start: number, end: number) {
    if (this.bridge?.enabled) {
      return;
    }

    const wasPlaying = this.engine.playback?.state === 'playing';
    this.auditionScope = undefined;
    this.hasAuthoredLoop = true;
    this.change(
      d => {
        d.loop = true;
        d.start = start;
        d.end = end;
      },
      'edit',
      wasPlaying ? start : undefined,
    );
  }

  toggleLoop() {
    const p = this.read();

    if (!p.loop) {
      this.hasAuthoredLoop = true;
    }

    this.run({ name: 'set_loop', enabled: !p.loop, start: p.start, end: p.end });
  }

  grid = 0.25;
  fitZoom = 12;
  minZoom = 0.2;
  manualZoom?: number;
  onZoom?: (action: number | 'fit') => void;

  get extent() {
    const p = this.read();

    return Math.max(p.end, ...p.tracks.map(t => Math.max(...t.clips.map(c => c.start + c.length))));
  }

  get navExtent() {
    return navigationExtent(this.extent);
  }

  get zoom() {
    const target = this.manualZoom ?? this.fitZoom;

    return Math.max(this.minZoom, target);
  }

  saved?: Project;
  follow = true;
  recording = false;
  held = new Map<number, { beat: number; offset: number; clip: number; velocity: number; released: boolean }>();
  pedal = false;

  clearKeys() {
    this.held.clear();
    this.pedal = false;
  }

  message = 'Ready';
  lastError = '';
  panel = 'Instrument';
  version = 0;
  notify?: () => void;
  refresh = () => {
    this.version++;
    this.notify?.();
  };
  snapshot = () => this.version;
  subscribe = (notify: () => void) => {
    this.notify = notify;

    return () => {
      this.notify = undefined;
    };
  };
  read = () => this.history.current;
  status = () => ({
    revision: this.revision,
    comparison: this.bridge?.comparison,
    playing: this.engine.playback?.state ?? 'stopped',
    beat: this.engine.beat,
    selection:
      this.focus.kind === 'notes' || this.focus.kind === 'clips' || this.focus.kind === 'multinotes'
        ? { ...this.focus, count: this.focus.items.length, items: this.focus.items.slice(0, 64) }
        : this.focus,
    repeatSelection: this.repeat,
    cursor: this.ref,
    canUndo: !!this.history.past.length,
    canRedo: !!this.history.future.length,
    saved: this.saved === this.read(),
  });

  get track() {
    return this.read().tracks[this.index];
  }

  get clip() {
    return this.track.clips[this.ci];
  }

  get region() {
    return this.track.regions[this.ri];
  }

  get color() {
    return colors[this.track.color];
  }

  report = (e: unknown) => {
    if (e instanceof DOMException && e.name === 'AbortError') {
      return;
    }

    this.message = e instanceof Error ? e.message : String(e);
    this.lastError = this.message;
    this.errorBanner = this.message;
    this.refresh();
  };

  dismissError() {
    this.errorBanner = '';
    this.instrumentError = '';
    this.refresh();
  }

  switchPreset(trackIndex: number, instrument: string, lite = false) {
    if (this.bridge?.enabled) {
      return;
    }

    const prevProject = this.read();
    const prevTrack = prevProject.tracks[trackIndex];

    if (!prevTrack) {
      return;
    }

    const prevRi = this.ri;
    const wasPlaying = this.engine.playback?.state === 'playing';
    const regions = preset(instrument, lite);
    this.switchAbort?.abort();
    const abort = new AbortController();
    this.pendingPreset = false;
    this.switchAbort = abort;
    const token = ++this.switchToken;
    this.instrumentError = '';
    this.errorBanner = '';
    this.engine.cancelPreview();
    this.ri = 0;

    if (trackIndex === this.index) {
      this.engine.detach();
    }

    try {
      this.edit(d => {
        Object.assign(d.tracks[trackIndex], { instrument, regions });
      });
    } catch (e) {
      this.instrumentError = e instanceof Error ? e.message : String(e);
      this.report(e);

      return;
    }

    this.pendingPreset = true;
    this.refresh();
    const nextProject = this.read();
    const nextTrack = nextProject.tracks[trackIndex];
    const probe = nextTrack.regions[0];
    const pendingResync = this.activeResync;
    const pendingListen = this.activeListen;

    // Verify sample residency asynchronously (including active playback resync or MIDI full-bank load)
    // so genuinely over-budget or missing assets roll back cleanly instead of leaving the UI claiming
    // a playable instrument.
    void (async () => {
      try {
        await Promise.all([this.engine.sound(nextProject, probe.sample, abort.signal), pendingResync, pendingListen]);

        if (this.switchToken !== token || abort.signal.aborted) {
          return;
        }

        this.instrumentError = '';
        this.refresh();
      } catch (e) {
        if (this.switchToken !== token || abort.signal.aborted || (e instanceof DOMException && e.name === 'AbortError')) {
          return;
        }

        // Transactional rollback if the project has not been further edited since this switch.
        if (this.read() === nextProject && this.history.past.at(-1) === prevProject) {
          this.history.undo(false);
          this.revision++;
          this.bridge?.invalidate();
          this.history.future = [];
          this.focusPast.pop();
          this.focusFuture = [];
          this.ri = Math.min(prevRi, prevTrack.regions.length - 1);
          const restored = this.read();

          if (wasPlaying || this.engine.playback?.state === 'playing') {
            const scope = this.auditionScope;
            const target = scope ? audition(restored, scope, this.repeat) : restored;
            void this.engine.resync(target, this.report).catch(this.report);
          } else {
            this.engine.releaseUnused(restored);
          }

          if (this.engine.input && trackIndex === this.index) {
            this.engine.detach();
            void this.engine.listen(restored, this.track).catch(this.report);
          }

          void storage(this.recoveryKey, restored).catch(this.report);
        }

        const msg = e instanceof Error ? e.message : String(e);
        this.instrumentError = msg;
        this.report(e);
      } finally {
        if (this.switchToken === token) {
          this.pendingPreset = false;
          this.refresh();
        }
      }
    })();
  }

  run = (c: Command) => {
    void execute(this, c).catch(this.report);
  };
  save = () => download('studio.json', JSON.stringify(this.read()));

  async export(kind: string) {
    if (kind === 'MIDI') {
      if (
        window.confirm(
          'Export at 480 PPQ? Pedal gates are baked in. Shared channels, simultaneous programs and unsupported metadata may change. The project keeps the original file.',
        )
      ) {
        download('studio.mid', writeMidi(this.read()));
      }
    } else if (kind === 'Native') {
      download('exo-music.zip', await bundle(this.read()));
    } else if (kind === 'Original MIDI') {
      download(
        'original.mid',
        Uint8Array.from(atob(this.read().sourceMidi), c => c.charCodeAt(0)),
      );
    } else {
      this.save();
    }
  }

  select(i: number, clip?: number, keep = false) {
    const c = clip ?? 0;

    if (!keep) {
      const p = this.read();
      this.setFocus(clip !== undefined ? { kind: 'clips', items: [{ track: i, clip: c }] } : { kind: 'tracks', items: [i] });
      this.pianoClips = this.normalizePianoClips(p, this.allClipsForTrack(p, i), i);
    }

    if (keep && this.index === i && this.ci === c) {
      this.refresh();

      return;
    }

    if (i !== this.index) {
      this.engine.detach();
      this.ri = 0;
    }

    this.index = i;
    this.ci = c;
    this.clearKeys();
    this.refresh();

    if (this.engine.input) {
      void this.engine.listen(this.read(), this.track).catch(this.report);
    }
  }

  changed(mode = 'edit', beatOverride?: number) {
    this.revision++;
    this.bridge?.invalidate();
    const p = this.read();
    this.index = Math.min(this.index, p.tracks.length - 1);
    this.ci = Math.min(this.ci, this.track.clips.length - 1);
    this.ri = Math.min(this.ri, this.track.regions.length - 1);

    if (this.focus.kind === 'notes') {
      const clipObj = p.tracks[this.focus.track]?.clips[this.focus.clip];
      const valid = clipObj ? this.focus.items.filter(i => i < clipObj.notes.length) : [];
      this.focus = valid.length ? { ...this.focus, items: valid } : clear;
    } else if (this.focus.kind === 'multinotes') {
      const valid = this.focus.items.filter(ref => {
        const clipObj = p.tracks[ref.track]?.clips[ref.clip];

        return !!clipObj && ref.index < clipObj.notes.length;
      });
      this.focus = normalizeNotes(valid);
    } else if (this.focus.kind === 'clips') {
      const valid = this.focus.items.filter(ref => !!p.tracks[ref.track]?.clips[ref.clip]);
      this.focus = valid.length ? { kind: 'clips', items: valid } : clear;
    }

    this.pianoClips = this.normalizePianoClips(p, this.pianoClips);

    const engine = this.engine;
    const prevLoop = this.prevLoop;

    if (prevLoop && (prevLoop.loop !== p.loop || prevLoop.start !== p.start || prevLoop.end !== p.end)) {
      this.auditionScope = undefined;
      engine.loopSuspended = false;

      if (p.loop || p.start > 0 || p.end < this.extent) {
        this.hasAuthoredLoop = true;
      }

      if (!p.loop) {
        engine.explicitSeek = false;
      }
    }

    this.prevLoop = { loop: p.loop, start: p.start, end: p.end };
    const wasPlaying = engine.playback?.state === 'playing';
    const wasPaused = !!engine.playback?.paused;
    const wasPreparing = !!this.preparing;
    engine.mix(p);

    if (mode === 'mix') {
      p.tracks.forEach((t, i) => {
        engine.playback?.setTrackVolume(i, t.volume);
        engine.playback?.setTrackMute(i, t.muted);
        engine.playback?.setTrackSolo(i, t.solo);
      });
    } else if (mode === 'tempo' && engine.playback) {
      engine.playback.bpm = p.tempo[0].bpm;
    } else if (mode !== 'record') {
      this.clearKeys();
      this.preparing = undefined;

      if (engine.live && engine.liveKey !== trackLiveKey(this.track)) {
        engine.detach();
      }

      this.activeResync = undefined;
      this.activeListen = undefined;

      if (wasPlaying) {
        const scope = this.auditionScope;
        const target = scope ? audition(p, scope, this.repeat) : p;
        // Release obsolete unpinned buffers AFTER resync finishes swapping out old playback.
        const resyncPromise = engine.resync(target, this.report, beatOverride);
        this.activeResync = resyncPromise;
        void resyncPromise.catch(this.report);
      } else {
        if (wasPaused || wasPreparing) {
          engine.stopPlayback(false);
        }

        engine.releaseUnused(p);
      }

      if (engine.input && !engine.live) {
        const listenPromise = engine.listen(p, this.track);
        this.activeListen = listenPromise;
        void listenPromise.catch(this.report);
      }
    }

    this.message = wasPlaying && mode !== 'mix' && mode !== 'tempo' && mode !== 'record' ? 'playing' : 'Edited';
    this.refresh();
    void storage(this.recoveryKey, p).catch(this.report);
  }

  edit = (change: (p: Project) => void, mode = 'edit', beatOverride?: number) => {
    if (this.bridge?.enabled) {
      throw Error('Take over to edit the score');
    }

    this.commit(change, mode, beatOverride);
  };

  commitAgent(change: (p: Project) => void, guard: () => void) {
    this.commit(change, 'edit', undefined, guard);
  }

  private commit(change: (p: Project) => void, mode: string, beatOverride?: number, guard?: () => void) {
    const before = this.captureViewContext();
    this.history.edit(change, guard);
    const entry = { before, after: before };
    this.focusPast.push(entry);

    if (this.focusPast.length > 40) {
      this.focusPast.shift();
    }

    this.focusFuture = [];
    this.changed(mode, beatOverride);
    entry.after = this.captureViewContext();
  }

  change = (change: (p: Project) => void, mode = 'edit', beatOverride?: number) => {
    try {
      this.edit(change, mode, beatOverride);
    } catch (e) {
      this.report(e);
    }
  };

  keepAgentPreview() {
    // Committing A as the new baseline must leave B undoable after the next edit clears redo.
    if (!this.history.future.length || !this.focusFuture.length) {
      throw Error('Missing comparison revision');
    }

    const previous = this.history.future.pop()!;
    const view = this.focusFuture.pop()!;
    this.history.past.push(previous);
    this.focusPast.push({ before: view.after, after: view.before });
    this.changed();
  }

  undo(redo = false, review = false) {
    if (this.bridge?.enabled && !review) {
      return;
    }

    if (!(redo ? this.history.future : this.history.past).length) {
      return;
    }

    const entry = (redo ? this.focusFuture : this.focusPast).pop();

    if (entry) {
      (redo ? this.focusPast : this.focusFuture).push(entry);
    }

    const savedCtx = redo ? entry?.after : entry?.before;

    this.switchAbort?.abort();
    this.auditionScope = undefined;
    this.instrumentError = '';
    this.errorBanner = '';
    this.engine.reset(true);
    this.history.undo(redo);
    const restored = this.read();

    if (savedCtx) {
      this.index = Math.max(0, Math.min(savedCtx.index, restored.tracks.length - 1));
      this.ci = Math.max(0, Math.min(savedCtx.ci, restored.tracks[this.index].clips.length - 1));
      this.ri = Math.max(0, Math.min(savedCtx.ri, restored.tracks[this.index].regions.length - 1));
      const restoredFocus = this.validateSelection(restored, savedCtx.focus);
      this.setFocus(restoredFocus);

      if (restoredFocus.kind === 'notes' || restoredFocus.kind === 'multinotes') {
        this.activePane = 'piano';
      } else if (restoredFocus.kind !== 'none') {
        this.activePane = 'arrange';
      } else {
        this.activePane = savedCtx.activePane;
      }

      this.pianoClips = this.normalizePianoClips(restored, savedCtx.pianoClips, this.index);
    } else {
      this.index = Math.min(this.index, restored.tracks.length - 1);
      this.ci = Math.min(this.ci, restored.tracks[this.index].clips.length - 1);
      this.ri = Math.min(this.ri, restored.tracks[this.index].regions.length - 1);
      this.setFocus(clear);
      this.pianoClips = this.normalizePianoClips(restored, this.pianoClips, this.index);
    }

    this.changed();
    const current = this.read();

    if (!current.loop && current.start === 0 && current.end >= this.extent) {
      this.hasAuthoredLoop = false;
      this.refresh();
    }
  }

  replace(p: Project) {
    validate(p);

    if (this.bridge?.enabled) {
      this.bridge.end(true);

      return;
    }

    if (!window.confirm('Replace this session? Save a copy first to keep your current edits.')) {
      return;
    }

    this.switchAbort?.abort();
    this.auditionScope = undefined;
    this.instrumentError = '';
    this.errorBanner = '';
    this.engine.reset();
    this.history = new History(p);
    this.focusPast = [];
    this.focusFuture = [];
    this.prevLoop = { loop: p.loop, start: p.start, end: p.end };
    this.hasAuthoredLoop = p.loop;
    this.index = this.ci = this.ri = 0;
    this.pianoClips = this.normalizePianoClips(p, this.allClipsForTrack(p, 0), 0);
    this.selection = [];
    this.clearKeys();
    this.clipboard = undefined;
    this.changed();
  }

  async local(save: boolean, recovery = false) {
    if (!save && this.bridge?.enabled) {
      return;
    }

    const snapshot = this.read();
    const result = await storage(recovery ? this.recoveryKey : 'saved', save ? snapshot : undefined);

    if (save) {
      this.saved = snapshot;
      this.message = 'Saved locally';
      this.refresh();
    } else if (result) {
      if (this.read() !== snapshot) {
        throw Error('Project changed while reopening');
      }

      this.replace(result);

      if (this.read() !== result) {
        throw new DOMException('Reopen cancelled', 'AbortError');
      }

      if (!recovery && this.read() === result) {
        this.saved = result;
        this.refresh();
      }
    } else {
      throw Error('No local save available');
    }
  }

  async open(files: File[], kind: string) {
    if (this.bridge?.enabled) {
      return;
    }

    const f = files[0];

    if (!f) {
      return;
    }

    if (f.size > 64000000) {
      throw Error('Project exceeds 64 MB');
    }

    if (kind !== 'Open') {
      const before = this.read();
      const next = await samples(structuredClone(before), this.index, files, kind === 'Layer');

      if (this.read() !== before) {
        throw Error('Project changed during import');
      }

      this.ri = 0;
      this.edit(d => Object.assign(d, next));
    } else if (/\.midi?$/i.test(f.name)) {
      const bytes = await f.arrayBuffer();

      if (this.bridge?.enabled) {
        return;
      }

      const { p, diagnostics } = readMidi(bytes);
      p.title = f.name.slice(0, 128);

      if (
        window.confirm(
          `Import with approximate presets and baked pedal gates? Keep the original in the project. ${JSON.stringify(diagnostics).slice(0, 600)}`,
        )
      ) {
        this.replace(p);
      }
    } else {
      this.replace(JSON.parse(await f.text()));
    }
  }

  transport = async (action: string) => {
    const e = this.engine;

    if (action === 'stop') {
      this.preparing = undefined;

      for (const key of this.held.keys()) {
        this.finish(key);
      }

      this.auditionScope = undefined;
      const p = this.read();
      const resetBeat = p.loop ? p.start : 0;

      e.stop(true, resetBeat);
      this.clearKeys();
      this.message = 'Stopped';
    } else if (action === 'pause') {
      if (this.preparing) {
        this.interrupt();
      }

      e.playback?.pause();
      this.message = 'Paused';
    } else if (action === 'audition') {
      const r = this.range;

      if (!r) {
        throw Error('Select time first');
      }

      this.interrupt();
      const token = Symbol();
      this.preparing = token;
      this.auditionScope = r;
      this.message = 'Preparing samples';
      this.refresh();

      try {
        await e.play(audition(this.read(), r, this.repeat), this.report, r.start);

        if (this.preparing !== token) {
          return;
        }

        this.message = e.playback?.state ?? 'Stopped';
      } catch (err) {
        if (this.preparing === token) {
          this.auditionScope = undefined;
        }

        throw err;
      } finally {
        if (this.preparing === token) {
          this.preparing = undefined;
        }
      }
    } else if (e.playback?.state !== 'playing') {
      if (this.preparing) {
        return;
      }

      // Ordinary play always uses the authored project and authored loop, never an editing time selection.
      if (this.auditionScope) {
        this.auditionScope = undefined;
        e.stop(false);
      }

      const token = Symbol();
      this.preparing = token;
      this.message = 'Preparing samples';
      this.refresh();

      try {
        await e.play(this.read(), this.report);

        if (this.preparing !== token) {
          return;
        }

        this.message = e.playback?.state ?? 'Stopped';
      } finally {
        if (this.preparing === token) {
          this.preparing = undefined;
        }
      }
    }

    this.refresh();
  };

  seek(beat: number) {
    const wasAudition = !!this.auditionScope;
    this.auditionScope = undefined;
    this.clearKeys();
    const p = this.read();

    if (wasAudition && (this.engine.playback || this.preparing)) {
      if (this.engine.playback?.state === 'playing') {
        this.engine.explicitSeek = true;
        this.engine.loopSuspended = Boolean(p.loop && beat >= p.end);
        this.engine.position = beat;
        const resyncPromise = this.engine.resync(p, this.report, beat);
        this.activeResync = resyncPromise;
        void resyncPromise.catch(this.report);
      } else {
        this.preparing = undefined;
        this.engine.stopPlayback(false);
        this.engine.seek(beat, p, this.report);
      }
    } else {
      this.engine.seek(beat, p, this.report);
    }

    this.refresh();
  }

  seekFromRuler(beat: number) {
    const wasPaused = !!this.engine.playback?.paused;
    this.seek(beat);

    if (wasPaused) {
      void this.transport('play').catch(this.report);
    }
  }

  notes(fn: (n: Note) => void) {
    const entries = this.selectedNotes;

    if (!entries.length) {
      return;
    }

    this.change(p => {
      for (const ref of entries) {
        const n = p.tracks[ref.track]?.clips[ref.clip]?.notes[ref.index];

        if (n) {
          fn(n);
        }
      }
    });
  }

  remove(indices = this.selection) {
    if (!indices.length) {
      return;
    }

    this.removeNotes(indices.map(index => ({ track: this.index, clip: this.ci, index })));
  }

  removeNotes(entries: NoteRef[]) {
    if (!entries.length) {
      return;
    }

    try {
      this.transaction(p => {
        remove(p, normalizeNotes(entries));

        return clear;
      });
    } catch (e) {
      this.report(e);
    }
  }

  quantize() {
    if (!this.selectedNotes.length) {
      return;
    }

    try {
      this.transaction(p => quantizeNotes(p, this.focus, this.grid));
    } catch (e) {
      this.report(e);
    }
  }

  async connect() {
    if (!navigator.requestMIDIAccess) {
      throw Error('Web MIDI unavailable');
    }

    await this.engine.unlock();
    const access = await navigator.requestMIDIAccess({ sysex: false });
    const input = access.inputs.values().next().value;

    if (!input) {
      throw Error('No MIDI input');
    }

    this.disconnect();
    this.engine.input = input;
    await this.engine.listen(this.read(), this.track);
    input.addEventListener('midimessage', this.record);
    input.addEventListener('statechange', this.port);
    this.message = input.name ?? 'Connected';
    this.refresh();
  }

  port = () => {
    if (this.engine.input?.state === 'disconnected') {
      this.disconnect();
      this.message = 'MIDI disconnected';
      this.refresh();
    }
  };

  disconnect() {
    this.recording = false;
    this.engine.input?.removeEventListener('midimessage', this.record);
    this.engine.input?.removeEventListener('statechange', this.port);
    this.engine.input = undefined;
    this.engine.detach();
    this.clearKeys();
  }

  record = (event: MIDIMessageEvent) => {
    if (this.bridge?.enabled || !event.data || !this.recording || this.engine.playback?.state !== 'playing') {
      return;
    }

    const [status, key, velocity] = event.data;
    const command = status & 240;

    if ((status & 15) !== this.track.channel) {
      return;
    }

    if (command === 176 && [64, 120, 121, 123].includes(key)) {
      this.pedal = key === 64 && velocity >= 64;

      if (!this.pedal) {
        for (const [pitch, note] of this.held) {
          if (note.released || key === 120 || key === 123) {
            this.finish(pitch);
          }
        }
      }
    } else if (command === 144 && velocity) {
      this.finish(key);
      const { beat, absoluteBeat } = this.engine.playback.read();
      const resolved = resolveClipAtBeat(this.track, beat, this.ci);

      if (resolved.kind === 'gap') {
        this.report(Error('Recording needs a clip at the playhead'));

        return;
      }

      this.held.set(key, { beat, offset: absoluteBeat - beat, clip: resolved.clip, velocity: velocity / 127, released: false });
    } else if (command === 128 || command === 144) {
      const note = this.held.get(key);

      if (note && this.pedal) {
        note.released = true;
      } else {
        this.finish(key);
      }
    }
  };

  finish(key: number) {
    const held = this.held.get(key);
    this.held.delete(key);

    if (!held || !this.engine.playback) {
      return;
    }

    const { beat, absoluteBeat } = this.engine.playback.read();
    const clip = this.track.clips[held.clip];
    const boundary = this.auditionScope?.end ?? this.read().end;
    const wrapped = absoluteBeat - beat > held.offset + 1e-8;
    const end = wrapped ? boundary : beat;
    const n = {
      note: key,
      beat: held.beat - clip.start,
      velocity: held.velocity,
      duration: Math.max(0.000001, Math.min(end, clip.start + clip.length) - held.beat),
    };
    this.change(p => p.tracks[this.index].clips[held.clip].notes.push(n), 'record');
  }

  setZoomHandler(handler?: (action: number | 'fit') => void) {
    this.onZoom = handler;
  }

  options(
    data: Partial<
      Pick<
        Session,
        | 'panel'
        | 'timeTool'
        | 'additive'
        | 'snap'
        | 'auditionNotes'
        | 'ri'
        | 'grid'
        | 'minZoom'
        | 'fitZoom'
        | 'manualZoom'
        | 'follow'
        | 'recording'
        | 'selection'
        | 'message'
      >
    >,
  ) {
    Object.assign(this, data);
    this.refresh();
  }

  metronome() {
    this.interrupt();
    this.engine.click = !this.engine.click;
    this.refresh();
  }

  mount() {
    const manager = (window as Window & { toolManager?: Manager }).toolManager;
    const chrome = (document as Document & { modelContext?: Manager }).modelContext;
    const api = manager ?? chrome;

    if (api?.registerTool && localAudition()) {
      this.bridge = new AuditionBridge(this);
    }

    const off = api?.registerTool ? register(this, api, !!manager, this.report) : undefined;
    const keyboard = 'awsedftgyhujkolp';

    const key = (e: KeyboardEvent) => {
      const k = e.key.toLowerCase();
      const n = keyboard.indexOf(k);

      if (e.type === 'keyup') {
        if (n >= 0) {
          this.engine.up(60 + n);
        }

        return;
      }

      const target = e.target;

      if (target instanceof HTMLElement && target.closest('.agent-audition')) {
        return;
      }

      if (
        this.bridge?.enabled &&
        (k === 'delete' ||
          k === 'backspace' ||
          k === 'q' ||
          (k === 'l' && e.shiftKey) ||
          ((e.ctrlKey || e.metaKey) && ['o', 'z', 'y', 'x', 'v', 'd', 'e', 'l'].includes(k)))
      ) {
        e.preventDefault();

        return;
      }

      const isRange = target instanceof HTMLInputElement && target.type === 'range';
      const textField =
        (target instanceof HTMLElement && target.isContentEditable) ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement ||
        (target instanceof HTMLInputElement && !isRange);

      if (e.defaultPrevented || e.isComposing || e.repeat || e.altKey || document.querySelector('.studio .pop') || textField) {
        return;
      }

      if (isRange) {
        if (!e.ctrlKey && !e.metaKey && k === ' ') {
          e.preventDefault();
          this.toggle();
        }

        return;
      }

      const inFocusedPane = () =>
        (this.activePane === 'piano' && (this.focus.kind === 'notes' || this.focus.kind === 'multinotes')) ||
        (this.activePane === 'arrange' && (this.focus.kind === 'tracks' || this.focus.kind === 'clips' || this.focus.kind === 'time'));

      if (e.ctrlKey || e.metaKey) {
        if (k === '=' || k === '+') {
          this.onZoom?.(1.25);
        } else if (k === '-') {
          this.onZoom?.(0.8);
        } else if (k === 's') {
          void this.local(true).catch(this.report);
        } else if (k === 'o') {
          document.querySelector<HTMLInputElement>('.studio [data-file="Open"]')?.click();
        } else if (k === 'l' && e.shiftKey) {
          this.editSelection('reset_loop');
        } else if (k === 'y' || k === 'z') {
          this.undo(k === 'y' || e.shiftKey);
        } else {
          const commands: Record<string, string> = { a: 'all', c: 'copy', x: 'cut', v: 'paste', d: 'duplicate', e: 'split', l: 'loop' };

          if (e.shiftKey || !Object.hasOwn(commands, k)) {
            return;
          }

          const cmd = commands[k];

          if (cmd === 'split') {
            if (!inFocusedPane() || !canSplit(this.read(), this.focus, this.engine.beat)) {
              e.preventDefault();

              return;
            }
          } else if (cmd !== 'all' && cmd !== 'paste' && !inFocusedPane()) {
            e.preventDefault();

            return;
          }

          this.editSelection(cmd);
        }

        e.preventDefault();
      } else if (k === ' ') {
        e.preventDefault();
        this.toggle();
      } else if (k === '=' || k === '+') {
        e.preventDefault();
        this.onZoom?.(1.25);
      } else if (k === '-') {
        e.preventDefault();
        this.onZoom?.(0.8);
      } else if (k === 'q' && this.activePane === 'piano') {
        this.quantize();
      } else if (k === 'l' && e.shiftKey) {
        this.toggleLoop();
      } else if (k === 'escape' && this.focus.kind !== 'none') {
        e.preventDefault();
        this.editSelection('clear');
      } else if ((k === 'delete' || k === 'backspace') && inFocusedPane()) {
        e.preventDefault();
        this.editSelection('delete');
      } else if (k.startsWith('arrow') && this.activePane === 'arrange' && this.focus.kind === 'time') {
        e.preventDefault();
        const r = this.focus;
        const delta = (Number(k === 'arrowright') - Number(k === 'arrowleft')) * this.grid;

        if (e.shiftKey && delta) {
          if (r.end + delta > r.start && r.end + delta <= 4096) {
            this.applySelection(slice(r.start, r.end + delta, r.tracks));
          }
        } else {
          this.move(delta, Number(k === 'arrowdown') - Number(k === 'arrowup'));
        }
      } else if (n >= 0 && !e.shiftKey) {
        void this.engine.down(this.read(), this.track, 60 + n).catch(this.report);
      }
    };

    const release = () => {
      this.engine.allNotesOff();
      this.clearKeys();
    };

    window.addEventListener('keydown', key);
    window.addEventListener('keyup', key);
    window.addEventListener('blur', release);

    return () => {
      this.switchAbort?.abort();
      off?.();
      this.bridge?.destroy();
      this.disconnect();
      this.engine.destroy();
      window.removeEventListener('keydown', key);
      window.removeEventListener('keyup', key);
      window.removeEventListener('blur', release);
    };
  }

  toggle() {
    void this.transport(this.engine.playback?.state === 'playing' ? 'pause' : 'play').catch(this.report);
  }
}
export const colors = ['var(--sky)', 'var(--iris)', 'var(--amber)', 'var(--mint)', 'var(--rose)', 'var(--lime)'];
