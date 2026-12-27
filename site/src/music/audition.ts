import { getAudioContext } from '@codexo/exojs';
import { PcmCapture } from '@codexo/exojs/audio-fx';

import type { Command } from './commands';
import { audition, slice } from './editing';
import { Engine } from './engine';
import { type Project, score } from './project';
import { encodeWav } from './render';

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
  let tap: PcmCapture | undefined;

  try {
    const output = engine.audio.master.getOutputNode();

    if (!output) {
      throw Error('Master unavailable');
    }

    output.disconnect(ctx.destination);
    const buffer = ctx.createBuffer(2, Math.round(seconds * rate), rate);
    const capture = new PcmCapture({ source: engine.audio.master, channels: 2, poolSize: 8 });
    tap = capture;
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
    });
    signal.throwIfAborted();

    return { ...encodeWav(buffer), sampleRate: rate, channels: 2, duration: buffer.duration, droppedFrames: 0 };
  } finally {
    tap?.destroy();
    engine.destroy();
  }
};

export class AuditionBridge {
  enabled = false;
  active?: AbortController;
  private expires = 0;
  private timer?: number;
  private pending?: { handle: string; bytes: Uint8Array; expires: number };
  private discard?: number;

  constructor(private host: { read(): Project; revision: number; refresh(): void }) {
    window.addEventListener('studio-audition', this.attach, { once: true });
    window.addEventListener('pagehide', this.close);
  }

  connected = false;

  get label() {
    if (this.active) {
      return 'Capturing Studio audio';
    }

    return this.enabled ? 'Local audition enabled' : 'Local agent requests Studio audio';
  }

  private attach = (event: Event) => {
    const accept = (event as CustomEvent).detail;

    if (typeof accept !== 'function') {
      return;
    }

    // Only the attaching page handle receives this capability. No network listener or public download URL.
    accept((handle: string) => {
      const item = this.pending;

      if (!item?.handle || handle !== item.handle || performance.now() >= Math.min(item.expires, this.expires)) {
        throw Error('Unknown or expired capture');
      }

      this.clear();

      return item.bytes;
    });
    this.connected = true;
    this.host.refresh();
  };

  enable = async () => {
    await getAudioContext().resume();

    if (!this.connected || this.enabled) {
      return;
    }

    this.enabled = true;
    this.expires = performance.now() + 600000;
    this.timer = window.setTimeout(this.close, 600000);
    this.host.refresh();
  };

  private clear() {
    window.clearTimeout(this.discard);
    this.pending = undefined;
  }

  invalidate() {
    this.clear();
    this.active?.abort();
  }

  close = () => {
    this.connected = this.enabled = false;
    this.invalidate();
    window.clearTimeout(this.timer);
    window.removeEventListener('studio-audition', this.attach);
    window.removeEventListener('pagehide', this.close);
    this.host.refresh();
  };

  async capture(request: Request) {
    if (!this.enabled || performance.now() >= this.expires || this.active || request.revision !== this.host.revision) {
      throw Error('Unavailable, busy or stale audition session');
    }

    const p = this.host.read();
    const { range, seconds, startSeconds } = captureRange(p, request);
    const stop = new AbortController();
    this.invalidate();
    this.active = stop;
    this.host.refresh();
    const timer = window.setTimeout(() => stop.abort(), 30000);

    try {
      const { bytes, ...stats } = await record(audition(p, range, false), seconds, stop.signal);
      stop.signal.throwIfAborted();

      if (performance.now() >= this.expires) {
        throw Error('Audition session expired');
      }

      const handle = crypto.randomUUID();
      this.pending = { handle, bytes, expires: performance.now() + 15000 };
      this.discard = window.setTimeout(() => this.clear(), 15000);

      return { handle, revision: request.revision, start: range.start, end: range.end, tracks: request.tracks, startSeconds, ...stats };
    } finally {
      window.clearTimeout(timer);
      this.active = undefined;
      this.host.refresh();
    }
  }
}
