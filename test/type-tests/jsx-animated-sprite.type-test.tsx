/** @jsxImportSource @codexo/exojs */
import { jsxConstruct } from '@codexo/exojs/jsx';
import { type Rectangle } from '@codexo/exojs/math';
import { AnimatedSprite, type AnimatedSpriteClipDefinition, type Texture } from '@codexo/exojs/rendering';

type Equal<A, B> = (<G>() => G extends A ? 1 : 2) extends <G>() => G extends B ? 1 : 2 ? true : false;
type Expect<T extends true> = T;

declare const texture: Texture;
declare const frames: readonly Rectangle[];

// The inherited adapter constructs the receiving class; typed clip names come from the subclass.

class Hero extends AnimatedSprite<'idle' | 'attack'> {
  public readonly role = 'hero';
}

export const hero = (
  <Hero
    texture={texture}
    clips={{ idle: { frames }, attack: { frames } }}
    ref={instance => {
      type _Instance = Expect<Equal<typeof instance, Hero>>;
      instance.play('attack');
      // @ts-expect-error - not a clip of Hero.
      instance.play('jump');
    }}
  />
);
export const base = (
  <AnimatedSprite
    texture={texture}
    clips={{ idle: { frames } }}
    ref={instance => {
      type _Instance = Expect<Equal<typeof instance, AnimatedSprite>>;
    }}
  />
);

// Inference outside JSX is unchanged.
const constructed = new Hero(texture, { idle: { frames }, attack: { frames } });
const typed = new AnimatedSprite(texture, { idle: { frames }, run: { frames } });
type _Typed = Expect<Equal<typeof typed, AnimatedSprite<'idle' | 'run'>>>;
// @ts-expect-error - not a declared clip.
typed.play('jump');
export { constructed };

// A subclass with another constructor declares its own adapter, which JSX then uses.
class ConfiguredWithAdapter extends AnimatedSprite {
  public constructor(public readonly speed: number) {
    super(null);
  }

  public static override [jsxConstruct](props: { readonly speed: number } & Readonly<Record<string, unknown>>): ConfiguredWithAdapter {
    return new this(props.speed);
  }
}
export const adapted = <ConfiguredWithAdapter speed={2} />;
// @ts-expect-error - its adapter reads speed, not texture and clips.
export const misconfigured = <ConfiguredWithAdapter texture={texture} />;

declare const definition: AnimatedSpriteClipDefinition;
export const untyped = <AnimatedSprite texture={texture} clips={{ [String(Math.random())]: definition }} />;
