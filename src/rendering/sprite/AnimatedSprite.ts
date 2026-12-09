import type { AnimationSystem } from '#animation/AnimationSystem';
import type { UndeclaredName } from '#core/declaredNames';
import { Signal } from '#core/Signal';
import type { Stage } from '#core/Stage';
import { type Seconds, seconds } from '#core/units';
import { jsxConstruct } from '#jsx/jsxConstruct';
import type { JsxAdapterProps } from '#jsx/types';
import type { Rectangle } from '#math/Rectangle';
import type { RenderTexture } from '#rendering/texture/RenderTexture';
import type { Texture } from '#rendering/texture/Texture';

import { Sprite } from './Sprite';
import type { Spritesheet } from './Spritesheet';

/** Definition for a single animation clip registered on an {@link AnimatedSprite}. */
export interface AnimatedSpriteClipDefinition {
  readonly frames: readonly Rectangle[];
  readonly fps?: number;
  /**
   * How many full cycles (advancing through every frame once counts as one
   * cycle) the clip plays before stopping and dispatching `onComplete`.
   * `-1` (the default when omitted) loops indefinitely; `1` plays once; any
   * other positive integer plays exactly that many times. Use this to
   * preserve Aseprite's frame-tag `repeat` count (e.g. an attack that should
   * play exactly twice, not once or forever).
   */
  readonly repeat?: number;
  /**
   * Per-frame hold duration, indexed the same as `frames`. When provided it
   * is authoritative for playback timing and `fps` is ignored while
   * advancing frames (still accepted as a display-only average). Use this to
   * preserve uneven hold-frames - e.g. an Aseprite export where one frame
   * intentionally lingers longer than the rest.
   */
  readonly frameDurations?: readonly Seconds[];
  /**
   * Per-frame local translation in local (pre-scale) pixels, indexed the
   * same as `frames`, applied on top of the sprite's own position/origin.
   * Use this to keep frames anchored to a stable point when a source atlas
   * trims frames to different sizes (Aseprite's `spriteSourceSize`) - without
   * it, differently-trimmed frames would jitter around their own top-left.
   */
  readonly frameOffsets?: ReadonlyArray<{ readonly x: number; readonly y: number }>;
  /**
   * Original untrimmed canvas in local (pre-scale) logical pixels. Anchors use
   * this box, and frame changes preserve the sprite's scale so differently
   * cropped frames retain their authored proportions. Both dimensions must
   * be positive and finite.
   *
   * When omitted, clips with offsets infer a canvas from their frame extents;
   * other clips anchor to each frame. These legacy clips keep their rendered
   * width and height when the frame changes.
   */
  readonly sourceSize?: { readonly width: number; readonly height: number };
}

/** Per-call options passed to {@link AnimatedSprite.play}. */
export interface AnimatedSpritePlayOptions {
  /**
   * Override of the clip's {@link AnimatedSpriteClipDefinition.repeat} for the
   * playback run this call starts. Omitting it plays the clip with its own
   * `repeat` again - an override never carries from one run into the next.
   */
  repeat?: number;
  restart?: boolean;
}

interface NormalizedAnimatedSpriteClip {
  readonly frames: readonly Rectangle[];
  readonly frameDuration: Seconds;
  readonly frameDurations: readonly Seconds[] | null;
  readonly frameOffsets: ReadonlyArray<{ readonly x: number; readonly y: number }> | null;
  readonly repeat: number;
  /** Authored canvas, kept distinct so legacy clips do not acquire new metadata on serialization. */
  readonly sourceSize: { readonly width: number; readonly height: number } | null;
  /** Legacy offset-plus-frame extent, computed once when no authored canvas is available. */
  readonly inferredSourceSize: { readonly width: number; readonly height: number } | null;
}

const defaultClipFps = 12;

/** Sentinel {@link AnimatedSpriteClipDefinition.repeat}/{@link AnimatedSprite.repeat} value meaning "loop indefinitely"; also the default when `repeat` is omitted. */
const infiniteRepeat = -1;

/**
 * Throws if `repeat` is not `infiniteRepeat` (`-1`) or a positive integer.
 * Shared by {@link AnimatedSprite.addClip}, the {@link AnimatedSprite.repeat}
 * setter, and {@link AnimatedSprite.play}'s `options.repeat` so every entry
 * point rejects the same invalid values consistently.
 */
const assertValidRepeat = (context: string, repeat: number): void => {
  if (!Number.isInteger(repeat) || (repeat !== infiniteRepeat && repeat < 1)) {
    throw new Error(
      `AnimatedSprite ${context} has an invalid repeat value (${repeat}). Must be ${infiniteRepeat} (infinite) or a positive integer.`,
    );
  }
};

/**
 * A {@link Sprite} that advances through a sequence of texture-frame
 * {@link Rectangle}s over time to produce frame-based animation.
 *
 * Multiple named clips can be registered via {@link addClip} or the
 * constructor. Call {@link play} to start a clip. Playback then advances by
 * itself: a playing sprite attached to an {@link Application}'s scene tree
 * registers with that application's {@link AnimationSystem} and is ticked
 * once per frame, with no `update()` call of your own. A sprite that is never
 * attached to a tree - one drawn immediate-mode via `context.render(sprite)`,
 * say - has no owning application to reach, so drive it by calling
 * {@link update} with the frame delta in **seconds** yourself.
 *
 * The `onFrame` signal fires on every frame advance and `onComplete` fires
 * when a clip completes its final {@link AnimatedSpriteClipDefinition.repeat} cycle.
 *
 * Use {@link AnimatedSprite.fromSpritesheet} to create an instance directly
 * from a {@link Spritesheet}'s named animations.
 *
 * `Clips` names the clips the sprite was constructed with, so {@link play},
 * {@link currentClip} and the clip argument of {@link onFrame} and
 * {@link onComplete} carry the declared names. Clips added at runtime with
 * {@link addClip} are not among them, and the declared clips stay present:
 * {@link removeClip} rejects a declared name and {@link setClips} must define
 * every declared clip. {@link play} still validates at runtime.
 *
 * @example
 * ```ts
 * const hero = new AnimatedSprite(texture, { idle: { frames: idleFrames }, attack: { frames: attackFrames, repeat: 1 } });
 *
 * hero.play('attack');
 * hero.onComplete.add(clip => clip === 'attack' && hero.play('idle'));
 * ```
 */
export class AnimatedSprite<const Clips extends string = string> extends Sprite {
  private readonly _clips = new Map<string, NormalizedAnimatedSpriteClip>();
  private _currentClipName: Clips | null = null;
  private _currentFrameIndex = 0;
  private _hasAppliedFrame = false;
  private _playing = false;
  private _repeatOverride: number | null = null;
  private _elapsedFrameTime: Seconds = seconds(0);
  private _completedCycles = 0;
  /**
   * The {@link AnimationSystem} this sprite is currently registered with, or
   * `null` when it is not being ticked by one (not playing, not attached to a
   * tree, or destroyed). Kept as the single record of the registration so
   * {@link _syncSystemRegistration} can always undo exactly what it did, even
   * after the owning stage has already been swapped out.
   */
  private _system: AnimationSystem | null = null;
  private _availability: (() => boolean) | null = null;

  public readonly onComplete = new Signal<[clip: Clips]>();
  public readonly onFrame = new Signal<[clip: Clips, frame: number]>();

  /**
   * Constructs an animated sprite, or the subclass the element names, from JSX:
   * `<AnimatedSprite texture={sheet} clips={clips} />`. An element's instance
   * type comes from its class, so typed clip names in JSX come from a subclass
   * such as `class Hero extends AnimatedSprite<'idle' | 'run'>`.
   */
  public static override [jsxConstruct](
    props: JsxAdapterProps<{
      readonly texture?: Texture | RenderTexture | null;
      readonly clips?: Readonly<Record<string, AnimatedSpriteClipDefinition>>;
    }>,
  ): AnimatedSprite {
    return new this(props.texture ?? null, props.clips);
  }

  public constructor(texture: Texture | RenderTexture | null, clips?: Readonly<Record<Clips, AnimatedSpriteClipDefinition>>) {
    super(texture);

    if (clips) {
      this.setClips(clips);
    }
  }

  public get currentClip(): Clips | null {
    return this._currentClipName;
  }

  public get currentFrame(): number {
    return this._currentFrameIndex;
  }

  public get playing(): boolean {
    return this._playing;
  }

  /**
   * How many cycles the current clip plays before stopping. Returns the
   * override set via {@link play}'s `options.repeat` or this setter, otherwise
   * the clip's own `repeat` value (or `-1` if no clip is active). The override
   * belongs to the current playback run: the next {@link play} that starts a
   * run drops it unless that call supplies one of its own.
   */
  public get repeat(): number {
    if (this._repeatOverride !== null) {
      return this._repeatOverride;
    }

    if (!this._currentClipName) {
      return infiniteRepeat;
    }

    return this._clips.get(this._currentClipName)?.repeat ?? infiniteRepeat;
  }

  public set repeat(repeat: number) {
    assertValidRepeat('repeat', repeat);

    this._repeatOverride = repeat;
  }

  /**
   * Replace all registered clips with the provided map. Clears any previously registered clips first.
   * On a sprite typed with clip names, the map must define every declared clip.
   */
  public setClips(
    clips: Readonly<Record<Clips, AnimatedSpriteClipDefinition>> & Readonly<Record<string, AnimatedSpriteClipDefinition>>,
  ): this {
    this._clips.clear();

    for (const [name, clip] of Object.entries(clips)) {
      this.addClip(name, clip);
    }

    this._dropMissingCurrentClip();

    return this;
  }

  /** Register a named clip. Frame rectangles are cloned so the caller may mutate the originals. */
  public addClip(name: string, clip: AnimatedSpriteClipDefinition): this {
    if (name.trim().length === 0) {
      throw new Error('AnimatedSprite clip names must be non-empty strings.');
    }

    // Read the frames into a typed local first: `Array.isArray` narrows the
    // `readonly Rectangle[]` to `any[]` on whichever reference it tests, so the
    // runtime guard runs against the property while `.map` reads the typed local.
    const frames: readonly Rectangle[] = clip.frames;

    if (!Array.isArray(clip.frames) || frames.length === 0) {
      throw new Error(`AnimatedSprite clip "${name}" must define at least one frame.`);
    }

    const fps = clip.fps ?? defaultClipFps;

    if (!Number.isFinite(fps) || fps <= 0) {
      throw new Error(`AnimatedSprite clip "${name}" has an invalid fps value (${fps}).`);
    }

    const repeat = clip.repeat ?? infiniteRepeat;

    assertValidRepeat(`clip "${name}"`, repeat);

    let frameDurations: readonly Seconds[] | null = null;

    if (clip.frameDurations) {
      if (clip.frameDurations.length !== frames.length) {
        throw new Error(
          `AnimatedSprite clip "${name}" frameDurations length (${clip.frameDurations.length}) must match its frame count (${frames.length}).`,
        );
      }

      for (const duration of clip.frameDurations) {
        if (!Number.isFinite(duration) || duration <= 0) {
          throw new Error(`AnimatedSprite clip "${name}" has an invalid frameDurations value (${duration}).`);
        }
      }

      frameDurations = [...clip.frameDurations];
    }

    let frameOffsets: ReadonlyArray<{ readonly x: number; readonly y: number }> | null = null;

    if (clip.frameOffsets) {
      if (clip.frameOffsets.length !== frames.length) {
        throw new Error(
          `AnimatedSprite clip "${name}" frameOffsets length (${clip.frameOffsets.length}) must match its frame count (${frames.length}).`,
        );
      }

      for (const offset of clip.frameOffsets) {
        if (!Number.isFinite(offset.x) || !Number.isFinite(offset.y)) {
          throw new Error(`AnimatedSprite clip "${name}" has an invalid frameOffsets value (${JSON.stringify(offset)}).`);
        }
      }

      frameOffsets = clip.frameOffsets.map(offset => ({ x: offset.x, y: offset.y }));
    }

    let sourceSize: { width: number; height: number } | null = null;

    if (clip.sourceSize !== undefined) {
      const { width, height } = clip.sourceSize;

      if (!Number.isFinite(width) || width <= 0 || !Number.isFinite(height) || height <= 0) {
        throw new RangeError(`AnimatedSprite clip "${name}" sourceSize must have positive finite width and height.`);
      }

      sourceSize = { width, height };
    }

    let inferredSourceSize: { width: number; height: number } | null = null;

    if (sourceSize === null && frameOffsets !== null) {
      let width = 0;
      let height = 0;

      for (let i = 0; i < frames.length; i++) {
        // Both arrays are the same length (validated above).
        const frame = frames[i]!;
        const offset = frameOffsets[i]!;

        width = Math.max(width, offset.x + frame.width);
        height = Math.max(height, offset.y + frame.height);
      }

      inferredSourceSize = { width, height };
    }

    this._clips.set(name, {
      frames: frames.map(frame => frame.clone()),
      frameDuration: seconds(1 / fps),
      frameDurations,
      frameOffsets,
      repeat,
      sourceSize,
      inferredSourceSize,
    });

    return this;
  }

  /**
   * Returns the registered clips as serializable definitions (frames as
   * {@link Rectangle}s, `fps`, `repeat`, and `frameDurations`/`frameOffsets`/`sourceSize`
   * when the clip has them). Used by scene serialization to read back clip
   * state the normalized internal store no longer exposes directly.
   * @internal
   */
  public _getClipDefinitions(): Record<
    string,
    Required<Pick<AnimatedSpriteClipDefinition, 'frames' | 'repeat'>> & AnimatedSpriteClipDefinition
  > {
    const out: Record<string, Required<Pick<AnimatedSpriteClipDefinition, 'frames' | 'repeat'>> & AnimatedSpriteClipDefinition> = {};

    for (const [name, clip] of this._clips) {
      out[name] = {
        frames: clip.frames.map(frame => frame.clone()),
        fps: 1 / clip.frameDuration,
        repeat: clip.repeat,
        ...(clip.frameDurations ? { frameDurations: [...clip.frameDurations] } : {}),
        ...(clip.frameOffsets ? { frameOffsets: clip.frameOffsets.map(offset => ({ x: offset.x, y: offset.y })) } : {}),
        ...(clip.sourceSize ? { sourceSize: { ...clip.sourceSize } } : {}),
      };
    }

    return out;
  }

  /**
   * Remove a registered clip by name. Stops playback first if the clip is currently active.
   * On a sprite typed with clip names, a declared clip cannot be removed; see {@link UndeclaredName}.
   */
  public removeClip<const Name extends string>(name: UndeclaredName<Clips, Name>): this {
    const current: string | null = this._currentClipName;

    if (current === name) {
      this.stop();
    }

    this._clips.delete(name);
    this._dropMissingCurrentClip();

    return this;
  }

  /** Forget the active clip once it is no longer registered, so `currentClip` and `resume()` never refer to it. */
  private _dropMissingCurrentClip(): void {
    if (this._currentClipName === null || this._clips.has(this._currentClipName)) {
      return;
    }

    this._currentClipName = null;
    this._playing = false;
    this._elapsedFrameTime = seconds(0);
    this._syncSystemRegistration();
  }

  /**
   * Start playing the named clip. By default restarts from frame 0; pass
   * `{ restart: false }` to resume from the current frame if the same clip
   * is already active. Optionally overrides the clip's `repeat` setting.
   *
   * Safe to call before the sprite is attached to a scene tree (in a
   * constructor, ahead of `addChild`): the sprite simply has no owning
   * {@link AnimationSystem} to register with yet, and joins one the moment it
   * is attached.
   */
  public play(name: Clips, options: AnimatedSpritePlayOptions = {}): this {
    const clip = this._clips.get(name);

    if (!clip) {
      throw new Error(`AnimatedSprite clip "${name}" is not defined.`);
    }

    if (options.repeat !== undefined) {
      assertValidRepeat('play() options.repeat', options.repeat);
    }

    const isSameClip = this._currentClipName === name;
    const shouldRestart = options.restart ?? true;

    const restart = !isSameClip || shouldRestart;

    if (restart) {
      this._currentClipName = name;
      this._currentFrameIndex = 0;
      this._elapsedFrameTime = seconds(0);
      this._completedCycles = 0;
      // A new run starts from the clip's own repeat: an override left over from
      // the previous one would otherwise stop an indefinitely-looping clip after
      // the cycle count some earlier call asked for.
      this._repeatOverride = null;
    }

    if (options.repeat !== undefined) {
      this._repeatOverride = options.repeat;
    }

    this._playing = true;
    this._syncSystemRegistration();

    if (restart) {
      this._applyFrame(clip, 0);
      this.onFrame.dispatch(name, 0);
    }

    return this;
  }

  /** Stop playback and rewind the active clip to frame 0. */
  public stop(): this {
    const notify = this._playing || this._currentFrameIndex !== 0;

    this._playing = false;
    this._elapsedFrameTime = seconds(0);
    this._syncSystemRegistration();

    if (!this._currentClipName) {
      return this;
    }

    const clip = this._clips.get(this._currentClipName);

    if (clip && clip.frames.length > 0) {
      this._currentFrameIndex = 0;
      // Guarded non-empty above.
      this._applyFrame(clip, 0);

      if (notify) {
        this.onFrame.dispatch(this._currentClipName, 0);
      }
    }

    return this;
  }

  public pause(): this {
    this._playing = false;
    this._syncSystemRegistration();

    return this;
  }

  public resume(): this {
    if (this._currentClipName !== null) {
      this._playing = true;
      this._syncSystemRegistration();
    }

    return this;
  }

  /**
   * Bind playback time to an owner's availability: while `available` reports
   * `false`, {@link update} advances nothing, and {@link playing} keeps
   * reporting what was last requested. `null` unbinds.
   * @internal
   */
  public _setAvailability(available: (() => boolean) | null): void {
    this._availability = available;
  }

  /**
   * Whether `available` is the binding currently in force - so an owner can
   * tell whether the sprite is still its own to stop and unbind.
   * @internal
   */
  public _isBoundTo(available: () => boolean): boolean {
    return this._availability === available;
  }

  /**
   * Advance playback by `deltaSeconds` - seconds, the same unit as
   * {@link Tween.update}, and the unit a `Time` delta reports through
   * `delta.seconds`. Clip authoring stays in its own units:
   * {@link AnimatedSpriteClipDefinition.frameDurations} is still seconds
   * per frame and `fps` is still frames per second.
   *
   * Called automatically once per frame by the owning {@link AnimationSystem}
   * for a playing, attached sprite - call it yourself only for a sprite that
   * is not part of an application's scene tree, or to step playback manually.
   * Dispatches `onFrame` for each frame boundary crossed and `onComplete` when
   * the clip completes its final {@link AnimatedSpriteClipDefinition.repeat}
   * cycle. A handler that pauses, stops, plays another clip or destroys the sprite
   * ends the advance at that frame: the rest of `deltaSeconds` is not played,
   * and a later {@link resume} starts the paused frame's hold afresh.
   */
  public update(deltaSeconds: number): this {
    if (!this._playing || this._currentClipName === null || (this._availability !== null && !this._availability())) {
      return this;
    }

    const clip = this._clips.get(this._currentClipName);

    if (!clip) {
      return this;
    }

    if (deltaSeconds <= 0) {
      return this;
    }

    this._elapsedFrameTime = seconds(this._elapsedFrameTime + deltaSeconds);

    // The hold duration for the frame CURRENTLY displayed determines how long
    // it takes to advance past it. `frameDurations`, when present, overrides
    // the clip's uniform `frameDuration` per frame - re-read after every
    // index change below rather than cached once, since it depends on
    // `_currentFrameIndex`.
    let threshold = clip.frameDurations?.[this._currentFrameIndex] ?? clip.frameDuration;

    // Tolerance so an elapsed time that lands a rounding-error below a whole
    // multiple of the threshold (fractional seconds, unlike a millisecond
    // accumulator, do not sum exactly) still crosses it. Mirrors
    // FixedTimestep.advance's epsilon guard.
    while (this._elapsedFrameTime >= threshold - threshold * 1e-9) {
      this._elapsedFrameTime = seconds(Math.max(0, this._elapsedFrameTime - threshold));

      const nextFrame = this._currentFrameIndex + 1;

      if (nextFrame >= clip.frames.length) {
        // `repeat` is the single source of truth for whether playback wraps.
        // Infinite always wraps; a finite count wraps until it has completed
        // that many full cycles, then stops on the same path play-once used to.
        const activeRepeat = this._repeatOverride ?? clip.repeat;
        let shouldWrap: boolean;

        if (activeRepeat === infiniteRepeat) {
          shouldWrap = true;
        } else {
          this._completedCycles++;
          shouldWrap = this._completedCycles < activeRepeat;
        }

        if (shouldWrap) {
          this._currentFrameIndex = 0;
          // Normalized clips always hold at least one frame.
          this._applyFrame(clip, 0);
          this.onFrame.dispatch(this._currentClipName, 0);

          if (this._isInterrupted(clip)) {
            break;
          }

          threshold = clip.frameDurations?.[this._currentFrameIndex] ?? clip.frameDuration;
          continue;
        }

        this._currentFrameIndex = clip.frames.length - 1;
        // In-bounds: last frame index.
        this._applyFrame(clip, this._currentFrameIndex);
        this._playing = false;
        // Leave the system before the signal, so a handler that calls play()
        // again re-registers on top of a clean state rather than being undone.
        this._syncSystemRegistration();
        this.onComplete.dispatch(this._currentClipName);

        break;
      }

      this._currentFrameIndex = nextFrame;
      // In-bounds: nextFrame < frames.length.
      this._applyFrame(clip, this._currentFrameIndex);
      this.onFrame.dispatch(this._currentClipName, this._currentFrameIndex);

      if (this._isInterrupted(clip)) {
        break;
      }

      threshold = clip.frameDurations?.[this._currentFrameIndex] ?? clip.frameDuration;
    }

    return this;
  }

  /**
   * @internal - join or leave the owning application's {@link AnimationSystem}
   * as this sprite enters or leaves a scene tree. This is what makes
   * `play()`-before-`addChild()` work: playback state is kept on the sprite,
   * and the registration follows attachment.
   */
  public override _setStage(stage: Stage | null): void {
    super._setStage(stage);

    this._syncSystemRegistration();
  }

  public override destroy(): void {
    if (this.destroyed) {
      return;
    }

    this._playing = false;
    // Before `super.destroy()`, which detaches from the parent and would run
    // the sync through `_setStage(null)` anyway - doing it here first also
    // covers a sprite destroyed while already detached.
    this._syncSystemRegistration();

    try {
      super.destroy();
    } finally {
      this.onComplete.destroy();
      this.onFrame.destroy();

      for (const clip of this._clips.values()) {
        for (const frame of clip.frames) {
          frame.destroy();
        }
      }

      this._clips.clear();
    }
  }

  /**
   * Construct an {@link AnimatedSprite} from the named animations defined on
   * a {@link Spritesheet}. Each animation becomes an indefinitely-looping
   * clip whose frames are the spritesheet frame rectangles in declaration
   * order.
   */
  public static fromSpritesheet<const Animations extends string = string>(
    spritesheet: Spritesheet<string, Animations>,
  ): AnimatedSprite<Animations> {
    // Keyed by the sheet's own animation table, which is what Animations names.
    const clips: Partial<Record<Animations, AnimatedSpriteClipDefinition>> = {};

    for (const [clipName, frameNames] of spritesheet.animations) {
      clips[clipName as Animations] = {
        frames: frameNames.map(frameName => spritesheet.getFrame(frameName)),
      };
    }

    return new AnimatedSprite<Animations>(spritesheet.texture, clips as Record<Animations, AnimatedSpriteClipDefinition>);
  }

  /**
   * Whether an `onFrame` handler changed playback under the advance loop in
   * {@link update}. A pause discards the time still owed to the run, so the
   * paused frame holds for its full duration once resumed rather than replaying
   * the remainder of the interrupted update.
   */
  private _isInterrupted(clip: NormalizedAnimatedSpriteClip): boolean {
    if (!this._playing) {
      this._elapsedFrameTime = seconds(0);

      return true;
    }

    return this._currentClipName === null || this._clips.get(this._currentClipName) !== clip;
  }

  /**
   * Reconcile this sprite's {@link AnimationSystem} registration with the two
   * facts that decide it: whether playback is running, and which application
   * (if any) currently owns the tree this sprite is attached to. Called from
   * every place either fact can change - `play`/`stop`/`pause`/`resume`, clip
   * completion, attach/detach, and `destroy` - so there is exactly one rule
   * rather than a registration and a deregistration to keep in step.
   */
  private _syncSystemRegistration(): void {
    const target = this._playing && !this.destroyed ? (this._stage?.app?.animations ?? null) : null;

    if (this._system === target) {
      return;
    }

    this._system?.remove(this);
    this._system = target;
    target?.add(this);
  }

  /**
   * Anchor against the untrimmed SOURCE canvas, not against the per-frame
   * trimmed rectangle.
   *
   * A trimmed atlas gives every frame its own size and its own
   * {@link AnimatedSpriteClipDefinition.frameOffsets} entry. Measuring the
   * anchor against that rectangle would move the pivot on every frame advance,
   * so an anchored character would wobble around its own feet for the length
   * of the animation. The pivot has to stand still, which means measuring
   * against a box that is constant for the whole clip.
   *
   * The authored {@link AnimatedSpriteClipDefinition.sourceSize} includes
   * transparent right/bottom padding that no crop can recover. Older clips
   * retain their offset-plus-frame estimate, computed once in {@link addClip};
   * a clip with neither canvas metadata nor offsets keeps its per-frame box.
   */
  protected override _updateOrigin(): void {
    const clip = this._currentClipName !== null ? this._clips.get(this._currentClipName) : undefined;
    const sourceSize = clip?.sourceSize ?? clip?.inferredSourceSize;

    if (!sourceSize) {
      super._updateOrigin();

      return;
    }

    const { x, y } = this.anchor;

    this.setOrigin(sourceSize.width * x, sourceSize.height * y);
  }

  /**
   * Apply the clip's frame at `frameIndex` to the sprite's texture region,
   * and - when the clip defines `frameOffsets` - translate the local quad by
   * that frame's `{x,y}` on top of the sprite's own position/origin. The
   * offset lives entirely in local (pre-scale) space via {@link getLocalBounds},
   * so it composes correctly under rotation/scale and never mutates the
   * public `x`/`y`/`origin` a caller set.
   */
  private _applyFrame(clip: NormalizedAnimatedSpriteClip, frameIndex: number): void {
    // In-bounds by every call site's own guard.
    if (this._hasAppliedFrame && clip.sourceSize === null) {
      // Legacy clips retain their rendered size across differently sized frames.
      this.setTextureFrame(clip.frames[frameIndex]!, false);
    } else {
      // The first frame must not inherit the full atlas size. An authored
      // canvas also keeps this scale on subsequent frames: holding the crop's
      // width constant would stretch differently trimmed parts of the artwork.
      const scaleX = this.scale.x;
      const scaleY = this.scale.y;
      this.setTextureFrame(clip.frames[frameIndex]!, true);
      this.scale.set(scaleX, scaleY);
      this._hasAppliedFrame = true;
    }

    const offset = clip.frameOffsets?.[frameIndex];

    if (offset) {
      const { height, width } = this.getLocalBounds();

      // Moves the local rectangle's ORIGIN only. No origin re-derive is needed
      // after it: {@link _updateOrigin} measures a trimmed clip against the
      // clip-wide source canvas, which this write cannot change, and the
      // origin pass inside `setTextureFrame` above already ran against it.
      this.setLocalBounds(offset.x, offset.y, width, height);
    }
  }
}
