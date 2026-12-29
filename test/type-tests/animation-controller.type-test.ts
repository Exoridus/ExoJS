import { AnimationClip, AnimationController } from '@codexo/exojs/animation';

const clip = new AnimationClip({ tracks: { x: [[0, 1]] } });
const target = { x: 0 };

const anim = new AnimationController({
  target,
  parameters: { speed: 0, grounded: true },
  states: { idle: clip, run: { clip, speed: p => p.speed / 100, next: 'idle' } },
  transitions: [{ from: 'idle', to: 'run', when: (p, state) => p.grounded && p.speed > 1 && state.progress >= 0 }],
  layers: { upper: { states: { shoot: clip }, transitions: [{ to: 'shoot', trigger: 'fire' }], mask: ['arm'] } },
});

anim.play('idle');
anim.play('shoot');
anim.set('speed', 3);
anim.set('grounded', false);
const name: 'idle' | 'run' | 'shoot' | null = anim.state();

// @ts-expect-error unknown state
anim.play('fly');
// @ts-expect-error wrong parameter type
anim.set('speed', true);
// @ts-expect-error unknown parameter
anim.set('jump', 1);

new AnimationController({
  target,
  states: { idle: clip },
  // @ts-expect-error transition to an undeclared state
  transitions: [{ to: 'walk' }],
});

interface Locomotion {
  speed: number;
  grounded: boolean;
}

const typed: AnimationController<Locomotion, 'idle' | 'run'> = new AnimationController<Locomotion, 'idle' | 'run'>({
  target,
  parameters: { speed: 0, grounded: true },
  states: { idle: clip, run: clip },
  transitions: [{ to: 'run', when: p => p.grounded && p.speed > 0 }],
});

typed.set('grounded', false);

void name;
