import type { CompletionOutcome } from '#core/Completion';
import type { Signal } from '#core/Signal';
import type { QuaternionLike } from '#math/Quaternion';
import type { Vector3Like } from '#math/Vector3';
import { Node3D } from '#rendering/3d/Node3D';
import type { RenderBackend } from '#rendering/RenderBackend';
import type { Texture } from '#rendering/texture/Texture';
import type { EffectParameterDeclarations, EffectParameterValues } from '#vfx/composition/effectDefinition';
import { borrowedEffectResources } from '#vfx/composition/effectDefinitionData';
import { EffectFormatError } from '#vfx/composition/EffectFormatError';
import {
  EffectPlayback,
  type EffectPlaybackLayerContext,
  type EffectPlaybackOptions,
  type VisualEffectState,
} from '#vfx/composition/EffectPlayback';

import type { EffectTimelineEntry3D } from './effectDefinition3D';
import type { EffectLayerRuntime3D } from './EffectLayerType3D';
import { type EffectAttachmentOptions3D, type EffectAttachmentTarget3D, SpatialEffectAttachment } from './SpatialEffectAttachment';
import type { VisualEffect3D } from './VisualEffect3D';

export type { EffectAttachmentOptions3D, EffectAttachmentSource3D, EffectAttachmentTarget3D } from './SpatialEffectAttachment';

/** Positions a spatial effect or attaches it to a target, with resources supplied for that playback. */
export interface VisualEffectPlayOptions3D<
  D extends EffectParameterDeclarations = EffectParameterDeclarations,
> extends EffectPlaybackOptions<D> {
  readonly position?: Vector3Like;
  readonly scale?: number | Vector3Like;
  readonly rotation?: QuaternionLike;
  readonly attachment?: EffectAttachmentTarget3D;
  readonly attachmentOptions?: EffectAttachmentOptions3D;
  readonly resources?: Readonly<Record<string, object>>;
}

/** Native spatial hierarchy and explicit transforms, sharing the existing effect playback state machine. */
export class VisualEffectInstance3D<D extends EffectParameterDeclarations = EffectParameterDeclarations> extends Node3D {
  public readonly definition: VisualEffect3D<D>;
  private readonly _playback: EffectPlayback<D, EffectTimelineEntry3D, Node3D>;
  private readonly _textures: ReadonlyMap<string, Texture>;
  private readonly _externals: Map<string, object>;
  private readonly _attachment: SpatialEffectAttachment;
  private _destroyingEffect = false;

  public constructor(definition: VisualEffect3D<D>, options: VisualEffectPlayOptions3D<D> = {}) {
    super(definition.id);

    if ((definition as { readonly dimension?: string }).dimension !== '3d') {
      throw new TypeError('VisualEffectInstance3D requires an explicitly spatial effect definition.');
    }

    this.definition = definition;
    this._textures = definition._resources();
    this._externals = borrowedEffectResources(definition.document.resources, options.resources);

    if (options.position !== undefined) {
      this.position.copy(options.position);
    }

    if (options.scale !== undefined) {
      if (typeof options.scale === 'number') {
        this.setScale(options.scale);
      } else {
        this.scale.copy(options.scale);
      }
    }

    if (options.rotation !== undefined) {
      this.rotation.copy(options.rotation).normalize();
    }

    this._attachment = new SpatialEffectAttachment(this);
    this._playback = new EffectPlayback<D, EffectTimelineEntry3D, Node3D>(
      {
        definition,
        isDestroyed: () => this.destroyed,
        instantiate: (entry, context) => this._instantiate(entry, context),
        mount: (node, entry) => {
          node.name = entry.id;
          node.setPosition(entry.position?.x ?? 0, entry.position?.y ?? 0, entry.position?.z ?? 0);
          this.addChild(node);
        },
        unmount: node => {
          this.removeChild(node);
        },
        syncAttachment: () => {
          const policy = this._attachment.sync();

          if (policy === 'cancel') {
            this.cancel();
          } else if (policy === 'drain') {
            this.stop();
          }
        },
        checkpointKey: () => this.getWorldMatrix().elements.join(','),
        analytic: entry => definition._layerType(entry.layer.type)?.analytic === true,
        replayable: entry => {
          const type = definition._layerType(entry.layer.type);

          return type?.analytic === true || type?.replayable?.(entry.layer) === true;
        },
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

  /** Timeline cues keep their timing independently of visual particle allocation or overflow. */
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

  /** @internal */
  public get _runId(): number {
    return this._playback._runId;
  }

  /** Borrow an active native node; its lifetime remains owned by this instance. */
  public layer(id: string): Node3D | undefined {
    return this._playback.layer(id);
  }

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

  /** Stop new emission; live particles drain under the population's conservative completion bound. */
  public stop(): this {
    this._playback.stop();

    return this;
  }

  public cancel(): void {
    this._playback.cancel();
  }

  public replay(): this {
    this._playback.replay();

    return this;
  }

  /** Stateful layers must declare replay support; device-only populations without restore support reject seeking. */
  public seek(time: number): this {
    this._playback.seek(time);

    return this;
  }

  /** Route a named input only to active layers, without advancing the timeline or dispatching cues. */
  public trigger(event: string): number {
    return this._playback.trigger(event);
  }

  /** Follow an independent node or a borrowed live socket provider. No skeletal runtime is created. */
  public attachTo(target: EffectAttachmentTarget3D, options: EffectAttachmentOptions3D = {}): this {
    this._assertLive();
    this._attachment.attach(target, options);

    return this;
  }

  public detachAttachment(): this {
    this._attachment.detach();

    return this;
  }

  public update(delta: number): this {
    this._playback.update(delta);

    return this;
  }

  public override destroy(): void {
    if (this.destroyed || this._destroyingEffect) {
      return;
    }

    this._destroyingEffect = true;

    try {
      this._playback.destroy();
    } finally {
      this._attachment.detach();
      this._externals.clear();
      super.destroy();
    }
  }

  /** @internal - scheduling ownership stays separate from spatial scene ownership. */
  public _bindOwner(onReplay: () => void, onSettled: () => void, beforeReplay: () => void): void {
    this._playback._bindOwner(onReplay, onSettled, beforeReplay);
  }

  private _instantiate(entry: EffectTimelineEntry3D, context: EffectPlaybackLayerContext<Node3D>): EffectLayerRuntime3D {
    const type = this.definition._layerType(entry.layer.type);

    if (type === undefined) {
      throw new EffectFormatError(`timeline.${entry.id}.type`, 'spatial layer type is unavailable');
    }

    const runtime = type.instantiate(entry.layer, { ...context, textures: this._textures, resources: this._externals });

    if (!(runtime.node instanceof Node3D)) {
      runtime.destroy();

      throw new TypeError('A spatial effect layer must return a native Node3D.');
    }

    return runtime;
  }

  private _assertLive(): void {
    if (this.destroyed || this._destroyingEffect) {
      throw new Error('A destroyed spatial visual effect cannot be reused.');
    }
  }
}
