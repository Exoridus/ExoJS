/** @jsxImportSource @codexo/exojs */
import { Rectangle } from '@codexo/exojs/math';
import { AnimatedSprite } from '@codexo/exojs/rendering';

const frames = [new Rectangle(0, 0, 8, 8), new Rectangle(8, 0, 8, 8)];
const clips = { idle: { frames, fps: 10 }, attack: { frames, fps: 10, repeat: 1 } } as const;

class HeroSprite extends AnimatedSprite<'idle' | 'attack'> {
  public static constructed = 0;
  public readonly role = 'hero';
  public readonly played: string[] = [];

  public constructor(...args: ConstructorParameters<typeof AnimatedSprite<'idle' | 'attack'>>) {
    super(...args);
    HeroSprite.constructed++;
  }

  public override play(name: 'idle' | 'attack', options?: Parameters<AnimatedSprite['play']>[1]): this {
    this.played.push(name);

    return super.play(name, options);
  }
}

describe('AnimatedSprite JSX construction', () => {
  test('constructs the element class itself, not the AnimatedSprite base', () => {
    let referenced: HeroSprite | undefined;
    const before = HeroSprite.constructed;
    const node = <HeroSprite texture={null} clips={clips} ref={instance => (referenced = instance)} />;

    expect(node).toBeInstanceOf(HeroSprite);
    expect(node.constructor).toBe(HeroSprite);
    expect(referenced).toBe(node);
    expect(HeroSprite.constructed).toBe(before + 1);

    const hero = node as HeroSprite;

    expect(hero.role).toBe('hero');
    expect(hero.played).toEqual([]);

    hero.play('attack');

    expect(hero.played).toEqual(['attack']);
    expect(hero.currentClip).toBe('attack');

    hero.destroy();
  });

  test('passes texture and clips to the constructor', () => {
    const node = <AnimatedSprite texture={null} clips={clips} />;

    expect(node.constructor).toBe(AnimatedSprite);

    const sprite = node as AnimatedSprite;

    expect(() => sprite.play('idle')).not.toThrow();
    expect(() => sprite.play('missing')).toThrow();

    sprite.destroy();
  });
});
