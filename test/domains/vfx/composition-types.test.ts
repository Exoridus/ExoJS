import { Color } from '@codexo/exojs';
import { type Loader } from '@codexo/exojs/assets';
import { VisualEffect, type VisualEffectSystem } from '@codexo/exojs/vfx';
import { expect, expectTypeOf, test } from 'vitest';

import { vfxCampfire } from './fixtures/effects.generated';

/** Compile-only checks over an actually generated native asset descriptor. */
const generatedConsumer = async (loader: Loader, effects: VisualEffectSystem): Promise<void> => {
  const definition = await loader.load(vfxCampfire);
  const instance = effects.play(definition, { parameters: { intensity: 1.5, color: Color.blue } });
  expectTypeOf(instance.parameters.intensity).toEqualTypeOf<number>();
  expectTypeOf(instance.parameters.color).toEqualTypeOf<Color>();
  instance.parameters.intensity = 2;
  instance.parameters.color = Color.red;
  instance.setParameters({ intensity: 0.5 });
  // @ts-expect-error Generated names reject spelling mistakes.
  instance.parameters.intensitty = 1;
  // @ts-expect-error Number parameters cannot receive strings.
  instance.setParameters({ intensity: 'high' });
  // @ts-expect-error Color parameters use native Color values.
  instance.parameters.color = '#ff0000';
  // @ts-expect-error Instance overrides preserve the generated names.
  effects.play(definition, { parameters: { unknown: 2 } });
};

const authoredConsumer = (effects: VisualEffectSystem): void => {
  const effect = new VisualEffect({
    id: 'typed',
    parameters: { strength: { type: 'number', default: 1 }, active: { type: 'boolean', default: true } },
    timeline: [],
  });
  const instance = effects.play(effect);
  expectTypeOf(instance.parameters.strength).toEqualTypeOf<number>();
  expectTypeOf(instance.parameters.active).toEqualTypeOf<boolean>();
  // @ts-expect-error Authoring types reject wrong discrete values.
  instance.parameters.active = 1;
  // @ts-expect-error Authoring names remain closed.
  instance.setParameters({ typo: true });
};

test('publishes the generated descriptor with the identical native VisualEffect token', () => {
  expect(vfxCampfire.type).toBe(VisualEffect);
  expect(generatedConsumer).toBeTypeOf('function');
  expect(authoredConsumer).toBeTypeOf('function');
});
