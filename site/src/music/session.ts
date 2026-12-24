import { type Command, execute, type Manager, register } from './commands';
import { Engine } from './engine';
import { bundle, download, readMidi, samples, writeMidi } from './files';
import { History, type Note, type Project, project, validate } from './project';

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
  selection: number[] = [];
  clipboard: Note[] = [];
  grid = 0.25;
  fitZoom = 60;
  fitRoll = 120;
  manualZoom?: number;
  manualRoll?: number;

  get zoom() {
    return this.manualZoom ?? this.fitZoom;
  }

  get rollZoom() {
    return this.manualRoll ?? this.fitRoll;
  }

  saved?: Project;
  follow = true;
  recording = false;
  held = new Map<number, { beat: number; velocity: number; released: boolean }>();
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
    this.refresh();
  };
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

  select(i: number, c = 0) {
    if (i !== this.index) {
      this.engine.detach();
      this.ri = 0;
    }

    this.index = i;
    this.ci = c;
    this.selection = [];
    this.clearKeys();
    this.refresh();

    if (this.engine.input) {
      void this.engine.listen(this.read(), this.track).catch(this.report);
    }
  }

  changed(mode = 'edit') {
    const p = this.read();
    this.index = Math.min(this.index, p.tracks.length - 1);
    this.ci = Math.min(this.ci, this.track.clips.length - 1);
    this.ri = Math.min(this.ri, this.track.regions.length - 1);
    this.selection = this.selection.filter(i => i < this.clip.notes.length);
    const engine = this.engine;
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
      engine.stop(false);
      engine.detach();
      engine.releaseUnused(p);

      if (engine.input) {
        void engine.listen(p, this.track).catch(this.report);
      }
    }

    this.message = 'Edited';
    this.refresh();
    void storage('autosave', p).catch(this.report);
  }

  edit = (change: (p: Project) => void, mode = 'edit') => {
    this.history.edit(change);
    this.changed(mode);
  };
  change = (change: (p: Project) => void, mode = 'edit') => {
    try {
      this.edit(change, mode);
    } catch (e) {
      this.report(e);
    }
  };

  undo(redo = false) {
    if (!(redo ? this.history.future : this.history.past).length) {
      return;
    }

    this.engine.reset(true);
    this.history.undo(redo);
    this.selection = [];
    this.changed();
  }

  replace(p: Project) {
    validate(p);

    if (!window.confirm('Replace this session? Save a copy first to keep your current edits.')) {
      return;
    }

    this.engine.reset();
    this.history = new History(p);
    this.index = this.ci = this.ri = 0;
    this.selection = [];
    this.clearKeys();
    this.clipboard = [];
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
      for (const key of this.held.keys()) {
        this.finish(key);
      }

      e.stop();
      this.clearKeys();
      this.message = 'Stopped';
    } else if (action === 'pause') {
      e.playback?.pause();
      this.message = 'Paused';
    } else if (e.playback?.state !== 'playing') {
      this.message = 'Preparing samples';
      this.refresh();
      await e.play(this.read(), this.report);
      this.message = e.playback?.state ?? 'Stopped';
    }

    this.refresh();
  };

  seek(beat: number) {
    this.clearKeys();
    this.engine.seek(beat);
    this.refresh();
  }

  notes(fn: (n: Note) => void) {
    this.change(p => {
      const notes = p.tracks[this.index].clips[this.ci].notes;

      for (const i of this.selection) {
        fn(notes[i]);
      }
    });
  }

  remove(indices = this.selection) {
    if (!indices.length) {
      return;
    }

    this.change(p => {
      const clip = p.tracks[this.index].clips[this.ci];
      clip.notes = clip.notes.filter((_, i) => !indices.includes(i));
    });
    this.selection = [];
  }

  copy() {
    this.clipboard = this.selection.map(i => ({ ...this.clip.notes[i] }));
  }

  paste() {
    const start = Math.min(...this.clipboard.map(n => n.beat));
    const end = Math.max(...this.clipboard.map(n => n.beat + n.duration));

    if (!this.clipboard.length) {
      return;
    }

    const offset = end + end - start <= this.clip.length ? end - start : -start;
    this.change(p => {
      p.tracks[this.index].clips[this.ci].notes.push(...this.clipboard.map(n => ({ ...n, beat: n.beat + offset })));
    });
  }

  quantize() {
    if (this.selection.length) {
      this.notes(n => {
        n.beat = Math.min(Math.max(0, this.clip.length - this.grid), Math.round(n.beat / this.grid) * this.grid);
      });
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
      this.held.set(key, { beat: this.engine.beat, velocity: velocity / 127, released: false });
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

    if (!held || held.beat < this.clip.start || held.beat >= this.clip.start + this.clip.length) {
      return;
    }

    const end = this.engine.beat < held.beat ? this.read().end : this.engine.beat;
    const n = { note: key, beat: held.beat - this.clip.start, velocity: held.velocity, duration: Math.max(0.02, end - held.beat) };
    this.change(p => p.tracks[this.index].clips[this.ci].notes.push(n), 'record');
  }

  options(
    data: Partial<
      Pick<
        Session,
        'panel' | 'ri' | 'grid' | 'fitZoom' | 'fitRoll' | 'manualZoom' | 'manualRoll' | 'follow' | 'recording' | 'selection' | 'message'
      >
    >,
  ) {
    Object.assign(this, data);
    this.refresh();
  }

  metronome() {
    this.engine.stop(false);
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

      if (
        e.defaultPrevented ||
        e.repeat ||
        e.altKey ||
        document.querySelector('.studio .pop') ||
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLSelectElement ||
        e.target instanceof HTMLTextAreaElement
      ) {
        return;
      }

      if (e.ctrlKey || e.metaKey) {
        if (k === 's') {
          void this.local(true).catch(this.report);
        } else if (k === 'o') {
          document.querySelector<HTMLInputElement>('.studio [data-file="Open"]')?.click();
        } else if (k === 'a') {
          this.options({ selection: this.clip.notes.map((_, i) => i) });
        } else if (k === 'y') {
          this.undo(true);
        } else if (k === 'z') {
          this.undo(e.shiftKey);
        } else if (k === 'c') {
          this.copy();
        } else if (k === 'v') {
          this.paste();
        } else {
          return;
        }

        e.preventDefault();
      } else if (k === ' ' && (!(e.target instanceof HTMLButtonElement) || e.target.matches('.clip,.note,.paper,.track-name'))) {
        e.preventDefault();
        this.toggle();
      } else if (k === 'q') {
        this.quantize();
      } else if (k === 'escape') {
        this.options({ selection: [] });
      } else if (k === 'delete') {
        this.remove();
      } else if (n >= 0) {
        void this.engine.down(this.read(), this.track, 60 + n).catch(this.report);
      }
    };

    const release = () => {
      this.engine.keys.clear();
      this.engine.live?.allSoundOff();
      this.clearKeys();
    };

    window.addEventListener('keydown', key);
    window.addEventListener('keyup', key);
    window.addEventListener('blur', release);

    return () => {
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
