import { seconds } from '#core/units';

import type { InstrumentExpression, InstrumentVoice } from './AudioInstrument';
import { BaseVoice, type BaseVoiceInit } from './BaseVoice';
import { type Envelope } from './Envelope';
import { InstrumentAutomation } from './InstrumentAutomation';
import { validateInstrumentExpression } from './instrumentExpression';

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
  readonly trigger?: 'attack' | 'release';
  readonly group?: number;
  readonly offBy?: number;
  readonly offMode?: 'fast' | 'normal';
}

interface LayerPlayback {
  readonly spec: InstrumentLayer;
  readonly envelope: GainNode;
  readonly level: GainNode;
  panner: StereoPannerNode | undefined;
  source: AudioBufferSourceNode | undefined;
  position: number;
  anchor: number;
  done: boolean;
  choked: boolean;
  chokeAt: number;
  chokeDuration: number;
  committedChokeAt: number;
}

export interface SampleInstrumentVoiceInit extends BaseVoiceInit {
  readonly note: number;
  readonly noteVelocity: number;
  readonly startAt: number | undefined;
  readonly late: 'start-now' | 'skip' | undefined;
  readonly layers: readonly InstrumentLayer[];
  readonly finished: () => void;
  /** Reserve instrument polyphony once, when this graph first starts. */
  readonly activate?: () => boolean;
  readonly pitchBend?: number | undefined;
  readonly expression?: number | undefined;
  readonly pan?: number | undefined;
  readonly chokeOrder?: number;
  readonly chokeChanged?: () => void;
}

/** @internal A single owned voice and insert chain for all layers of one note. */
export class SampleInstrumentVoice extends BaseVoice implements InstrumentVoice {
  public readonly note: number;
  public readonly noteVelocity: number;
  private readonly _layers: LayerPlayback[] = [];
  private readonly _mix: GainNode;
  private readonly _finished: () => void;
  private _activate: (() => boolean) | undefined;
  private readonly _rateAutomation: InstrumentAutomation;
  private readonly _gainAutomation: InstrumentAutomation;
  private readonly _panAutomation: InstrumentAutomation;
  private readonly _quantum: number;
  private readonly _chokeGroups: readonly number[];
  private readonly _chokeOrder: number;
  private readonly _chokeChanged: (() => void) | undefined;
  private readonly _chokes = new Map<SampleInstrumentVoice, { readonly at: number; readonly groups: readonly number[] }>();
  private _stereo: StereoPannerNode | undefined;
  private _routeTarget: AudioNode;
  private _pitchBend: number;
  private _expression: number;
  private _pan: number;
  private _origin = 0;
  private _deadline: number | undefined;
  private readonly _late: SampleInstrumentVoiceInit['late'];
  private _delay: number;
  private _elapsed = 0;
  private _release: number | undefined;
  private _stopped = true;

  public constructor(init: SampleInstrumentVoiceInit) {
    validateInstrumentExpression(init);
    const mix = init.audioContext.createGain();
    super(init);
    this._mix = mix;
    this._routeTarget = this._output;
    this._pitchBend = init.pitchBend ?? 0;
    this._expression = init.expression ?? 1;
    this._pan = init.pan ?? 0;
    this._rateAutomation = new InstrumentAutomation(2 ** (this._pitchBend / 12));
    this._gainAutomation = new InstrumentAutomation(this._expression);
    this._panAutomation = new InstrumentAutomation(this._pan);
    this._quantum =
      ((init.audioContext as AudioContext & { renderQuantumSize?: number }).renderQuantumSize ?? 128) / init.audioContext.sampleRate;
    this.note = init.note;
    this.noteVelocity = init.noteVelocity;
    this._finished = init.finished;
    this._activate = init.activate;
    this._chokeGroups = init.layers.filter(layer => layer.trigger !== 'release' && (layer.group ?? 0) > 0).map(layer => layer.group!);
    this._chokeOrder = init.chokeOrder ?? 0;
    this._chokeChanged = init.chokeChanged;
    const now = this._audioContext.currentTime;
    this._delay = Math.max(0, (init.startAt ?? now) - now);
    this._deadline = init.startAt;
    this._late = init.late;

    try {
      this._mix.gain.value = this._expression;
      this._mix.connect(this._output);

      if (this._pan !== 0) {
        this._ensureStereo();
      }

      for (const spec of init.layers) {
        const envelope = this._audioContext.createGain();
        const level = this._audioContext.createGain();
        const layer: LayerPlayback = {
          spec,
          envelope,
          level,
          panner: undefined,
          source: undefined,
          position: spec.offset,
          anchor: 0,
          done: false,
          choked: false,
          chokeAt: Infinity,
          chokeDuration: 0,
          committedChokeAt: Infinity,
        };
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

  public get pitchBend(): number {
    return this._pitchBend;
  }

  public get expression(): number {
    return this._expression;
  }

  public get pan(): number {
    return this._pan;
  }

  public setExpression(expression: InstrumentExpression, at = this._audioContext.currentTime, transition = 0.01): void {
    validateInstrumentExpression(expression);

    if (!Number.isFinite(at) || at < 0 || !Number.isFinite(transition) || transition < 0 || transition > 60) {
      throw new RangeError('Instrument expression requires a nonnegative audio deadline and a transition in [0, 60] seconds.');
    }

    if (this.ended) {
      return;
    }

    const now = this._audioContext.currentTime;
    this._rebasePositions(now);
    const position = this._positionForDeadline(at);
    const current = this._stopped ? this._elapsed : Math.max(0, now - this._origin);
    const retainFrom = current - this._quantum;

    if (expression.pitchBend !== undefined) {
      this._rateAutomation.schedule(2 ** (expression.pitchBend / 12), position, transition, retainFrom);
      this._pitchBend = expression.pitchBend;
    }

    if (expression.expression !== undefined) {
      this._gainAutomation.schedule(expression.expression, position, transition, retainFrom);
      this._expression = expression.expression;
    }

    if (expression.pan !== undefined) {
      this._panAutomation.schedule(expression.pan, position, transition, retainFrom);
      this._pan = expression.pan;
      this._ensureStereo();
    }

    if (!this._stopped) {
      this._applyExpression(Math.max(now, this._origin));
    }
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

    if (this.ended) {
      return;
    }

    const now = this._audioContext.currentTime;
    const position = this._stopped ? this._elapsed : Math.max(0, now - this._origin);

    if (this._release !== undefined && this._release <= position && (this._stopped ? this._delay === 0 : now >= this._origin)) {
      return;
    }

    const replacing = this._release !== undefined;
    this._release = this._positionForDeadline(at);

    if (!this._stopped) {
      for (const layer of this._layers) {
        if (layer.spec.trigger === 'release') {
          this._retireSource(layer);
          layer.position = layer.spec.offset;
          layer.done = false;
          this._startLayer(layer, Math.max(now, this._origin));
        } else if (layer.source) {
          if (replacing) {
            layer.spec.envelope.trigger(layer.envelope.gain, Math.max(now, this._origin), seconds(position));
          }

          this._scheduleRelease(layer, Math.max(at, now, this._origin), 0);

          if (layer.choked) {
            this._scheduleChoke(layer, Math.max(now, this._origin));
          }
        }
      }

      this._finishIfSilent();
    }
  }

  private _positionForDeadline(at: number): number {
    const now = this._audioContext.currentTime;

    return this._stopped
      ? this._elapsed + Math.max(0, at - (this._deadline ?? now + this._delay))
      : Math.max(0, now - this._origin, at - this._origin);
  }

  /** @internal Apply a region's mutually exclusive group at the incoming note's deadline. */
  public choke(groups: readonly number[], at: number): void {
    const position = this._positionForDeadline(at);

    for (const layer of this._layers) {
      if (layer.chokeAt <= position || !layer.spec.offBy || !groups.includes(layer.spec.offBy)) {
        continue;
      }

      layer.choked = true;
      layer.chokeAt = position;
      layer.committedChokeAt = Math.min(layer.committedChokeAt, position);
      layer.chokeDuration = layer.spec.offMode === 'normal' ? layer.spec.envelope.release : 0.005;

      if (layer.source) {
        this._scheduleChoke(layer, Math.max(this._audioContext.currentTime, this._origin));
      }
    }

    this._finishIfSilent();
  }

  /** @internal Reconcile one attack's owned choke request, including future cancellation. */
  public _syncChoke(source: SampleInstrumentVoice): void {
    if (this.ended || source === this || (source._chokeGroups.length === 0 && !this._chokes.has(source))) {
      return;
    }

    const now = this._audioContext.currentTime;
    const onset = this._stopped ? (this._deadline ?? now + this._delay) - this._elapsed : this._origin;
    const at = source._origin;
    const follows = at > onset || (at === onset && source._chokeOrder > this._chokeOrder);
    const existing = this._chokes.get(source);

    if (existing && existing.at <= now) {
      for (const layer of this._layers) {
        if (layer.spec.offBy && existing.groups.includes(layer.spec.offBy)) {
          const position = this._stopped ? this._elapsed - (now - existing.at) : existing.at - this._origin;
          layer.committedChokeAt = Math.min(layer.committedChokeAt, position);
        }
      }
    }

    if (!source.ended && !source._stopped && follows && source._chokeGroups.length > 0) {
      this._chokes.set(source, { at, groups: source._chokeGroups });
    } else {
      this._chokes.delete(source);
    }

    for (const layer of this._layers) {
      this._refreshChoke(layer, now);
    }

    this._finishIfSilent();
  }

  private _refreshChoke(layer: LayerPlayback, now: number): void {
    if (!layer.spec.offBy) {
      return;
    }

    let position = layer.committedChokeAt;

    for (const request of this._chokes.values()) {
      if (request.groups.includes(layer.spec.offBy)) {
        if (request.at <= now) {
          const committed = this._stopped ? this._elapsed - (now - request.at) : request.at - this._origin;
          layer.committedChokeAt = Math.min(layer.committedChokeAt, committed);
        }

        position = Math.min(position, layer.committedChokeAt, this._positionForDeadline(request.at));
      }
    }

    if (layer.chokeAt === position) {
      return;
    }

    const replacing = layer.choked;

    if (replacing) {
      this._rebasePositions(now);
    }

    layer.chokeAt = position;
    layer.choked = Number.isFinite(position);
    layer.chokeDuration = layer.spec.offMode === 'normal' ? layer.spec.envelope.release : 0.005;

    if (layer.source) {
      if (replacing) {
        // Native stop deadlines cannot be cancelled. Recreate only this layer
        // at its retained source/envelope position when a future claim changes.
        this._retireSource(layer);
        layer.done = false;
        this._startLayer(layer, Math.max(now, this._origin));
      } else {
        this._scheduleChoke(layer, Math.max(now, this._origin));
      }
    }
  }

  private _scheduleChoke(layer: LayerPlayback, now: number): void {
    const { source, spec, envelope, chokeAt, chokeDuration } = layer;

    if (!source) {
      return;
    }

    const at = this._origin + chokeAt;
    const end = at + chokeDuration;
    const normal = spec.offMode === 'normal';

    if (now > at) {
      const local = spec.trigger === 'release' ? chokeAt - this._release! : chokeAt;
      const released = !spec.oneShot && this._release !== undefined && chokeAt > this._release;
      const value = released
        ? spec.envelope._valueAtElapsed(this._release!) * Math.exp((-3 * (chokeAt - this._release!)) / spec.envelope.release)
        : spec.envelope._valueAtElapsed(local);
      envelope.gain.cancelScheduledValues(now);
      const progress = normal ? Math.exp((-3 * (now - at)) / chokeDuration) : (end - now) / chokeDuration;
      envelope.gain.setValueAtTime(end <= now ? 0 : value * progress, now);
    } else {
      spec.envelope.hold(envelope.gain, at);
    }

    if (normal && chokeDuration > 0) {
      envelope.gain.setTargetAtTime(0, Math.max(now, at), chokeDuration / 3);
    } else {
      envelope.gain.linearRampToValueAtTime(0, Math.max(now, end));
    }

    const releaseEnd = !spec.oneShot && this._release !== undefined ? this._origin + this._release + spec.envelope.release : Infinity;
    source.stop(Math.max(now, Math.min(end, releaseEnd)));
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

    if (held) {
      this._rebasePositions(now);
      this._delay = Math.max(0, this._origin - now);
      this._elapsed = Math.max(0, now - this._origin);
      this._stopped = true;

      for (const layer of this._layers) {
        this._retireSource(layer);
      }

      this._chokeChanged?.();

      return;
    }

    const deadline = this._deadline;

    if (deadline !== undefined && deadline < now && this._late === 'skip') {
      this._finish();

      return;
    }

    try {
      if (this._activate && !this._activate()) {
        this._finish();

        return;
      }

      this._activate = undefined;
      this._stopped = false;
      this._deadline = undefined;
      const at = deadline === undefined ? now + this._delay : Math.max(now, deadline);
      this._origin = at - this._elapsed;

      for (const layer of this._layers) {
        this._startLayer(layer, at);
      }

      this._applyExpression(at);

      this._chokeChanged?.();

      this._finishIfSilent();
    } catch (error) {
      this._cancelImmediately();

      throw error;
    }
  }

  private _startLayer(layer: LayerPlayback, at: number): void {
    const { spec, envelope } = layer;
    const isRelease = spec.trigger === 'release';

    if (layer.done || (isRelease && this._release === undefined)) {
      return;
    }

    const noteElapsed = Math.max(this._elapsed, at - this._origin);
    const elapsed = isRelease ? Math.max(0, noteElapsed - this._release!) : noteElapsed;
    at = isRelease ? Math.max(at, this._origin + this._release!) : at;
    const release = spec.oneShot || isRelease ? undefined : this._release;
    const releaseElapsed = release === undefined ? 0 : Math.max(0, elapsed - release);
    const releaseDuration = spec.envelope.release;

    if (
      (release !== undefined && elapsed >= release + releaseDuration) ||
      (layer.choked && at >= this._origin + layer.chokeAt + layer.chokeDuration)
    ) {
      layer.done = true;

      return;
    }

    let offset = layer.position;

    if (spec.loop && offset >= spec.loop[1]) {
      offset = spec.loop[0] + ((offset - spec.loop[0]) % (spec.loop[1] - spec.loop[0]));
    }

    if (offset >= spec.end) {
      layer.done = true;

      return;
    }

    const source = this._audioContext.createBufferSource();
    layer.source = source;
    source.buffer = spec.buffer;
    source.playbackRate.value = spec.rate * this._rateAutomation.valueAt(at - this._origin);
    layer.anchor = at - this._origin;
    layer.position = offset;
    this._rateAutomation.apply(
      source.playbackRate,
      Math.max(this._audioContext.currentTime, this._origin),
      Math.max(0, this._audioContext.currentTime - this._origin),
      spec.rate,
    );
    source.loop = spec.loop !== undefined;

    if (spec.loop) {
      [source.loopStart, source.loopEnd] = spec.loop;
    }

    source.connect(envelope);

    source.onended = () => {
      source.disconnect();
      layer.source = undefined;
      layer.done = true;
      this._finishIfSilent();
    };

    this._triggerEnvelope(layer, at, elapsed, release, releaseElapsed);

    if (spec.loop) {
      source.start(at, offset);
    } else {
      source.start(at, offset, spec.end - offset);
    }

    if (release !== undefined) {
      this._scheduleRelease(layer, Math.max(at, this._origin + release), releaseElapsed);
    }

    if (layer.choked) {
      this._scheduleChoke(layer, at);
    }
  }

  private _triggerEnvelope(layer: LayerPlayback, at: number, elapsed: number, release: number | undefined, releaseElapsed: number): void {
    const { spec, envelope } = layer;

    if (release !== undefined && releaseElapsed > 0) {
      const value = spec.envelope._valueAtElapsed(release) * Math.exp((-3 * releaseElapsed) / spec.envelope.release);
      envelope.gain.cancelScheduledValues(at);
      envelope.gain.setValueAtTime(value, at);
    } else {
      // A rounded source start can precede the ramp by one frame, even after rescheduling.
      if (elapsed === 0 && spec.envelope.attack > 0) {
        envelope.gain.cancelScheduledValues(this._audioContext.currentTime);
        envelope.gain.value = 0;
      }

      spec.envelope.trigger(envelope.gain, at, seconds(elapsed));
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

  private _rebasePositions(at: number): void {
    if (this._stopped) {
      return;
    }

    const elapsed = Math.max(0, at - this._origin);

    for (const layer of this._layers) {
      if (layer.source && elapsed > layer.anchor) {
        layer.position += layer.spec.rate * this._rateAutomation.integral(layer.anchor, elapsed, this._origin, this._quantum);
        layer.anchor = elapsed;
      }
    }
  }

  private _applyExpression(at: number): void {
    const elapsed = Math.max(0, at - this._origin);
    this._gainAutomation.apply(this._mix.gain, at, elapsed);

    if (this._stereo) {
      this._panAutomation.apply(this._stereo.pan, at, elapsed);
    }

    for (const layer of this._layers) {
      if (layer.source) {
        this._rateAutomation.apply(layer.source.playbackRate, at, elapsed, layer.spec.rate);
      }
    }
  }

  private _ensureStereo(): void {
    if (!this._stereo) {
      this._stereo = this._audioContext.createStereoPanner();
      this._stereo.pan.value = this._pan;
      this._routeMix();
    }
  }

  private _routeMix(): void {
    this._mix.disconnect();

    if (this._stereo) {
      this._stereo.disconnect();
      this._mix.connect(this._stereo);
      this._stereo.connect(this._routeTarget);
    } else {
      this._mix.connect(this._routeTarget);
    }
  }

  private _finishIfSilent(): void {
    if (
      !this._stopped &&
      this._layers.every(
        layer => layer.source === undefined && (layer.spec.trigger !== 'release' || layer.done || this._release !== undefined),
      )
    ) {
      this._finish();
    }
  }

  protected override _routeThroughPanner(panner: PannerNode): void {
    this._routeTarget = panner;
    this._routeMix();
    panner.connect(this._output);
  }

  protected override _routeDirect(): void {
    this._routeTarget = this._output;
    this._routeMix();
  }

  protected override _teardownSource(): void {
    for (const layer of this._layers) {
      this._retireSource(layer);
      layer.envelope.disconnect();
      layer.level.disconnect();
      layer.panner?.disconnect();
    }

    this._layers.length = 0;
    this._chokes.clear();
    this._mix.disconnect();
    this._stereo?.disconnect();
    this._finished();
  }
}
