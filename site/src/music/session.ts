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
  normalizeNotes,
  noteEntries,
  type NoteRef,
  paste,
  pick,
  type Ref,
  remove,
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

export class Session {
  history = new History(project(0));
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
  pianoClips: Ref[] = [{ track: 0, clip: 0 }];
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
  private activeResync?: Promise<void>;
  private activeListen?: Promise<unknown>;
  private auditionScope?: Extract<Selection, { kind: 'time' }>;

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

    if (!this.pianoClips.some(item => same(item, ref))) {
      this.pianoClips = [ref];
    }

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

  private normalizePianoClips(p: Project, candidate: Ref[]): Ref[] {
    const out: Ref[] = [];

    for (const ref of candidate) {
      if (p.tracks[ref.track]?.clips[ref.clip] && !out.some(other => same(other, ref))) {
        out.push({ track: ref.track, clip: ref.clip });
      }
    }

    out.sort((a, b) => a.track - b.track || a.clip - b.clip);

    if (!out.length) {
      const t = Math.min(this.index, p.tracks.length - 1);
      const c = Math.min(this.ci, p.tracks[t].clips.length - 1);

      return [{ track: t, clip: c }];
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
      this.pianoClips = this.normalizePianoClips(p, clipsIn(p, next));
      this.select(track, Math.max(0, intersecting), true);
    } else if (next.kind === 'tracks') {
      const allTrackClips = next.items.flatMap(track => p.tracks[track].clips.map((_, clip) => ({ track, clip })));
      this.pianoClips = this.normalizePianoClips(p, allTrackClips);
      this.select(next.items.at(-1)!, 0, true);
    } else if (next.kind === 'clips') {
      this.pianoClips = this.normalizePianoClips(p, next.items);
      const ref = next.items.at(-1)!;
      this.select(ref.track, ref.clip, true);
    } else if (next.kind === 'notes') {
      this.select(next.track, next.clip, true);
    } else if (next.kind === 'multinotes') {
      const ref = next.items.at(-1)!;
      this.select(ref.track, ref.clip, true);
    } else {
      this.pianoClips = this.normalizePianoClips(p, this.pianoClips);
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
          const index = this.track.clips.findIndex(c => c.start <= at && at < c.start + c.length);

          if (index < 0) {
            throw Error('Place the cursor inside a destination clip');
          }

          ref.clip = index;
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
    }

    return created;
  }

  move(beats: number, steps = 0, resize = false, edge: 'end' | 'start' = 'end') {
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
  fitZoom = 48;
  manualZoom?: number;
  onZoom?: (action: number | 'fit') => void;

  get extent() {
    const p = this.read();

    return Math.max(p.end, ...p.tracks.map(t => Math.max(...t.clips.map(c => c.start + c.length))));
  }

  get zoom() {
    return this.manualZoom ?? this.fitZoom;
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
          this.history.future = [];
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

          void storage('autosave', restored).catch(this.report);
        }

        const msg = e instanceof Error ? e.message : String(e);
        this.instrumentError = msg;
        this.report(e);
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
      this.pianoClips =
        clip !== undefined
          ? [{ track: i, clip: c }]
          : this.normalizePianoClips(
              p,
              p.tracks[i].clips.map((_, ci) => ({ track: i, clip: ci })),
            );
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
    void storage('autosave', p).catch(this.report);
  }

  edit = (change: (p: Project) => void, mode = 'edit', beatOverride?: number) => {
    this.history.edit(change);
    this.changed(mode, beatOverride);
  };
  change = (change: (p: Project) => void, mode = 'edit', beatOverride?: number) => {
    try {
      this.edit(change, mode, beatOverride);
    } catch (e) {
      this.report(e);
    }
  };

  undo(redo = false) {
    if (!(redo ? this.history.future : this.history.past).length) {
      return;
    }

    this.switchAbort?.abort();
    this.auditionScope = undefined;
    this.instrumentError = '';
    this.errorBanner = '';
    this.engine.reset(true);
    this.history.undo(redo);
    this.selection = [];
    this.changed();
    const current = this.read();

    if (!current.loop && current.start === 0 && current.end >= this.extent) {
      this.hasAuthoredLoop = false;
      this.refresh();
    }
  }

  replace(p: Project) {
    validate(p);

    if (!window.confirm('Replace this session? Save a copy first to keep your current edits.')) {
      return;
    }

    this.switchAbort?.abort();
    this.auditionScope = undefined;
    this.instrumentError = '';
    this.errorBanner = '';
    this.engine.reset();
    this.history = new History(p);
    this.prevLoop = { loop: p.loop, start: p.start, end: p.end };
    this.hasAuthoredLoop = p.loop;
    this.index = this.ci = this.ri = 0;
    this.pianoClips = [{ track: 0, clip: 0 }];
    this.selection = [];
    this.clearKeys();
    this.clipboard = undefined;
    this.changed();
  }

  async local(save: boolean, recovery = false) {
    const snapshot = this.read();
    const result = await storage(recovery ? 'autosave' : 'saved', save ? snapshot : undefined);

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
      const { p, diagnostics } = readMidi(await f.arrayBuffer());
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

    this.change(p => {
      remove(p, normalizeNotes(entries));
    });
    this.applySelection(clear);
  }

  quantize() {
    const entries = this.selectedNotes;

    if (!entries.length) {
      return;
    }

    this.change(p => {
      for (const ref of entries) {
        const clip = p.tracks[ref.track]?.clips[ref.clip];
        const n = clip?.notes[ref.index];

        if (clip && n) {
          n.beat = Math.min(Math.max(0, clip.length - this.grid), Math.round(n.beat / this.grid) * this.grid);
        }
      }
    });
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
    if (!event.data || !this.recording || this.engine.playback?.state !== 'playing') {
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
      let clip = this.ci;

      if (beat < this.clip.start || beat >= this.clip.start + this.clip.length) {
        clip = this.auditionScope ? this.track.clips.findIndex(c => beat >= c.start && beat < c.start + c.length) : -1;

        if (clip < 0) {
          this.report(Error('Recording needs a clip at the playhead'));

          return;
        }
      }

      this.held.set(key, { beat, offset: absoluteBeat - beat, clip, velocity: velocity / 127, released: false });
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
