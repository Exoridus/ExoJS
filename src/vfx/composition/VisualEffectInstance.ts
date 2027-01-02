/// <reference types="@webgpu/types" />

import type { CompletionOutcome } from '#core/Completion';
import type { SceneNode } from '#core/SceneNode';
import type { Signal } from '#core/Signal';
import { Matrix } from '#math/Matrix';
import { Container } from '#rendering/Container';
import type { RenderBackend } from '#rendering/RenderBackend';
import type { RenderNode } from '#rendering/RenderNode';
import type { Texture } from '#rendering/texture/Texture';

import type { EffectParameterDeclarations, EffectParameterValues, EffectTimelineEntry } from './effectDefinition';
import { borrowedEffectResources } from './effectDefinitionData';
import { EffectFormatError } from './EffectFormatError';
import type { EffectLayerRuntime, EffectLayerType } from './EffectLayerType';
import { EffectPlayback, type EffectPlaybackLayerContext, type VisualEffectState } from './EffectPlayback';
import { ParticleEffectRuntime } from './ParticleEffectRuntime';
import { RingEffectRuntime } from './RingEffectRuntime';
import type { VisualEffect } from './VisualEffect';

export type { VisualEffectState } from './EffectPlayback';

/** An ordinary SceneNode, including a BoneSocket, may be an effect attachment. */
export interface EffectAttachmentOptions {
  readonly inheritRotation?: boolean;
  readonly inheritScale?: boolean;
  /** Destroying the target stops new emission and leaves existing output at its last transform. */
  readonly onDestroyed?: 'drain' | 'cancel';
}

/** Sets the transform, playback rate, seed and parameter overrides for one effect instance. */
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

const finite = (value: number, name: string, min = -1e9, max = 1e9): number => {
  if (!Number.isFinite(value) || value < min || value > max) {
    throw new RangeError(`${name} must be finite and in [${min}, ${max}].`);
  }

  return value;
};

/** Independent 2D playback, sharing scheduling and checkpoints with native spatial effects. */
export class VisualEffectInstance<D extends EffectParameterDeclarations = EffectParameterDeclarations> extends Container {
  public readonly definition: VisualEffect<D>;
  private readonly _playback: EffectPlayback<D, EffectTimelineEntry, RenderNode>;
  private readonly _textures: ReadonlyMap<string, Texture>;
  private readonly _externals: Map<string, object>;
  private readonly _attachmentMatrix = new Matrix();
  private readonly _parentInverse = new Matrix();
  private _attachment: SceneNode | null = null;
  private _attachmentOptions: EffectAttachmentOptions = {};
  private _offsetX = 0;
  private _offsetY = 0;
  private _baseScale = 1;
  private _baseRotation = 0;
  private _destroying = false;

  public constructor(definition: VisualEffect<D>, options: VisualEffectPlayOptions<D> = {}) {
    super();

    if ((definition as { readonly dimension?: string }).dimension !== '2d') {
      throw new TypeError('VisualEffectInstance requires an explicitly two-dimensional effect definition.');
    }

    this.definition = definition;
    this.name = definition.id;
    this._textures = definition._resources();
    this._externals = borrowedEffectResources(definition.document.resources, options.resources);
    this._offsetX = finite(options.position?.x ?? 0, 'position.x');
    this._offsetY = finite(options.position?.y ?? 0, 'position.y');
    this._baseScale = finite(options.scale ?? 1, 'scale', 0, 1e6);
    this._baseRotation = finite(options.rotation ?? 0, 'rotation');
    this.setPosition(this._offsetX, this._offsetY).setScale(this._baseScale).setRotation(this._baseRotation);
    this._playback = new EffectPlayback<D, EffectTimelineEntry, RenderNode>(
      {
        definition,
        isDestroyed: () => this.destroyed,
        instantiate: (entry, context) => this._instantiate(entry, context),
        mount: (node, entry) => {
          node.name = entry.id;
          node.zIndex = entry.renderOrder ?? 0;
          node.setPosition(entry.position?.x ?? 0, entry.position?.y ?? 0);
          this.addChild(node);
        },
        unmount: node => {
          this.removeChild(node);
        },
        syncAttachment: () => this._syncAttachment(),
        checkpointKey: () => {
          const transform = this.getWorldTransform();

          return [transform.a, transform.b, transform.c, transform.d, transform.x, transform.y].join(',');
        },
        analytic: entry => this._analytic(entry),
        replayable: entry => this._replayable(entry),
      },
      options,
    );

    if (options.attachment !== undefined) {
      this.attachTo(options.attachment, options.attachmentOptions);
    }
  }

  public get parameters(): EffectParameterValues<D> {
    return this._playback.parameters;
  }

  public get seed(): number {
    return this._playback.seed;
  }

  /** A cue is dispatched once per cycle; seeking never dispatches cues. */
  public get onCue(): Signal<[id: string, cycle: number]> {
    return this._playback.onCue;
  }

  public get state(): VisualEffectState {
    return this._playback.state;
  }

  public get outcome(): CompletionOutcome | undefined {
    return this._playback.outcome;
  }

  public get finished(): Promise<CompletionOutcome> {
    return this._playback.finished;
  }

  public get elapsed(): number {
    return this._playback.elapsed;
  }

  public get pendingTime(): number {
    return this._playback.pendingTime;
  }

  public get cycle(): number {
    return this._playback.cycle;
  }

  public get playbackRate(): number {
    return this._playback.playbackRate;
  }

  public set playbackRate(value: number) {
    this._playback.playbackRate = value;
  }

  /** @internal - a replay must not tick in an already captured system dispatch. */
  public get _runId(): number {
    return this._playback._runId;
  }

  /** Borrow a live native node for inspection; its lifetime remains the instance's. */
  public layer(id: string): RenderNode | undefined {
    return this._playback.layer(id);
  }

  /** Run active layers' GPU field work before their consumers render. */
  public execute(backend: RenderBackend): void {
    this._playback.execute(backend);
  }

  public setParameters(values: Partial<EffectParameterValues<D>>): this {
    this._playback.setParameters(values);

    return this;
  }

  public pause(): this {
    this._playback.pause();

    return this;
  }

  public resume(): this {
    this._playback.resume();

    return this;
  }

  /** Stop new emission and scheduled layers; existing output drains naturally. */
  public stop(): this {
    this._playback.stop();

    return this;
  }

  /** Immediate cancellation releases owned resources and settles, without a rejected promise. */
  public cancel(): void {
    this._playback.cancel();
  }

  /** Fresh native resources, identical seed and current parameters, independent completion. */
  public replay(): this {
    this._playback.replay();

    return this;
  }

  /** Reconstruct at `time` through analytic evaluation or bounded fixed-step replay, without cues. */
  public seek(time: number): this {
    this._playback.seek(time);

    return this;
  }

  /** Route a named input to active layers without moving the timeline. Returns the number that handled it. */
  public trigger(event: string): number {
    return this._playback.trigger(event);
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
    this._playback.update(delta);

    return this;
  }

  public override destroy(): void {
    if (this.destroyed || this._destroying) {
      return;
    }

    this._destroying = true;

    try {
      this._playback.destroy();
    } finally {
      this._attachment = null;
      this._externals.clear();
      this._attachmentMatrix.destroy();
      this._parentInverse.destroy();
      super.destroy();
    }
  }

  /** @internal - scheduling ownership, separate from scene/node ownership. */
  public _bindOwner(onReplay: () => void, onSettled: () => void, beforeReplay: () => void): void {
    this._playback._bindOwner(onReplay, onSettled, beforeReplay);
  }

  private _instantiate(entry: EffectTimelineEntry, context: EffectPlaybackLayerContext<RenderNode>): EffectLayerRuntime {
    const layer = entry.layer;

    if (layer.type === 'particles' && layer.texture !== undefined && !this._textures.has(layer.texture)) {
      throw new EffectFormatError(`timeline.${entry.id}.texture`, 'prepare the borrowed texture resource before playback');
    }

    const resources = { ...context, textures: this._textures, resources: this._externals };

    if (layer.type === 'particles') {
      return new ParticleEffectRuntime(layer, resources);
    }

    if (layer.type === 'ring') {
      return new RingEffectRuntime(layer);
    }

    const type = this.definition._layerType(layer.type);

    if (type === undefined) {
      throw new EffectFormatError(`timeline.${entry.id}.type`, 'custom type is unavailable');
    }

    return (type as EffectLayerType<typeof layer>).instantiate(layer, resources);
  }

  private _analytic(entry: EffectTimelineEntry): boolean {
    return entry.layer.type === 'ring' || this.definition._layerType(entry.layer.type)?.analytic === true;
  }

  private _replayable(entry: EffectTimelineEntry): boolean {
    const layer = entry.layer;

    if (layer.type === 'particles' || layer.type === 'ring') {
      return true;
    }

    const type = this.definition._layerType(layer.type) as EffectLayerType<typeof layer> | undefined;

    return type?.analytic === true || type?.replayable?.(layer) === true;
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

  private _assertLive(): void {
    if (this.destroyed || this._destroying) {
      throw new Error('A destroyed visual effect instance cannot be reused.');
    }
  }
}
