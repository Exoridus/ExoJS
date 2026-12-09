/// <reference types="@webgpu/types" />

import { type CompletionOutcome, Container, Matrix, type RenderNode, type SceneNode, Signal, type Texture } from '@codexo/exojs';
import { Curve } from '@codexo/exojs/particles';
import type { RenderBackend } from '@codexo/exojs/renderer-sdk';

import type { EffectCue, EffectParameterDeclarations, EffectParameterValues, EffectTimelineEntry } from './EffectDefinition';
import { EffectFormatError } from './EffectFormatError';
import type { EffectLayerCheckpoint, EffectLayerRuntime, EffectLayerType } from './EffectLayerType';
import { EffectParameters } from './EffectParameters';
import { ParticleEffectRuntime, type ParticleLayerCheckpoint } from './ParticleEffectRuntime';
import { RingEffectRuntime } from './RingEffectRuntime';
import type { VisualEffect } from './VisualEffect';

/** An ordinary SceneNode, including a BoneSocket, may be an effect attachment. */
export interface EffectAttachmentOptions {
  readonly inheritRotation?: boolean;
  readonly inheritScale?: boolean;
  /** Destroying the target stops new emission and leaves existing output at its last transform. */
  readonly onDestroyed?: 'drain' | 'cancel';
}

export interface VisualEffectPlayOptions<D extends EffectParameterDeclarations = EffectParameterDeclarations> {
  readonly position?: { readonly x: number; readonly y: number };
  readonly scale?: number;
  readonly rotation?: number;
  readonly seed?: number;
  readonly parameters?: Partial<EffectParameterValues<D>>;
  readonly playbackRate?: number;
  readonly attachment?: SceneNode;
  readonly attachmentOptions?: EffectAttachmentOptions;
  /**
   * The live objects for the document's `external` resources, such as a FluidField. Every declared
   * external resource needs one. The instance borrows them; the caller destroys them after it.
   */
  readonly resources?: Readonly<Record<string, object>>;
  /** Bounded catch-up work per update. Unconsumed elapsed time remains in pendingTime. Default 240. */
  readonly maxStepsPerUpdate?: number;
  /**
   * Effect seconds between seek checkpoints of stateful layers. Omit to replay every stateful seek
   * from time zero. Checkpoints are captured only by seeks: a `particles` layer copies about 70
   * bytes per live particle to the host, a private `gpu-particles` population copies its whole
   * device state on the GPU (about its `byteLength`, no readback). Changing a parameter or the
   * instance's world transform discards them, and destroying the instance releases them.
   */
  readonly checkpointInterval?: number;
  /** Retained checkpoints; beyond it, the one closest in time to its predecessor is dropped. Default 8. */
  readonly maxCheckpoints?: number;
  /** Fixed 1/60-second replay updates one stateful seek may run; a longer seek throws before changing state. Default 3600. */
  readonly maxSeekSteps?: number;
}

export type VisualEffectState = 'playing' | 'paused' | 'draining' | 'completed' | 'cancelled' | 'failed';

interface EffectCheckpoint {
  readonly frame: number;
  readonly time: number;
  readonly pending: number;
  readonly next: number;
  readonly layers: ReadonlyMap<string, ParticleLayerCheckpoint | EffectLayerCheckpoint>;
}

interface ActiveLayer {
  readonly entry: EffectTimelineEntry;
  readonly runtime: EffectLayerRuntime;
  readonly tracks: ReadonlyArray<{ readonly property: import('./EffectDefinition').EffectTrack['property']; readonly curve: Curve }>;
  revision: number;
}

/** Destroys the device-backed layer snapshots of a dropped checkpoint. */
const releaseLayers = (layers: ReadonlyMap<string, ParticleLayerCheckpoint | EffectLayerCheckpoint> | undefined): void => {
  for (const state of layers?.values() ?? []) {
    if ('destroy' in state) {
      state.destroy();
    }
  }
};

/** The supplied objects for exactly the document's `external` resources. */
const borrowedResources = (definition: VisualEffect, supplied: Readonly<Record<string, object>> = {}): ReadonlyMap<string, object> => {
  const resources = new Map(Object.entries(supplied));
  const declared = Object.entries(definition.document.resources).filter(([, resource]) => resource.type === 'external');

  if (declared.length !== resources.size || declared.some(([name]) => !(resources.get(name) instanceof Object))) {
    throw new EffectFormatError('resources', 'supply exactly the declared external resources');
  }

  return resources;
};

const seedFor = (seed: number, name: string): number => {
  let value = seed >>> 0;

  for (let index = 0; index < name.length; index++) {
    value = Math.imul(value ^ name.charCodeAt(index), 16777619) >>> 0;
  }

  return value;
};

const finite = (value: number, name: string, min = -1e9, max = 1e9): number => {
  if (!Number.isFinite(value) || value < min || value > max) {
    throw new RangeError(`${name} must be finite and in [${min}, ${max}].`);
  }

  return value;
};

/**
 * Independent playback and native scene hierarchy. No particle, light or texture
 * supplied by another owner is destroyed. Stateful playback advances in bounded
 * substeps; analytic layers seek directly and `particles` layers seek by replay.
 */
export class VisualEffectInstance<D extends EffectParameterDeclarations = EffectParameterDeclarations> extends Container {
  public readonly definition: VisualEffect<D>;
  public readonly parameters: EffectParameterValues<D>;
  public readonly seed: number;
  /**
   * Dispatches each document cue once per cycle when playback reaches it, with the cue id and the
   * zero-based cycle. A seek dispatches nothing; cues after the seek time fire as playback reaches them.
   */
  public readonly onCue = new Signal<[id: string, cycle: number]>();
  private readonly _parameters: EffectParameters<D>;
  private readonly _textures: ReadonlyMap<string, Texture>;
  private readonly _externals: ReadonlyMap<string, object>;
  private readonly _layers = new Map<string, ActiveLayer>();
  private readonly _dependencies = new Map<string, EffectLayerRuntime>();
  private readonly _maxSteps: number;
  private readonly _checkpointInterval: number;
  private readonly _maxCheckpoints: number;
  private readonly _maxSeekSteps: number;
  private readonly _checkpoints: EffectCheckpoint[] = [];
  private _checkpointKey = '';
  private _seeking = false;
  private _device: GPUDevice | undefined;
  private readonly _attachmentMatrix = new Matrix();
  private readonly _parentInverse = new Matrix();
  private _state: VisualEffectState = 'playing';
  private _run = 0;
  private _pausedState: 'playing' | 'draining' = 'playing';
  private _time = 0;
  private _pending = 0;
  private _cycle = 0;
  private _next = 0;
  private _nextCue = 0;
  private _rate = 1;
  private _outcome: CompletionOutcome | undefined;
  private _finished!: Promise<CompletionOutcome>;
  private _resolve!: (outcome: CompletionOutcome) => void;
  private _attachment: SceneNode | null = null;
  private _attachmentOptions: EffectAttachmentOptions = {};
  private _offsetX = 0;
  private _offsetY = 0;
  private _baseScale = 1;
  private _baseRotation = 0;
  private _onReplay: (() => void) | undefined;
  private _onSettled: (() => void) | undefined;
  private _beforeReplay: (() => void) | undefined;
  private _updating = false;
  private _destroying = false;

  public constructor(definition: VisualEffect<D>, options: VisualEffectPlayOptions<D> = {}) {
    super();
    this.definition = definition;
    this.name = definition.id;
    this.seed = finite(options.seed ?? 0, 'seed', 0, 0xffffffff);

    if (!Number.isInteger(this.seed)) {
      throw new RangeError('seed must be a uint32 integer.');
    }

    this._maxSteps = finite(options.maxStepsPerUpdate ?? 240, 'maxStepsPerUpdate', 1, 4096);

    this._checkpointInterval = finite(options.checkpointInterval ?? 0, 'checkpointInterval', 0, 86400);
    this._maxCheckpoints = finite(options.maxCheckpoints ?? 8, 'maxCheckpoints', 1, 1024);
    this._maxSeekSteps = finite(options.maxSeekSteps ?? 3600, 'maxSeekSteps', 1, 1e6);

    if (!Number.isInteger(this._maxSteps) || !Number.isInteger(this._maxCheckpoints) || !Number.isInteger(this._maxSeekSteps)) {
      throw new RangeError('maxStepsPerUpdate, maxCheckpoints and maxSeekSteps must be integers.');
    }

    this._parameters = new EffectParameters(definition.document.parameters, options.parameters);
    this.parameters = this._parameters.values;
    this._textures = definition._resources();
    this._externals = borrowedResources(definition, options.resources);
    this._offsetX = finite(options.position?.x ?? 0, 'position.x');
    this._offsetY = finite(options.position?.y ?? 0, 'position.y');
    this._baseScale = finite(options.scale ?? 1, 'scale', 0, 1e6);
    this._baseRotation = finite(options.rotation ?? 0, 'rotation');
    this.setPosition(this._offsetX, this._offsetY).setScale(this._baseScale).setRotation(this._baseRotation);
    this.playbackRate = options.playbackRate ?? 1;

    if (options.attachment !== undefined) {
      this.attachTo(options.attachment, options.attachmentOptions);
    }

    this._newRun();
  }

  /** @internal - a replay must not tick in an already captured system dispatch. */
  public get _runId(): number {
    return this._run;
  }

  public get state(): VisualEffectState {
    return this._state;
  }

  /** The current run's terminal result. Replay creates a new run and promise. */
  public get outcome(): CompletionOutcome | undefined {
    return this._outcome;
  }

  public get finished(): Promise<CompletionOutcome> {
    return this._finished;
  }

  public get elapsed(): number {
    return this._time;
  }

  public get pendingTime(): number {
    return this._pending;
  }

  public get cycle(): number {
    return this._cycle;
  }

  public get playbackRate(): number {
    return this._rate;
  }

  public set playbackRate(value: number) {
    this._rate = finite(value, 'playbackRate', 0, 64);
  }

  /** Borrow a live native node for inspection; its lifetime remains the instance's. */
  public layer(id: string): RenderNode | undefined {
    return this._layers.get(id)?.runtime.node;
  }

  /**
   * Run the GPU work active layers do outside the scene draw, such as the field outputs of device
   * particle layers. Call once per frame from `Scene.draw` with the pass's backend, before the
   * fields' consumers render; deposits then trail the particle simulation by one frame.
   */
  public execute(backend: RenderBackend): void {
    for (const active of this._layers.values()) {
      active.runtime.execute?.(backend);
    }
  }

  public setParameters(values: Partial<EffectParameterValues<D>>): this {
    this._assertLive();
    this._parameters.set(values);

    return this;
  }

  public pause(): this {
    if (this._state === 'playing' || this._state === 'draining') {
      this._pausedState = this._state;
      this._state = 'paused';
    }

    return this;
  }

  public resume(): this {
    if (this._state === 'paused') {
      this._state = this._pausedState;
    }

    return this;
  }

  /** Stop new emission and scheduled layers; existing particles drain naturally. */
  public stop(): this {
    if (this._outcome !== undefined || this.destroyed) {
      return this;
    }

    const run = this._run;
    const paused = this._state === 'paused';
    this._pausedState = 'draining';
    this._state = paused ? 'paused' : 'draining';
    this._next = this.definition.document.timeline.length;
    this._pending = 0;

    try {
      for (const active of this._layers.values()) {
        active.runtime.advance(0, Math.max(0, this._time - active.entry.at), false);

        if (!this._isCurrent(run)) {
          return this;
        }
      }

      this._completeIfDrained();
    } catch (error) {
      if (this._isCurrent(run)) {
        this._settle({ status: 'failed', error });
      }
    }

    return this;
  }

  /** Immediate cancellation releases owned resources and settles, without a rejected promise. */
  public cancel(): void {
    if (this._outcome === undefined) {
      this._settle({ status: 'cancelled' });
    }
  }

  /** Fresh native resources, identical seed, preserved current parameters, independent completion. */
  public replay(): this {
    this._assertLive();
    this._beforeReplay?.();
    const run = this._run;
    this.cancel();

    if (this._run !== run) {
      return this;
    }

    this._cycle = 0;
    this._newRun();
    this._onReplay?.();

    return this;
  }

  /**
   * Recreates the layers at `time` without dispatching cues, preserving a paused state. Analytic
   * layers evaluate it directly. Stateful layers (`particles`, `gpu-particles` with a private
   * population, and custom types whose `replayable` returns true) restore the nearest earlier
   * checkpoint, or start from zero, and replay fixed 1/60-second updates with the current
   * parameters, so the result is the simulated state of playback in 1/60-second updates at rate 1,
   * not a moved clock. Device layers replay on the device their earlier layers ran on. Layers that
   * share state (pooled `gpu-particles`) or cannot replay reject seek.
   *
   * @throws {RangeError} If the replay would exceed `maxSeekSteps`; the instance is unchanged.
   */
  public seek(time: number): this {
    this._assertLive();
    finite(time, 'seek time', 0, this.definition.duration);
    const analytic = this.definition.analytic;

    if (
      !analytic &&
      !this.definition.document.timeline.every(
        ({ layer }) => layer.type === 'particles' || layer.type === 'ring' || this._replayable(layer),
      )
    ) {
      throw new Error('Visual effect layers that share or cannot replay their state cannot seek.');
    }

    if (this._outcome !== undefined) {
      throw new Error('Replay a settled visual effect before seeking.');
    }

    // Seeking rebuilds a playing timeline; a stopped instance would start emitting again.
    if (this._state === 'draining' || (this._state === 'paused' && this._pausedState === 'draining')) {
      throw new Error('Replay a draining visual effect before seeking.');
    }

    const frames = Math.floor(time * 60 + 1e-6);
    const checkpoint = analytic ? undefined : this._checkpointFor(time, frames);

    const run = this._run;
    this._device ??= [...this._layers.values()].map(active => active.runtime.device).find(device => device != null) ?? undefined;
    this._disposeLayers();

    if (!this._isCurrent(run)) {
      return this;
    }

    this._next = 0;
    this._time = analytic ? time : 0;
    this._pending = 0;
    this._nextCue = this._cues.filter(cue => cue.at <= time).length;
    const paused = this._state === 'paused';
    this._state = 'playing';

    if (analytic) {
      this._advance(0);
    } else {
      this._seeking = true;

      try {
        this._replay(time, frames, checkpoint, run);
      } catch (error) {
        if (this._isCurrent(run)) {
          this._settle({ status: 'failed', error });
        }
      } finally {
        this._seeking = false;
      }
    }

    if (paused && this.outcome === undefined) {
      this._state = 'paused';
    }

    return this;
  }

  /** Follow ordinary nodes and skeletal sockets through their existing world transforms. */
  public attachTo(target: SceneNode, options: EffectAttachmentOptions = {}): this {
    this._assertLive();

    if (target.destroyed || target === this) {
      throw new Error('An effect attachment must be a live independent node.');
    }

    for (let parent = target.parent; parent !== null; parent = parent.parent) {
      if (parent === this) {
        throw new Error('An effect cannot follow its own descendant.');
      }
    }

    this._attachment = target;
    this._attachmentOptions = { ...options };

    return this;
  }

  /** Preserve the last sampled transform while output continues independently. */
  public detachAttachment(): this {
    this._attachment = null;

    return this;
  }

  /** Standalone/manual update; a registered VisualEffectSystem calls this once per frame. */
  public update(delta: number): this {
    finite(delta, 'delta', 0, 86400);

    if (this._outcome !== undefined || this._state === 'paused' || this.destroyed || this._updating) {
      return this;
    }

    this._updating = true;
    const run = this._run;

    try {
      this._syncAttachment();

      if (!this._isCurrent(run)) {
        return this;
      }

      this._pending = finite(this._pending + delta * this._rate, 'pending effect time', 0, 86400);
      this._consume(run, this._maxSteps);
    } catch (error) {
      if (this._isCurrent(run)) {
        this._settle({ status: 'failed', error });
      }
    } finally {
      this._updating = false;
    }

    return this;
  }

  public override destroy(): void {
    if (this.destroyed || this._destroying) {
      return;
    }

    this._destroying = true;
    this.cancel();
    this._onReplay = undefined;
    this._onSettled = undefined;
    this._beforeReplay = undefined;
    this._attachment = null;
    this._releaseCheckpoints();
    this.onCue.destroy();
    this._attachmentMatrix.destroy();
    this._parentInverse.destroy();
    super.destroy();
  }

  private get _cues(): readonly EffectCue[] {
    return this.definition.document.cues ?? [];
  }

  /** @internal - scheduling ownership, separate from scene/node ownership. */
  public _bindOwner(onReplay: () => void, onSettled: () => void, beforeReplay: () => void): void {
    this._onReplay = onReplay;
    this._onSettled = onSettled;
    this._beforeReplay = beforeReplay;
  }

  private _newRun(): void {
    this._run++;
    this._state = 'playing';
    this._pausedState = 'playing';
    this._outcome = undefined;
    this._time = 0;
    this._pending = 0;
    this._next = 0;
    this._nextCue = 0;
    this._finished = new Promise(resolve => {
      this._resolve = resolve;
    });
  }

  private _replayable(layer: EffectTimelineEntry['layer']): boolean {
    const type = this.definition._layerType(layer.type) as
      | EffectLayerType<Exclude<typeof layer, { type: 'particles' | 'ring' }>>
      | undefined;

    return type?.analytic === true || type?.replayable?.(layer as Exclude<typeof layer, { type: 'particles' | 'ring' }>) === true;
  }

  private _releaseCheckpoints(): void {
    for (const checkpoint of this._checkpoints.splice(0)) {
      releaseLayers(checkpoint.layers);
    }
  }

  private _activate(entry: EffectTimelineEntry): void {
    const run = this._run;
    const layer = entry.layer;

    if (layer.type === 'particles' && layer.texture !== undefined && !this._textures.has(layer.texture)) {
      throw new EffectFormatError(`timeline.${entry.id}.texture`, 'prepare the borrowed texture resource before playback');
    }

    const dependencies = new Map<string, EffectLayerRuntime>();

    for (const id of entry.dependencies ?? []) {
      const dependency = this._dependencies.get(id);

      if (dependency === undefined) {
        throw new EffectFormatError(`timeline.${entry.id}.dependencies`, `dependency ${id} is not active`);
      }

      dependencies.set(id, dependency);
    }

    const context = {
      seed: seedFor(this.seed, entry.id),
      textures: this._textures,
      dependencies,
      resources: this._externals,
      ...(this._device === undefined ? {} : { device: this._device }),
    };
    let runtime: EffectLayerRuntime;

    if (layer.type === 'particles') {
      runtime = new ParticleEffectRuntime(layer, context);
    } else if (layer.type === 'ring') {
      runtime = new RingEffectRuntime(layer);
    } else {
      const type = this.definition._layerType(layer.type);

      if (type === undefined) {
        throw new EffectFormatError(`timeline.${entry.id}.type`, 'custom type is unavailable');
      }

      // Registration keys each type by its layer type name, so the layer matches its runtime.
      runtime = (type as EffectLayerType<typeof layer>).instantiate(layer, context);
    }

    if (!this._isCurrent(run)) {
      runtime.destroy();

      return;
    }

    const active: ActiveLayer = {
      entry,
      runtime,
      tracks: (entry.tracks ?? []).map(track => ({ property: track.property, curve: new Curve(track.keys) })),
      revision: -1,
    };
    this._layers.set(entry.id, active);
    this._dependencies.set(entry.id, runtime);
    runtime.node.name = entry.id;
    runtime.node.zIndex = entry.renderOrder ?? 0;
    runtime.node.setPosition(entry.position?.x ?? 0, entry.position?.y ?? 0);
    this.addChild(runtime.node);

    if (!this._applyParameters(active, Math.max(0, this._time - entry.at), run)) {
      return;
    }

    runtime.advance(
      0,
      Math.max(0, this._time - entry.at),
      this._time < entry.at + (entry.duration === 'continuous' ? Infinity : entry.duration),
    );
  }

  private _advance(delta: number): void {
    const run = this._run;
    const from = this._time;
    const to = from + delta;
    const timeline = this.definition.document.timeline;

    while (this._state === 'playing') {
      const next = timeline[this._next];

      if (next === undefined || next.at > to + 1e-12) {
        break;
      }

      this._next++;
      this._activate(next);

      if (!this._isCurrent(run)) {
        return;
      }
    }

    if (!this._dispatchCues(to, run)) {
      return;
    }

    const revision = this._parameters.revision;

    for (const active of this._layers.values()) {
      const complete = active.runtime.complete;

      if (!this._isCurrent(run)) {
        return;
      }

      if (complete) {
        continue;
      }

      const { entry, runtime } = active;
      const start = Math.max(from, entry.at);
      const end = entry.at + (entry.duration === 'continuous' ? Infinity : entry.duration);
      const emitting = this._state === 'playing' || (this._state === 'paused' && this._pausedState === 'playing');

      if (!this._applyParameters(active, Math.max(0, Math.min(to, end) - entry.at), run, revision)) {
        return;
      }

      if (emitting && start < end) {
        runtime.advance(Math.max(0, Math.min(to, end) - start), Math.max(0, Math.min(to, end) - entry.at), true);

        if (!this._isCurrent(run)) {
          return;
        }
      }

      if (!emitting || to + 1e-12 >= end) {
        runtime.advance(Math.max(0, to - Math.max(start, emitting ? end : start)), Math.max(0, to - entry.at), false);

        if (!this._isCurrent(run)) {
          return;
        }
      }
    }

    this._time = to;
    this._completeIfDrained();
  }

  private _consume(run: number, limit: number): void {
    this._advance(0);
    let steps = 0;

    while (this._pending > 1e-12 && this._isCurrent(run) && steps++ < limit) {
      const step = this._stepSize();
      this._pending = Math.max(0, this._pending - step);
      this._advance(step);
    }

    if (this._isCurrent(run) && this._state === 'playing' && this._next === 0 && this.definition.document.loop) {
      this._advance(0);
    }
  }

  private _checkpointFor(time: number, frames: number): EffectCheckpoint | undefined {
    const transform = this.getWorldTransform();
    const key = [this._parameters.revision, transform.a, transform.b, transform.c, transform.d, transform.x, transform.y].join(',');
    let checkpoint: EffectCheckpoint | undefined;

    if (key !== this._checkpointKey) {
      this._checkpointKey = key;
      this._releaseCheckpoints();
    }

    for (const candidate of this._checkpoints) {
      if (candidate.frame <= frames && candidate.frame > (checkpoint?.frame ?? -1)) {
        checkpoint = candidate;
      }
    }

    const steps = frames - (checkpoint?.frame ?? 0) + (time - frames / 60 > 1e-9 ? 1 : 0);

    if (steps > this._maxSeekSteps) {
      throw new RangeError(`Seeking needs ${steps} replay updates; maxSeekSteps is ${this._maxSeekSteps}.`);
    }

    return checkpoint;
  }

  /** Repeats update's arithmetic for 1/60-second frames so a replay matches straight playback bit for bit. */
  private _replay(time: number, frames: number, checkpoint: EffectCheckpoint | undefined, run: number): void {
    let frame = 0;

    if (checkpoint !== undefined) {
      frame = checkpoint.frame;
      this._time = checkpoint.time;
      this._pending = checkpoint.pending;

      for (const entry of this.definition.document.timeline.slice(0, checkpoint.next)) {
        this._next++;
        this._activate(entry);

        if (!this._isCurrent(run)) {
          return;
        }
      }

      for (const [id, state] of checkpoint.layers) {
        const runtime = this._layers.get(id)?.runtime;

        if (runtime instanceof ParticleEffectRuntime) {
          runtime._restore(state as ParticleLayerCheckpoint);
        } else {
          runtime?.restore?.(state as EffectLayerCheckpoint);
        }
      }
    }

    const interval = this._checkpointInterval;
    const cycle = this._cycle;
    let mark = (Math.floor(frame / 60 / interval + 1e-9) + 1) * interval;

    while (frame < frames && this._isCurrent(run)) {
      this._pending += 1 / 60;
      this._consume(run, Infinity);
      frame++;

      if (interval > 0 && frame / 60 + 1e-9 >= mark && this._isCurrent(run) && this._cycle === cycle) {
        this._capture(frame);
        mark = (Math.floor(frame / 60 / interval + 1e-9) + 1) * interval;
      }
    }

    if (time - frames / 60 > 1e-9 && this._isCurrent(run)) {
      this._pending += time - frames / 60;
      this._consume(run, Infinity);
    }
  }

  private _capture(frame: number): void {
    const layers = new Map<string, ParticleLayerCheckpoint | EffectLayerCheckpoint>();

    if (this._checkpoints.some(checkpoint => checkpoint.frame === frame)) {
      return;
    }

    for (const [id, active] of this._layers) {
      const runtime = active.runtime;
      const stateful = runtime instanceof ParticleEffectRuntime || runtime.capture !== undefined;
      const state = runtime instanceof ParticleEffectRuntime ? runtime._capture() : runtime.capture?.();

      if (stateful && state === undefined) {
        releaseLayers(layers);

        return;
      }

      if (state !== undefined) {
        layers.set(id, state);
      }
    }

    this._checkpoints.push({ frame, time: this._time, pending: this._pending, next: this._next, layers });
    this._checkpoints.sort((a, b) => a.frame - b.frame);

    if (this._checkpoints.length > this._maxCheckpoints) {
      // Drop the checkpoint closest to its predecessor, so the kept ones stay spread over time.
      const frames = this._checkpoints.map(checkpoint => checkpoint.frame);
      let closest = 1;

      for (let index = 2; index < frames.length; index++) {
        if ((frames[index] ?? 0) - (frames[index - 1] ?? 0) < (frames[closest] ?? 0) - (frames[closest - 1] ?? 0)) {
          closest = index;
        }
      }

      releaseLayers(this._checkpoints.splice(closest, 1)[0]?.layers);
    }
  }

  private _dispatchCues(to: number, run: number): boolean {
    if (this._seeking) {
      return true;
    }

    for (
      let cue = this._cues[this._nextCue];
      this._state === 'playing' && cue !== undefined && cue.at <= to + 1e-12;
      cue = this._cues[this._nextCue]
    ) {
      this._nextCue++;
      this.onCue.dispatch(cue.id, this._cycle);

      if (!this._isCurrent(run)) {
        return false;
      }
    }

    return true;
  }

  private _stepSize(): number {
    let step = Math.min(this._pending, 1 / 60);

    if (this._state !== 'playing') {
      return step;
    }

    for (const entry of this.definition.document.timeline) {
      if (entry.at > this._time + 1e-12) {
        step = Math.min(step, entry.at - this._time);

        break;
      }

      if (entry.duration !== 'continuous') {
        const remaining = entry.at + entry.duration - this._time;

        if (remaining > 1e-12) {
          step = Math.min(step, remaining);
        }
      }
    }

    return step;
  }

  private _applyParameters(active: ActiveLayer, elapsed: number, run: number, revision = this._parameters.revision): boolean {
    if (active.revision !== revision) {
      active.revision = revision;

      for (const binding of active.entry.bindings ?? []) {
        const parameter = this._parameters.get(binding.parameter);
        const value = typeof parameter === 'number' ? parameter * (binding.scale ?? 1) + (binding.offset ?? 0) : parameter;
        active.runtime.set(binding.property, value);

        if (!this._isCurrent(run)) {
          return false;
        }
      }
    }

    for (const track of active.tracks) {
      active.runtime.set(
        track.property,
        track.curve.evaluate(elapsed / (active.entry.duration === 'continuous' ? Infinity : active.entry.duration)),
      );

      if (!this._isCurrent(run)) {
        return false;
      }
    }

    return true;
  }

  private _completeIfDrained(): void {
    const run = this._run;

    if (this._next < this.definition.document.timeline.length) {
      return;
    }

    for (const active of this._layers.values()) {
      const complete = active.runtime.complete;

      if (!this._isCurrent(run) || !complete) {
        return;
      }
    }

    if (this._state === 'playing' && this.definition.document.loop) {
      this._disposeLayers();

      if (!this._isCurrent(run)) {
        return;
      }

      this._cycle++;
      this._time = 0;
      this._next = 0;
      this._nextCue = 0;

      return;
    }

    this._settle({ status: 'completed', value: undefined });
  }

  private _takeLayers(): ActiveLayer[] {
    const layers = [...this._layers.values()];
    this._layers.clear();
    this._dependencies.clear();

    return layers;
  }

  private _disposeLayers(layers = this._takeLayers()): void {
    const errors: unknown[] = [];

    for (const active of layers) {
      try {
        this.removeChild(active.runtime.node);
      } catch (error) {
        errors.push(error);
      }

      try {
        active.runtime.destroy();
      } catch (error) {
        errors.push(error);
      }
    }

    if (errors.length > 0) {
      throw new AggregateError(errors, 'Visual effect resource teardown failed.');
    }
  }

  private _settle(outcome: CompletionOutcome): void {
    if (this._outcome !== undefined) {
      return;
    }

    const run = this._run;
    const resolve = this._resolve;
    let result = outcome;
    this._outcome = outcome;
    this._state = outcome.status;
    this._pending = 0;
    // Removing the native node can synchronously replay through Component hooks.
    // Retire this run's ownership before that callback can create a new run.
    const layers = this._takeLayers();
    const errors: unknown[] = [];

    try {
      this._onSettled?.();
    } catch (error) {
      errors.push(error);
    }

    try {
      this._disposeLayers(layers);
    } catch (error) {
      errors.push(error);
    }

    if (errors.length > 0) {
      if (outcome.status === 'failed') {
        errors.unshift(outcome.error);
      }

      result = { status: 'failed', error: new AggregateError(errors, 'Visual effect settlement failed.') };
    }

    if (this._run === run) {
      this._outcome = result;
      this._state = result.status;
    }

    resolve(result);
  }

  private _syncAttachment(): void {
    const target = this._attachment;

    if (target === null) {
      return;
    }

    if (target.destroyed) {
      this._attachment = null;

      if (this._attachmentOptions.onDestroyed === 'cancel') {
        this.cancel();
      } else {
        this.stop();
      }

      return;
    }

    const source = target.getWorldTransform();
    const matrix = this._attachmentMatrix.copy(source);
    const inheritRotation = this._attachmentOptions.inheritRotation !== false;
    const inheritScale = this._attachmentOptions.inheritScale !== false;

    if (!inheritRotation || !inheritScale) {
      const sx = Math.hypot(source.a, source.c);
      const sy = sx === 0 ? Math.hypot(source.b, source.d) : (source.a * source.d - source.b * source.c) / sx;
      const angle = inheritRotation ? Math.atan2(-source.c, source.a) : 0;
      matrix.a = Math.cos(angle) * (inheritScale ? sx : 1);
      matrix.b = Math.sin(angle) * (inheritScale ? sy : 1);
      matrix.c = -Math.sin(angle) * (inheritScale ? sx : 1);
      matrix.d = Math.cos(angle) * (inheritScale ? sy : 1);
    }

    matrix.x = source.x + this._offsetX * source.a + this._offsetY * source.b;
    matrix.y = source.y + this._offsetX * source.c + this._offsetY * source.d;
    const angle = (this._baseRotation * Math.PI) / 180;
    const a = matrix.a;
    const b = matrix.b;
    const c = matrix.c;
    const d = matrix.d;
    matrix.a = this._baseScale * (a * Math.cos(angle) - b * Math.sin(angle));
    matrix.b = this._baseScale * (a * Math.sin(angle) + b * Math.cos(angle));
    matrix.c = this._baseScale * (c * Math.cos(angle) - d * Math.sin(angle));
    matrix.d = this._baseScale * (c * Math.sin(angle) + d * Math.cos(angle));

    if (this.parent !== null) {
      const parent = this.parent.getWorldTransform();

      if (Math.abs(parent.a * parent.d - parent.b * parent.c) < 1e-12) {
        throw new Error('An effect cannot follow an attachment through a singular parent transform.');
      }

      matrix.combine(parent.getInverse(this._parentInverse));
    }

    // Rotation zero with native scale/skew setters represents the full affine basis,
    // including shear from nonuniformly scaled attachment ancestors.
    this.setPosition(matrix.x, matrix.y).setRotation(0).setScale(matrix.a, matrix.d);
    this.setShear((Math.atan(matrix.c) * 180) / Math.PI, (Math.atan(matrix.b) * 180) / Math.PI);
  }

  private _isCurrent(run: number): boolean {
    return this._run === run && this._outcome === undefined && !this.destroyed;
  }

  private _assertLive(): void {
    if (this.destroyed || this._destroying) {
      throw new Error('A destroyed visual effect instance cannot be reused.');
    }
  }
}
