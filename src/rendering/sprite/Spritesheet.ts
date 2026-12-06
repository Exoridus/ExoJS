import type { UndeclaredName } from '#core/declaredNames';
import { invariant } from '#core/dev';
import { Rectangle } from '#math/Rectangle';
import type { Texture } from '#rendering/texture/Texture';

import { Sprite } from './Sprite';

/** A single frame entry in a {@link SpritesheetData} descriptor. */
export interface SpritesheetFrame {
  frame: {
    x: number;
    y: number;
    w: number;
    h: number;
  };
}

/**
 * JSON-compatible descriptor that drives {@link Spritesheet.parse}.
 * Matches the Aseprite / TexturePacker output format (subset).
 *
 * Written inline, `Frames` and `Animations` are inferred from the keys, and an
 * animation naming a frame the table does not declare is a compile error.
 */
export interface SpritesheetData<Frames extends string = string, Animations extends string = string> {
  frames: Record<Frames, SpritesheetFrame>;
  animations?: Record<Animations, ReadonlyArray<NoInfer<Frames>>>;
}

const validateAnimation = (
  name: string,
  frameNames: readonly string[],
  frames: ReadonlyMap<string, Rectangle> | ReadonlySet<string>,
): void => {
  if (name.trim().length === 0) {
    throw new Error('Spritesheet animation names must be non-empty strings.');
  }

  if (frameNames.length === 0) {
    throw new Error(`Spritesheet animation "${name}" must reference at least one frame.`);
  }

  for (const frameName of frameNames) {
    if (!frames.has(frameName)) {
      throw new Error(`Spritesheet animation "${name}" references missing frame "${frameName}".`);
    }
  }
};

/**
 * Slices a single {@link Texture} into named frames and optional named
 * animation sequences.
 *
 * Each frame is stored as both a {@link Rectangle} (the pixel region) and a
 * pre-configured {@link Sprite} ready for direct rendering. Animations are
 * ordered lists of frame names that {@link AnimatedSprite.fromSpritesheet}
 * consumes to create playback clips.
 *
 * `Frames` and `Animations` name what the sheet was constructed with, so
 * {@link getFrame}, {@link getFrameSprite} and {@link getAnimationFrameNames}
 * reject undeclared names. They describe the construction data: frames and
 * animations can still be added under any name, but a typed sheet cannot
 * remove a declared name through {@link removeFrame} or a replacing
 * {@link parse}. {@link clear} and the public maps can still remove them, so
 * the getters validate at runtime.
 */
export class Spritesheet<const Frames extends string = string, const Animations extends string = string> {
  public readonly texture: Texture;
  public readonly frames = new Map<string, Rectangle>();
  public readonly sprites = new Map<string, Sprite>();
  public readonly animations = new Map<string, readonly string[]>();

  public constructor(texture: Texture, data: SpritesheetData<Frames, Animations>) {
    this.texture = texture;

    this.parse(data);
  }

  /**
   * Parse a {@link SpritesheetData} descriptor, populating `frames`,
   * `sprites`, and `animations`. When `keepFrames` is `false` (default),
   * all existing frames and sprites are destroyed and every animation
   * definition is cleared. Animation definitions are validated before
   * existing resources are changed.
   */
  public parse(data: SpritesheetData, keepFrames: true): void;
  /** On a sheet typed with names, a replacing parse must declare every frame and animation the type names. */
  public parse(data: SpritesheetData<Frames, Animations> & SpritesheetData, keepFrames?: boolean): void;
  public parse(data: SpritesheetData, keepFrames = false): void {
    if (data.animations) {
      const frameNames = new Set(keepFrames ? this.frames.keys() : []);

      for (const name of Object.keys(data.frames)) {
        frameNames.add(name);
      }

      for (const [name, frames] of Object.entries<readonly string[]>(data.animations)) {
        validateAnimation(name, frames, frameNames);
      }
    }

    if (!keepFrames) {
      this._clear();
    }

    for (const [name, frame] of Object.entries(data.frames)) {
      this.addFrame(name, frame);
    }

    if (data.animations) {
      for (const [animationName, frameNames] of Object.entries<readonly string[]>(data.animations)) {
        this.defineAnimation(animationName, frameNames);
      }
    }
  }

  /**
   * Register a single frame by name, creating its {@link Rectangle} and pre-configured {@link Sprite}.
   * A frame already registered under `name` is destroyed and replaced. Animation definitions are preserved.
   */
  public addFrame(name: string, data: SpritesheetFrame): this {
    this.frames.get(name)?.destroy();
    this.frames.delete(name);

    this.sprites.get(name)?.destroy();
    this.sprites.delete(name);

    const { x, y, w, h } = data.frame;
    const frame = new Rectangle(x, y, w, h);
    const sprite = new Sprite(this.texture);

    sprite.setTextureFrame(frame);

    this.frames.set(name, frame);
    this.sprites.set(name, sprite);

    return this;
  }

  /**
   * Destroy and remove a single frame's {@link Rectangle} and {@link Sprite} by name. No-op if the frame does not exist and no animation definition references the name.
   * Throws without changing any state or resources if an animation definition references the name, even when the frame is missing.
   * Remove those definitions from {@link animations} before removing the frame, or use {@link addFrame} to replace it.
   */
  public removeFrame<const Name extends string>(name: UndeclaredName<Frames, Name>): this {
    const references: string[] = [];

    for (const [animation, frameNames] of this.animations) {
      if (frameNames.includes(name)) {
        references.push(`"${animation}"`);
      }
    }

    invariant(references.length === 0, `Spritesheet frame "${name}" is referenced by animation(s): ${references.join(', ')}.`);

    this.frames.get(name)?.destroy();
    this.frames.delete(name);

    this.sprites.get(name)?.destroy();
    this.sprites.delete(name);

    return this;
  }

  /** Register an animation sequence as an ordered list of frame names. All referenced frames must already exist. */
  public defineAnimation(name: string, frameNames: readonly string[]): this {
    validateAnimation(name, frameNames, this.frames);

    this.animations.set(name, [...frameNames]);

    return this;
  }

  /** Return the {@link Rectangle} for the named frame. Throws if the frame does not exist. */
  public getFrame(name: Frames): Rectangle {
    const frame = this.frames.get(name);

    if (!frame) {
      throw new Error(`Spritesheet frame named ${name} is not available!`);
    }

    return frame;
  }

  /** Return the ordered frame-name list for the named animation. Throws if the animation does not exist. */
  public getAnimationFrameNames(name: Animations): readonly Frames[] {
    const frames = this.animations.get(name);

    if (!frames) {
      throw new Error(`Spritesheet animation named ${name} is not available!`);
    }

    return frames as readonly Frames[];
  }

  /** Return the pre-configured {@link Sprite} for the named frame. Throws if the frame does not exist. */
  public getFrameSprite(name: Frames): Sprite {
    const sprite = this.sprites.get(name);

    if (!sprite) {
      throw new Error(`Spritesheet frame named ${name} is not available!`);
    }

    return sprite;
  }

  /** Destroy all registered frames, sprites, and animations, resetting the spritesheet to an empty state. */
  public clear(): this {
    return this._clear();
  }

  private _clear(): this {
    for (const frame of this.frames.values()) {
      frame.destroy();
    }

    this.frames.clear();

    for (const sprite of this.sprites.values()) {
      sprite.destroy();
    }

    this.sprites.clear();
    this.animations.clear();

    return this;
  }

  public destroy(): void {
    this._clear();
  }
}
