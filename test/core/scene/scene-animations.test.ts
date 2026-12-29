import { SceneAnimations } from '#core/scene/SceneAnimations';
import { SceneAvailability } from '#core/scene/SceneAvailability';
import { SceneState } from '#core/scene/SceneState';
import { Rectangle } from '#math/Rectangle';
import { AnimatedSprite } from '#rendering/sprite/AnimatedSprite';

// Unit level: SceneAnimations with the scope's state and pause flag driven by
// hand, and sprites stepped directly. The end-to-end policy matrix through a
// real Application lives in scene-availability.test.ts.

const createSprite = (): AnimatedSprite =>
  new AnimatedSprite(null, {
    walk: { frames: [new Rectangle(0, 0, 16, 16), new Rectangle(16, 0, 16, 16), new Rectangle(32, 0, 16, 16)], fps: 10 },
  });

interface Fixture {
  animations: SceneAnimations;
  setState(state: SceneState): void;
  setPaused(paused: boolean): void;
}

const fixture = (): Fixture => {
  let state: SceneState = SceneState.Active;
  let paused = false;

  return {
    animations: new SceneAnimations(
      () => state,
      () => paused,
    ),
    setState: next => {
      state = next;
    },
    setPaused: next => {
      paused = next;
    },
  };
};

/** One clip frame's worth of time. */
const step = (sprite: AnimatedSprite): void => {
  sprite.update(0.1);
};

describe('SceneAnimations', () => {
  test('add() returns the sprite unchanged so it can wrap construction', () => {
    const { animations } = fixture();
    const sprite = createSprite();

    expect(animations.add(sprite)).toBe(sprite);
  });

  test.each([
    [SceneAvailability.Always, false, true],
    [SceneAvailability.Always, true, true],
    [SceneAvailability.Active, false, true],
    [SceneAvailability.Active, true, false],
    [SceneAvailability.Paused, false, false],
    [SceneAvailability.Paused, true, true],
  ] as const)("'%s' with the scene paused=%s advances: %s", (when, paused, advances) => {
    const { animations, setPaused } = fixture();
    const sprite = animations.add(createSprite().play('walk'), { when });

    setPaused(paused);
    step(sprite);

    expect(sprite.currentFrame).toBe(advances ? 1 : 0);
  });

  test.each([SceneState.Ready, SceneState.Suspended, SceneState.Destroying] as const)('nothing advances while the scope is %s', state => {
    const { animations, setState } = fixture();
    const sprite = animations.add(createSprite().play('walk'));

    setState(state);
    step(sprite);

    expect(sprite.currentFrame).toBe(0);
  });

  test('the scene never changes what the caller asked a sprite to do', () => {
    const { animations, setPaused } = fixture();
    const playing = animations.add(createSprite().play('walk'), { when: SceneAvailability.Active });
    const paused = animations.add(createSprite().play('walk').pause(), { when: SceneAvailability.Paused });

    setPaused(true);
    step(playing);
    step(paused);

    expect(playing.playing).toBe(true);
    expect(paused.playing).toBe(false);
    expect(paused.currentFrame).toBe(0);
  });

  test('adding the same sprite again replaces its policy', () => {
    const { animations, setPaused } = fixture();
    const sprite = animations.add(createSprite().play('walk'), { when: SceneAvailability.Active });

    animations.add(sprite, { when: SceneAvailability.Always });
    setPaused(true);
    step(sprite);

    expect(sprite.currentFrame).toBe(1);
  });

  test('destroy() stops every tracked sprite and releases it from the scene', () => {
    const { animations, setState } = fixture();
    const sprite = animations.add(createSprite().play('walk'));

    animations.destroy();
    setState(SceneState.Destroyed);

    expect(sprite.playing).toBe(false);

    sprite.play('walk');
    step(sprite);

    expect(sprite.currentFrame).toBe(1);
  });

  test('a scene ending leaves a sprite another scene has since taken over alone', () => {
    const first = fixture();
    const second = fixture();
    const sprite = first.animations.add(createSprite().play('walk'));

    second.animations.add(sprite, { when: SceneAvailability.Active });
    first.animations.destroy();
    second.setPaused(true);
    step(sprite);

    expect(sprite.playing).toBe(true);
    expect(sprite.currentFrame).toBe(0);
  });

  test.each([new Error('first rewind failed'), undefined])('destroy finishes every sprite before rethrowing %s', (failure: unknown) => {
    const { animations, setState } = fixture();
    const sprites = [0, 1, 2].map(() => animations.add(createSprite().play('walk')));
    const rewound: number[] = [];

    sprites.forEach((sprite, index) => {
      sprite.onFrame.add(() => {
        rewound.push(index);

        if (index === 0) {
          throw failure;
        }

        if (index === 1) {
          throw new Error('later rewind failed');
        }
      });
    });

    const failures: unknown[] = [];

    try {
      animations.destroy();
    } catch (error) {
      failures.push(error);
    }

    expect(rewound).toEqual([0, 1, 2]);
    expect(failures).toEqual([failure]);
    expect(sprites.every(sprite => !sprite.playing)).toBe(true);
    expect(() => animations.destroy()).not.toThrow();
    setState(SceneState.Destroyed);

    for (const sprite of sprites) {
      sprite.onFrame.clear();
      sprite.play('walk');
      step(sprite);
      expect(sprite.currentFrame).toBe(1);
      sprite.destroy();
    }
  });

  test.each([false, true])('destroy preserves a transfer during rewind when the listener throws=%s', throws => {
    const first = fixture();
    const second = fixture();
    const sprite = first.animations.add(createSprite().play('walk'));
    const failure = new Error('transferred before failing');

    sprite.onFrame.subscribe(
      () => {
        second.animations.add(sprite, { when: SceneAvailability.Active });
        sprite.play('walk');

        if (throws) {
          throw failure;
        }
      },
      { once: true },
    );

    const failures: unknown[] = [];

    try {
      first.animations.destroy();
    } catch (error) {
      failures.push(error);
    }

    expect(failures).toEqual(throws ? [failure] : []);
    second.setPaused(true);
    step(sprite);
    expect(sprite.playing).toBe(true);
    expect(sprite.currentFrame).toBe(0);
    expect(() => first.animations.destroy()).not.toThrow();
    second.setPaused(false);
    step(sprite);
    expect(sprite.currentFrame).toBe(1);
    second.animations.destroy();
    expect(sprite.playing).toBe(false);
    sprite.destroy();
  });

  test('a rewind listener can reenter teardown without losing a later transfer', () => {
    const first = fixture();
    const second = fixture();
    const leading = first.animations.add(createSprite().play('walk'));
    const transferred = first.animations.add(createSprite().play('walk'));
    const rewound: string[] = [];

    leading.onFrame.subscribe(
      () => {
        rewound.push('leading');
        first.animations.destroy();
      },
      { once: true },
    );
    transferred.onFrame.subscribe(
      () => {
        rewound.push('transferred');
        second.animations.add(transferred, { when: SceneAvailability.Active });
        transferred.play('walk');
      },
      { once: true },
    );

    first.animations.destroy();
    second.setPaused(true);
    step(transferred);

    expect(rewound).toEqual(['leading', 'transferred']);
    expect(leading.playing).toBe(false);
    expect(transferred.playing).toBe(true);
    expect(transferred.currentFrame).toBe(0);
    second.animations.destroy();
    leading.destroy();
    transferred.destroy();
  });

  test.each([
    { reenter: false, throws: false },
    { reenter: false, throws: true },
    { reenter: true, throws: false },
    { reenter: true, throws: true },
  ])('destroy releases a same-facade rebound sprite (reenter=$reenter, throws=$throws)', ({ reenter, throws }) => {
    const { animations, setState } = fixture();
    const sprite = animations.add(createSprite().play('walk'));
    const failure = new Error('rebound before failing');

    sprite.onFrame.subscribe(
      () => {
        if (reenter) {
          animations.destroy();
        }

        animations.add(sprite, { when: SceneAvailability.Active });
        sprite.play('walk');

        if (throws) {
          throw failure;
        }
      },
      { once: true },
    );

    const failures: unknown[] = [];

    setState(SceneState.Destroying);

    try {
      animations.destroy();
    } catch (error) {
      failures.push(error);
    }

    expect(failures).toEqual(throws ? [failure] : []);
    setState(SceneState.Destroyed);
    sprite.play('walk');
    step(sprite);

    expect(sprite.playing).toBe(true);
    expect(sprite.currentFrame).toBe(1);
    expect(() => animations.destroy()).not.toThrow();
    sprite.destroy();
  });

  test('destroying a sprite immediately releases its entry', () => {
    const { animations } = fixture();
    const sprite = animations.add(createSprite().play('walk'), { when: SceneAvailability.Active });

    sprite.destroy();
    expect(animations['_tracked'].has(sprite)).toBe(false);
    expect(() => animations.destroy()).not.toThrow();
  });
});

test('transfer releases the old scene immediately and stale facades cannot reclaim sprites', () => {
  const first = fixture().animations;
  const second = fixture().animations;
  const sprite = createSprite().play('walk');

  for (let i = 0; i < 20; i++) {
    first.add(sprite);
    second.add(sprite);
    expect(first['_tracked'].size).toBe(0);
    expect(second['_tracked'].size).toBe(1);
  }

  first.destroy();
  first.add(sprite);
  second.destroy();
  expect(sprite.playing).toBe(false);
  sprite.destroy();
  first.add(sprite);
  expect(first['_tracked'].size).toBe(0);
});
