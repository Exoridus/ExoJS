/**
 * The actual generated VFX asset descriptors consumed outside the source checkout.
 * These checks use the installed tarball's emitted declarations with a mainstream
 * TypeScript compiler, strict checking, no paths and skipLibCheck disabled.
 */
import { copyFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { typecheckConsumer } from '../../scripts/release/external-consumers';
import { type InstalledConsumer, installHybridConsumer, repoRoot, runsAgainstBuild } from '../support/hybrid-runtime-package';

const generatedConsumer = `import { Color } from '@codexo/exojs'; import { type Loader } from '@codexo/exojs/assets';
import { VisualEffect, VisualEffectInstance, type VisualEffectSystem } from '@codexo/exojs/vfx';
import { vfxCampfire, vfxExplosion, vfxShockwave } from './effects.generated.js';

export async function playGenerated(loader: Loader, effects: VisualEffectSystem): Promise<void> {
  const campfire = await loader.load(vfxCampfire);
  const explosion = await loader.load(vfxExplosion);
  const shockwave = await loader.load(vfxShockwave);
  const fire = effects.play(campfire, { seed: 42, parameters: { intensity: 1.5, color: Color.blue } });
  const blast = effects.play(explosion, { parameters: { intensity: 2 } });
  const pulse = new VisualEffectInstance(shockwave, { parameters: { color: Color.red } });

  const intensity: number = fire.parameters.intensity;
  const color: Color = fire.parameters.color;
  const declaration: 'number' = campfire.document.parameters.intensity.type;
  fire.parameters.intensity = intensity + 1;
  fire.parameters.color = color;
  fire.setParameters({ intensity: 0.5, color: Color.red });
  blast.parameters.intensity = 0.25;
  pulse.parameters.color = Color.blue;
  void declaration;

  // @ts-expect-error Generated names remain closed in an installed consumer.
  fire.parameters.intensitty = 1;
  // @ts-expect-error A number parameter cannot receive a string.
  fire.parameters.intensity = 'high';
  // @ts-expect-error A native Color parameter cannot receive a serialized hex string.
  fire.parameters.color = '#ff0000';
  // @ts-expect-error Transactional updates retain the generated value types.
  fire.setParameters({ intensity: false });
  // @ts-expect-error Transactional updates reject unknown parameter names.
  fire.setParameters({ missing: 1 });
  // @ts-expect-error System play overrides retain generated names.
  effects.play(campfire, { parameters: { missing: 1 } });
  // @ts-expect-error System play overrides retain generated number values.
  effects.play(explosion, { parameters: { intensity: 'high' } });
  // @ts-expect-error Direct instance creation retains generated color values.
  new VisualEffectInstance(shockwave, { parameters: { color: 0xff0000 } });
  // @ts-expect-error Number parameters cannot widen to booleans through declaration inference.
  const invalidBoolean: boolean = fire.parameters.intensity;
  void invalidBoolean;
}

export function playAuthored(effects: VisualEffectSystem): void {
  const definition = new VisualEffect({
    id: 'authored-parameters',
    parameters: {
      intensity: { type: 'number', default: 1, min: 0, max: 3 },
      enabled: { type: 'boolean', default: true },
    },
    timeline: [],
  });
  const instance = effects.play(definition, { parameters: { intensity: 2, enabled: false } });
  const enabled: boolean = instance.parameters.enabled;
  instance.parameters.enabled = !enabled;
  // @ts-expect-error Authoring remains typed after declaration emit, too.
  instance.parameters.enabled = 1;
  // @ts-expect-error Authored names remain closed.
  effects.play(definition, { parameters: { unknown: true } });
}
`;

describe.runIf(runsAgainstBuild(['dist/esm/index.d.ts', 'dist/esm/vfx/index.d.ts']))('installed generated VFX asset declarations', () => {
  let consumer: InstalledConsumer;

  beforeAll(() => {
    consumer = installHybridConsumer();
    copyFileSync(join(repoRoot, 'packages/exojs-vfx/test/fixtures/effects.generated.ts'), join(consumer.dir, 'effects.generated.ts'));
  }, 180_000);

  afterAll(() => consumer?.dispose());

  test.each(['bundler', 'nodenext'] as const)(
    'preserves generated parameter names, values and play overrides through installed %s declarations',
    resolution => {
      const check = typecheckConsumer(
        consumer.dir,
        'generated VFX asset declarations',
        `vfx-generated-${resolution}`,
        generatedConsumer,
        resolution,
      );

      expect(check.detail ?? 'ok').toBe('ok');
      expect(check.ok).toBe(true);
    },
    120_000,
  );
});
