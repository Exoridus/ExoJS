/** Public transition inheritance must survive declaration stripping in the installed package. */
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { typecheckConsumer } from '../../scripts/release/external-consumers';
import { type InstalledConsumer, installHybridConsumer, runsAgainstBuild } from '../support/hybrid-runtime-package';

const transitionConsumer = `import { Color, Time, type PhasedSceneTransition, type SceneTransition, type SceneTransitionSelection } from '@codexo/exojs';
import { ParticleDissolveSceneTransition, ParticleReconstructSceneTransition, type ParticleSceneTransitionOptions } from '@codexo/exojs/vfx';

const options: ParticleSceneTransitionOptions = {
  duration: Time.seconds(2),
  particleCount: 32768,
  dispersion: 200,
  seed: 42,
  coverColor: Color.black,
};
const exit = new ParticleDissolveSceneTransition(options);
const enter = new ParticleReconstructSceneTransition(options);
export const transition: SceneTransition = exit;
export const phases: SceneTransitionSelection = { exit, enter };
export const phase: PhasedSceneTransition<unknown> = enter;
export const count: number = exit.particleCount;
export const dispersion: number = enter.dispersion;
export const seed: number = exit.seed;

// The implementation dependency remains absent from the public entry point.
export const exposesImplementationBase: 'ParticleSceneTransition' extends keyof typeof import('@codexo/exojs/vfx') ? true : false = false;
export const exposesImplementationShader: 'particleTransitionShader' extends keyof typeof import('@codexo/exojs/vfx') ? true : false = false;

// @ts-expect-error Published transition options retain numeric particle counts.
new ParticleDissolveSceneTransition({ particleCount: 'many' });
// @ts-expect-error Native phased duration keeps its branded Seconds contract.
new ParticleDissolveSceneTransition({ duration: 2 });
// @ts-expect-error Readonly particle settings survive the retained base declaration.
exit.particleCount = 1;
// @ts-expect-error The package export map keeps implementation modules private.
import { ParticleSceneTransition } from '@codexo/exojs/dist/esm/vfx/transitions/ParticleSceneTransition.js';
void ParticleSceneTransition;
`;

describe.runIf(runsAgainstBuild(['dist/esm/index.d.ts', 'dist/esm/vfx/index.d.ts']))(
  'installed native particle transition declarations',
  () => {
    let consumer: InstalledConsumer;

    beforeAll(() => {
      consumer = installHybridConsumer();
    }, 180_000);

    afterAll(() => consumer?.dispose());

    test.each(['bundler', 'nodenext'] as const)(
      'retains public transition inheritance and private implementation boundaries with %s resolution',
      resolution => {
        const check = typecheckConsumer(
          consumer.dir,
          'native particle transition declarations',
          `vfx-transitions-${resolution}`,
          transitionConsumer,
          resolution,
        );

        expect(check.detail ?? 'ok').toBe('ok');
        expect(check.ok).toBe(true);
      },
      120_000,
    );
  },
);
