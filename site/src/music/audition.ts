import { getAudioContext } from '@codexo/exojs';
import { PcmCapture } from '@codexo/exojs/audio-fx';

import type { Command, ScoreEdit } from './commands';
import { audition, slice } from './editing';
import { Engine } from './engine';
import { type Clip, type Note, type Project, score } from './project';
import { encodeWav, renderOfflineAudio } from './render';
import type { Session } from './session';

type Request = Extract<Command, { name: 'capture_audio' }>;

const captureRange = (p: Project, { tracks, start, end }: Request) => {
  const ids = tracks === 'master' ? p.tracks.map((_, i) => i) : tracks.split(',').map(Number);

  if (
    (ids.join(',') !== tracks && tracks !== 'master') ||
    ids.some(i => !Number.isInteger(i) || !p.tracks[i]) ||
    new Set(ids).size !== ids.length
  ) {
    throw Error('Expected master or unique track indices');
  }

  const range = slice(start, end, ids);
  const { tempo, length } = score(p);
  const startSeconds = tempo.beatToTime(start);
  const seconds = tempo.beatToTime(end) - startSeconds;

  if (end > length || seconds < 5 - 1e-8 || seconds > 15 + 1e-8) {
    throw Error('Choose 5-15 seconds within the score');
  }

  return { range, startSeconds, seconds };
};

const record = async (project: Project, seconds: number, signal: AbortSignal) => {
  const ctx = getAudioContext();
  const rate = ctx.sampleRate;

  if (ctx.state !== 'running' || rate > 192000) {
    throw Error('Enable audio at a sample rate up to 192 kHz');
  }

  // A separate Studio master excludes live inputs and leaves the editor transport untouched.
  const engine = new Engine();

  try {
    const output = engine.audio.master.getOutputNode();

    if (!output) {
      throw Error('Master unavailable');
    }

    output.disconnect(ctx.destination);
    const buffer = ctx.createBuffer(2, Math.round(seconds * rate), rate);
    const capture = new PcmCapture({ source: engine.audio.master, channels: 2, poolSize: 8 });
    await new Promise<void>((resolve, reject) => {
      signal.addEventListener('abort', () => reject(new DOMException('Capture cancelled', 'AbortError')), { once: true });
      capture.onError.add(reject);
      let startAt = 0;

      const schedule = () => {
        signal.throwIfAborted();
        const first = Math.ceil((ctx.currentTime + 0.15) * rate);
        let cursor = first;

        if (!capture.start()) {
          throw Error('Could not start master tap');
        }

        const epoch = capture.epoch;
        capture.onData.add(block => {
          const end = block.startFrame + block.frames;

          if (end <= first) {
            return;
          }

          if (
            block.epoch !== epoch ||
            block.startFrame > cursor ||
            (cursor > first && (block.discontinuity || block.startFrame !== cursor))
          ) {
            reject(Error('Interrupted capture or dropped frames'));

            return;
          }

          const count = Math.min(end - cursor, buffer.length - (cursor - first));
          const offset = cursor - block.startFrame;

          for (const [channel, plane] of block.channels.entries()) {
            buffer.getChannelData(channel).set(plane.subarray(offset, offset + count), cursor - first);
          }

          cursor += count;

          if (cursor === first + buffer.length) {
            resolve();
          }
        });

        startAt = first / rate;

        return startAt;
      };

      void capture.ready
        .then(async () => {
          signal.throwIfAborted();
          await engine.play(project, reject, project.start, schedule);

          // A late timeline clamps its start to the audio clock even when no PCM block was lost.
          if (ctx.currentTime >= startAt) {
            throw Error('Missed scheduled capture start');
          }
        })
        .catch(reject);
    }).finally(() => capture.destroy());
    signal.throwIfAborted();

    return { ...encodeWav(buffer), sampleRate: rate, channels: 2, duration: buffer.duration, droppedFrames: 0 };
  } finally {
    engine.destroy();
  }
};

export class AuditionBridge {
  connected = false;
  enabled = false;
  editing = false;
  follow = true;
  active?: AbortController;
  range?: ReturnType<typeof slice> & { version?: 'A' | 'B'; trackName?: string };
  changes?: { clips: Set<Clip>; notes: Set<Note>; start: number; end: number; tracks: number[]; removed: number };
  comparison?: 'A' | 'B';
  private token = '';
  disconnected = false;
  private lastContact = 0;
  private timer?: number;
  private pending?: { handle: string; bytes: Uint8Array; expires: number };
  private discard?: number;
  private fade?: number;

  constructor(
    private host: Session,
    private readonly url = location.href,
  ) {
    window.addEventListener('studio-audition', this.attach, { once: true });
    window.addEventListener('pagehide', this.destroy);
  }

  get label() {
    if (!this.enabled) {
      return this.connected ? 'Awaiting permission' : 'Disconnected';
    }

    if (this.active) {
      return 'Auditioning';
    }

    return this.editing ? 'Editing' : 'Ready';
  }

  setFollow(value: boolean) {
    this.follow = value;
    this.host.refresh();
  }

  get detail() {
    const activity = this.range ?? this.changes;
    const project = this.host.read();

    if (!activity) {
      return `${project.title} · r${this.host.revision}`;
    }

    const { tracks, start, end } = activity;
    const parts = [tracks.length ? `${tracks.length} tracks` : 'Tempo'];

    if (tracks.length === 1) {
      parts[0] = this.range?.trackName ?? project.tracks[tracks[0]].name;
    }

    if (end) {
      parts.push(`beats ${Number(start.toFixed(2))}–${Number(end.toFixed(2))}`);
    }

    if (this.range) {
      if (this.range.version) {
        parts.push(`Audition ${this.range.version}`);
      }

      parts.push(this.active ? 'isolated · silent' : 'rendered · silent');
    }

    if (this.changes?.removed) {
      parts.push(`${this.changes.removed} removed`);
    }

    return parts.join(' · ');
  }

  private get lost() {
    return location.href !== this.url || performance.now() - this.lastContact >= 15000;
  }

  private check() {
    if (!this.connected || this.lost) {
      this.close();

      throw Error('Agent disconnected');
    }
  }

  authorize(token: unknown) {
    if (!this.connected) {
      throw Error('Disconnected');
    }

    this.check();

    if (!this.enabled || token !== this.token) {
      throw Error('Local grant required');
    }
  }

  private attach = (event: Event) => {
    const accept = (event as CustomEvent).detail;

    if (typeof accept !== 'function') {
      return;
    }

    this.connected = true;
    this.disconnected = false;
    window.addEventListener('popstate', this.close);
    window.addEventListener('hashchange', this.close);
    this.lastContact = performance.now();
    this.timer = window.setInterval(() => {
      if (this.lost) {
        this.close();
      }
    }, 1000);
    // Only the pinned Playwright handle receives the per-grant capability.
    accept({
      pulse: () => {
        this.check();
        this.lastContact = performance.now();
      },
      session: () => this.token,
      disconnect: this.close,
      take: (handle: string) => {
        this.authorize(this.token);
        const item = this.pending;

        if (handle !== item?.handle || performance.now() >= item.expires) {
          throw Error('Unknown or expired capture');
        }

        this.clear();

        return item.bytes;
      },
    });
    this.host.refresh();
  };

  enable = async () => {
    this.check();

    if (this.enabled || this.host.agentBlocked) {
      return;
    }

    const revision = this.host.revision;
    await getAudioContext().resume();
    this.check();

    if (this.enabled || this.host.agentBlocked || revision !== this.host.revision) {
      return;
    }

    this.token = crypto.randomUUID();
    this.enabled = true;
    this.host.refresh();
  };

  private clear() {
    window.clearTimeout(this.discard);
    this.pending = undefined;
  }

  invalidate() {
    this.clear();
    this.active?.abort();
    this.changes = undefined;
    this.range = undefined;
    window.clearTimeout(this.fade);
  }

  private close = () => {
    this.end(true);
  };

  end(disconnected = false) {
    const preview = this.comparison === 'A';
    this.destroy();

    // A reconnect gets a fresh capability without replacing the open project.
    if (this.host.bridge === this) {
      this.host.bridge = new AuditionBridge(this.host, this.url);
      this.host.bridge.disconnected = disconnected;

      if (preview) {
        this.host.keepAgentPreview();
      }

      this.host.refresh();
    }
  }

  destroy = () => {
    this.connected = this.enabled = false;
    this.comparison = undefined;
    this.token = '';
    this.invalidate();
    window.clearInterval(this.timer);
    window.removeEventListener('popstate', this.close);
    window.removeEventListener('hashchange', this.close);
    window.removeEventListener('studio-audition', this.attach);
    window.removeEventListener('pagehide', this.destroy);
  };

  private ready(revision: number) {
    this.authorize(this.token);

    if (this.host.revision !== revision || this.host.agentBlocked) {
      throw Error('Stale or busy project');
    }
  }

  async edit(revision: number, changes: ScoreEdit[], apply: (draft: Project, c: ScoreEdit) => void) {
    this.ready(revision);

    if (this.editing || this.active || this.comparison === 'A') {
      throw Error(this.comparison === 'A' ? 'Use select_revision to keep A or return to B' : 'Agent busy');
    }

    this.editing = true;
    this.host.refresh();

    try {
      // Yield before committing so takeover and revision changes can win the race.
      await new Promise(resolve => window.setTimeout(resolve, 80));
      this.ready(revision);
      const clips = new Set<Clip>(),
        notes = new Set<Note>(),
        tracks = new Set<number>();
      let start = Infinity,
        end = 0,
        removed = 0;

      const span = (a: number, b: number) => {
        start = Math.min(start, a);
        end = Math.max(end, b);
      };

      const selection = this.host.selectedNotes;
      const selectionShifted = changes.some(
        c => c.name === 'remove_note' && selection.some(ref => ref.track === c.track && ref.clip === c.clip && ref.index >= c.index),
      );
      this.host.commitAgent(
        d => {
          for (const c of changes) {
            if ('track' in c) {
              tracks.add(c.track);
            }

            if (c.name === 'create_track') {
              tracks.add(d.tracks.length);
            }

            const clip = 'clip' in c ? d.tracks[c.track]?.clips[c.clip] : undefined;

            if (c.name === 'remove_note' || c.name === 'update_note') {
              const n = clip?.notes[c.index];

              if (!clip || !n) {
                throw Error('Unknown note');
              }

              span(clip.start + n.beat, clip.start + n.beat + n.duration);

              if (c.name === 'remove_note') {
                removed++;
                notes.delete(n);
              }
            }

            if (c.name === 'transform_phrase' && clip) {
              for (const n of clip.notes) {
                if (n.beat >= c.start && n.beat < c.end) {
                  notes.add(n);

                  if (notes.size + removed > 256) {
                    throw Error('At most 256 affected notes per gesture');
                  }

                  span(clip.start + n.beat + c.offsetBeats, clip.start + n.beat + c.offsetBeats + n.duration);
                }
              }

              span(clip.start + c.start, clip.start + c.end);
            }

            apply(d, c);

            if (c.name === 'add_note' || c.name === 'update_note') {
              const n = clip!.notes[c.name === 'add_note' ? clip!.notes.length - 1 : c.index];
              notes.add(n);
              span(clip!.start + n.beat, clip!.start + n.beat + n.duration);
            } else if (c.name === 'create_clip' || c.name === 'arrange_clip') {
              clips.add(clip ?? d.tracks[c.track].clips.at(-1)!);
              span(c.start, c.start + c.length);
            } else if ('beat' in c) {
              span(c.beat, c.beat + ('transition' in c ? c.transition : 0));
            }

            if (clip && c.name !== 'remove_note') {
              clips.add(clip);
            }
          }

          if (notes.size + removed > 256) {
            throw Error('At most 256 affected notes per gesture');
          }
        },
        () => this.ready(revision),
      );

      if (selectionShifted) {
        this.host.selection = [];
      }

      this.changes = { clips, notes, tracks: [...tracks], start: Number.isFinite(start) ? start : 0, end, removed };
      this.comparison = 'B';

      if (this.follow && tracks.size) {
        const i = this.changes.tracks[0];
        const at = this.host.read().tracks[i].clips.findIndex(c => clips.has(c));
        this.host.select(i, at < 0 ? undefined : at);
      }

      this.host.syncHistoryAfter();
      this.fade = window.setTimeout(() => {
        this.changes = undefined;
        this.host.refresh();
      }, 3500);
    } finally {
      this.editing = false;
      this.host.refresh();
    }
  }

  compare() {
    this.authorize(this.token);

    if (!this.comparison || this.editing) {
      return;
    }

    this.host.undo(this.comparison === 'A', true);
    this.comparison = this.comparison === 'A' ? 'B' : 'A';
    this.host.refresh();
  }

  selectRevision(revision: number, target: string) {
    this.ready(revision);

    if (!this.comparison || this.editing || this.active || (target !== 'A' && target !== 'B')) {
      throw Error('Choose A or B in an idle comparison');
    }

    if (target !== this.comparison) {
      this.compare();
    }

    if (target === 'A') {
      this.comparison = undefined;
      this.host.keepAgentPreview();
    }
  }

  async capture(request: Request) {
    this.ready(request.revision);

    if (this.host.renderingAudition || this.editing) {
      throw Error('Agent busy');
    }

    const version = request.version;

    if (version && !this.comparison) {
      throw Error('No active comparison');
    }

    const { history } = this.host;
    const p = !version || version === this.comparison ? this.host.read() : (version === 'A' ? history.past : history.future).at(-1);

    if (!p) {
      throw Error('Missing comparison revision');
    }

    const { range, seconds, startSeconds } = captureRange(p, request);
    const stop = new AbortController();
    this.invalidate();
    this.host.renderingAudition = true;
    this.active = stop;
    // A compared version may have tracks absent from the visible score.
    this.range = { ...range, version, trackName: range.tracks.length === 1 ? p.tracks[range.tracks[0]].name : undefined };
    this.host.refresh();
    const timer = window.setTimeout(() => stop.abort(), 30000);

    try {
      const project = audition(p, range, false);

      if (getAudioContext().sampleRate > 192000) {
        throw Error('Unsupported device sample rate');
      }

      const mode = request.mode ?? 'offline';
      const started = performance.now();
      const { bytes, sampleRate, channels, duration, peak, clippedSamples, rms } =
        mode === 'live'
          ? await record(project, seconds, stop.signal)
          : await renderOfflineAudio(project, this.host.engine, {
              format: 'wav',
              scope: 'loop',
              includeTail: false,
              sampleRate: getAudioContext().sampleRate,
              signal: stop.signal,
              audition: true,
            });
      stop.signal.throwIfAborted();
      this.ready(request.revision);
      const handle = crypto.randomUUID();
      this.pending = { handle, bytes, expires: performance.now() + 15000 };
      this.discard = window.setTimeout(() => this.clear(), 15000);

      return {
        handle,
        revision: request.revision,
        version,
        start: range.start,
        end: range.end,
        tracks: request.tracks,
        startSeconds,
        mode,
        elapsedMs: Math.round(performance.now() - started),
        sampleRate,
        channels,
        duration,
        peak,
        clippedSamples,
        rms,
        droppedFrames: 0,
      };
    } finally {
      window.clearTimeout(timer);
      this.host.renderingAudition = false;
      this.active = undefined;

      if (this.pending) {
        this.fade = window.setTimeout(() => {
          this.range = undefined;
          this.host.refresh();
        }, 2000);
      } else {
        this.range = undefined;
      }

      this.host.refresh();
    }
  }
}
