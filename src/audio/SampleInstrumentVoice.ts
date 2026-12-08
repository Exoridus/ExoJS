import { seconds } from '#core/units';

import type { InstrumentVoice } from './AudioInstrument';
import { BaseVoice, type BaseVoiceInit } from './BaseVoice';
import { type Envelope } from './Envelope';

export interface InstrumentLayer {
  readonly buffer: AudioBuffer;
  readonly offset: number;
  readonly end: number;
  readonly loop: readonly [number, number] | undefined;
  readonly oneShot: boolean;
  readonly rate: number;
  readonly gain: number;
  readonly pan: number;
  readonly envelope: Envelope;
}

interface LayerPlayback {
  readonly spec: InstrumentLayer;
  readonly envelope: GainNode;
  readonly level: GainNode;
  panner: StereoPannerNode | undefined;
  source: AudioBufferSourceNode | undefined;
}

export interface SampleInstrumentVoiceInit extends BaseVoiceInit {
  readonly note: number;
  readonly noteVelocity: number;
  readonly startAt: number | undefined;
  readonly late: 'start-now' | 'skip' | undefined;
  readonly layers: readonly InstrumentLayer[];
  readonly finished: () => void;
}

/** @internal A single owned voice and insert chain for all layers of one note. */
export class SampleInstrumentVoice extends BaseVoice implements InstrumentVoice {
  public readonly note: number;
  public readonly noteVelocity: number;
  private readonly _layers: LayerPlayback[] = [];
  private readonly _mix: GainNode;
  private readonly _finished: () => void;
  private _origin = 0;
  private _deadline: number | undefined;
  private readonly _late: SampleInstrumentVoiceInit['late'];
  private _delay: number;
  private _elapsed = 0;
  private _release: number | undefined;
  private _stopped = true;

  public constructor(init: SampleInstrumentVoiceInit) {
    const mix = init.audioContext.createGain();
    super(init);
    this._mix = mix;
    this.note = init.note;
    this.noteVelocity = init.noteVelocity;
    this._finished = init.finished;
    const now = this._audioContext.currentTime;
    this._delay = Math.max(0, (init.startAt ?? now) - now);
    this._deadline = init.startAt;
    this._late = init.late;

    try {
      this._mix.connect(this._output);

      for (const spec of init.layers) {
        const envelope = this._audioContext.createGain();
        const level = this._audioContext.createGain();
        const layer: LayerPlayback = { spec, envelope, level, panner: undefined, source: undefined };
        this._layers.push(layer);
        level.gain.value = spec.gain;
        envelope.connect(level);

        if (spec.pan === 0) {
          level.connect(this._mix);
        } else {
          layer.panner = this._audioContext.createStereoPanner();
          layer.panner.pan.value = spec.pan;
          level.connect(layer.panner);
          layer.panner.connect(this._mix);
        }
      }
    } catch (error) {
      this._cancelImmediately();

      throw error;
    }
  }

  /** @internal Start after inserts and spatial options have been installed. */
  public begin(): void {
    if (this._held && !this._preparing && this._deadline !== undefined) {
      this._delay = Math.max(0, this._deadline - this._audioContext.currentTime);
      this._deadline = undefined;
    }

    this._applyHold();
  }

  public get paused(): boolean {
    return this._pauseRequested;
  }

  public pause(): void {
    this._pauseRequested = true;
    this._applyHold();
  }

  public resume(): void {
    this._pauseRequested = false;
    this._applyHold();
  }

  public noteOff(at = this._audioContext.currentTime): void {
    if (!Number.isFinite(at) || at < 0) {
      throw new RangeError('Instrument release time must be finite, nonnegative AudioContext seconds.');
    }

    if (this.ended || this._release !== undefined) {
      return;
    }

    const now = this._audioContext.currentTime;
    const position = this._stopped ? this._elapsed : Math.max(0, now - this._origin);
    const release = this._stopped
      ? position + Math.max(0, at - (this._deadline ?? now + this._delay))
      : Math.max(position, at - this._origin);
    this._release = release;

    if (!this._stopped) {
      for (const layer of this._layers) {
        this._scheduleRelease(layer, Math.max(at, now, this._origin), 0);
      }
    }
  }

  protected override _applyHold(): void {
    if (this.ended) {
      return;
    }

    const held = this._preparing || this._held || this._pauseRequested;

    if (held === this._stopped) {
      return;
    }

    const now = this._audioContext.currentTime;
    this._stopped = held;

    if (held) {
      this._delay = Math.max(0, this._origin - now);
      this._elapsed = Math.max(0, now - this._origin);

      for (const layer of this._layers) {
        this._retireSource(layer);
      }

      return;
    }

    const deadline = this._deadline;
    this._deadline = undefined;

    if (deadline !== undefined && deadline < now && this._late === 'skip') {
      this._finish();

      return;
    }

    const at = deadline === undefined ? now + this._delay : Math.max(now, deadline);
    this._origin = at - this._elapsed;

    try {
      for (const layer of this._layers) {
        this._startLayer(layer, at);
      }

      this._finishIfSilent();
    } catch (error) {
      this._cancelImmediately();

      throw error;
    }
  }

  private _startLayer(layer: LayerPlayback, at: number): void {
    const { spec, envelope } = layer;
    const elapsed = this._elapsed;
    const release = spec.oneShot ? undefined : this._release;
    const releaseElapsed = release === undefined ? 0 : Math.max(0, elapsed - release);
    const releaseDuration = spec.envelope.release;

    if (release !== undefined && elapsed >= release + releaseDuration) {
      return;
    }

    let offset = spec.offset + elapsed * spec.rate;

    if (spec.loop && offset >= spec.loop[1]) {
      offset = spec.loop[0] + ((offset - spec.loop[0]) % (spec.loop[1] - spec.loop[0]));
    }

    if (offset >= spec.end) {
      return;
    }

    const source = this._audioContext.createBufferSource();
    layer.source = source;
    source.buffer = spec.buffer;
    source.playbackRate.value = spec.rate;
    source.loop = spec.loop !== undefined;

    if (spec.loop) {
      [source.loopStart, source.loopEnd] = spec.loop;
    }

    source.connect(envelope);

    source.onended = () => {
      source.disconnect();
      layer.source = undefined;
      this._finishIfSilent();
    };

    if (release !== undefined && releaseElapsed > 0) {
      const value = spec.envelope._valueAtElapsed(release) * Math.exp((-3 * releaseElapsed) / releaseDuration);
      envelope.gain.cancelScheduledValues(at);
      envelope.gain.setValueAtTime(value, at);
    } else {
      spec.envelope.trigger(envelope.gain, at, seconds(elapsed));
    }

    if (spec.loop) {
      source.start(at, offset);
    } else {
      source.start(at, offset, spec.end - offset);
    }

    if (release !== undefined) {
      this._scheduleRelease(layer, Math.max(at, this._origin + release), releaseElapsed);
    }
  }

  private _scheduleRelease(layer: LayerPlayback, at: number, elapsed: number): void {
    const { source, spec, envelope } = layer;

    if (!source || spec.oneShot) {
      return;
    }

    const duration = spec.envelope.release;

    if (duration === 0) {
      spec.envelope.hold(envelope.gain, at);
      envelope.gain.setValueAtTime(0, at);
    } else if (elapsed === 0) {
      spec.envelope.releaseAt(envelope.gain, at);
    } else {
      envelope.gain.setTargetAtTime(0, at, duration / 3);
    }

    source.stop(at + duration - elapsed);
  }

  private _retireSource(layer: LayerPlayback): void {
    const source = layer.source;

    if (!source) {
      return;
    }

    layer.source = undefined;
    source.onended = null;

    try {
      source.stop();
    } catch {
      // A graph can be cancelled before its source has started.
    } finally {
      source.disconnect();
    }
  }

  private _finishIfSilent(): void {
    if (!this._stopped && this._layers.every(layer => layer.source === undefined)) {
      this._finish();
    }
  }

  protected override _routeThroughPanner(panner: PannerNode): void {
    this._mix.disconnect();
    this._mix.connect(panner);
    panner.connect(this._output);
  }

  protected override _routeDirect(): void {
    this._mix.disconnect();
    this._mix.connect(this._output);
  }

  protected override _teardownSource(): void {
    for (const layer of this._layers) {
      this._retireSource(layer);
      layer.envelope.disconnect();
      layer.level.disconnect();
      layer.panner?.disconnect();
    }

    this._layers.length = 0;
    this._mix.disconnect();
    this._finished();
  }
}
