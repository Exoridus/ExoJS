import {
  AnimationClip,
  type AnimationClipDefinition,
  AnimationController,
  type AnimationControllerOptions,
  type AnimationEvent,
  type AnimationLayerOptions,
  type AnimationSource,
  type AnimationStateOptions,
  type FrameAnimationOptions,
} from '@codexo/exojs/animation';
import { Rectangle } from '@codexo/exojs/math';
import { type Spritesheet } from '@codexo/exojs/rendering';
import { Skeleton, SkeletonData, type SkeletonDefinition } from '@codexo/exojs/skeleton';
import { convertSpineSkeleton } from '@codexo/exojs/skeleton/spine';

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
const assertType = <T extends true>(): T => true as T;

type AttackEvent =
  | { name: 'hit-open' | 'hit-close'; time: number; data: { attackId: string; window: number; damageScale: number } }
  | { name: 'chain' | 'recover'; time: number; data: { attackId: string } };
interface FootstepEvent {
  name: 'footstep';
  time: number;
  data: { foot: 'front' | 'back' };
}
type RigEvent =
  | AttackEvent
  | FootstepEvent
  | {
      name: 'jump' | 'land' | 'dash-open' | 'dash-close' | 'parry-open' | 'parry-close' | 'recover' | 'body-fall' | 'death-settled';
      time: number;
      data?: undefined;
    };

interface Parameters {
  speed: number;
  grounded: boolean;
}

type State = 'idle' | 'attack' | 'walk' | 'upper';

const attackDefinition: AnimationClipDefinition<AttackEvent> = {
  duration: 1,
  events: [
    { name: 'hit-open', time: 0.1, data: { attackId: 'swing', window: 0, damageScale: 1 } },
    { name: 'hit-close', time: 0.2, data: { attackId: 'swing', window: 0, damageScale: 1 } },
    { name: 'chain', time: 0.3, data: { attackId: 'swing' } },
    { name: 'recover', time: 0.4, data: { attackId: 'swing' } },
  ],
};
const attack = new AnimationClip(attackDefinition);
assertType<Equal<(typeof attack.events)[number], AttackEvent>>();

const source: AnimationSource<AttackEvent> = attack;
const widenedSource: AnimationSource<RigEvent> = source;
const legacySource: AnimationSource = source;
// @ts-expect-error imported markers have not been checked against the game schema.
const falselyTypedSource: AnimationSource<AttackEvent> = legacySource;

new AnimationClip<AttackEvent>({
  events: [
    // @ts-expect-error a hit marker requires its complete payload.
    { name: 'hit-open', time: 0, data: { attackId: 'swing' } },
  ],
});

// Inline event literals retain their discriminants without an `as const` assertion.
const inferredClip = new AnimationClip({
  events: [
    { name: 'footstep', time: 0.2, data: { foot: 'front' } },
    { name: 'land', time: 0.5 },
  ],
});
assertType<Equal<(typeof inferredClip.events)[number]['name'], 'footstep' | 'land'>>();

const frameOptions: FrameAnimationOptions<FootstepEvent> = {
  fps: 12,
  events: [{ name: 'footstep', time: 0, data: { foot: 'back' } }],
};
const frames = AnimationClip.frames([new Rectangle(0, 0, 8, 8)], frameOptions);
assertType<Equal<(typeof frames.events)[number], FootstepEvent>>();
const inlineFrames = AnimationClip.frames([new Rectangle(0, 0, 8, 8)], { events: [{ name: 'land', time: 0 }] });
assertType<Equal<(typeof inlineFrames.events)[number]['name'], 'land'>>();
declare const spritesheet: Spritesheet;
const fromSheet = AnimationClip.fromSpritesheet(spritesheet, 'walk', frameOptions);
assertType<Equal<(typeof fromSheet.events)[number], FootstepEvent>>();
const explicitFrames: AnimationClip<RigEvent> = AnimationClip.frames<RigEvent>([new Rectangle(0, 0, 8, 8)], frameOptions);

const idle = new AnimationClip<RigEvent>({ duration: 1, loop: true });
const state: AnimationStateOptions<Parameters, State, RigEvent> = { clip: attack, next: 'idle', speed: p => p.speed };
const layer: AnimationLayerOptions<Parameters, State, RigEvent> = { states: { upper: frames } };
const options: AnimationControllerOptions<Parameters, State, RigEvent> = {
  parameters: { speed: 0, grounded: true },
  states: { idle, attack: state, walk: frames },
  layers: { upper: layer },
};
const typed = new AnimationController<Parameters, State, RigEvent>(options);
const explicit = new AnimationController<Parameters, State, RigEvent>(options);
const inferred = new AnimationController({
  parameters: { speed: 0, grounded: true },
  states: { idle, attack: { clip: idle, speed: p => p.speed, next: 'idle' } },
  layers: { upper: { states: { upper: idle } } },
});

inferred.onEvent.add((event, stateName) => {
  assertType<Equal<typeof event, RigEvent>>();
  assertType<Equal<typeof stateName, 'idle' | 'attack' | 'upper'>>();

  if (event.name === 'hit-open') {
    const window: number = event.data.window;
    const damage: number = event.data.damageScale;
    // @ts-expect-error the hit payload is not a footstep payload.
    void event.data.foot;
    void window;
    void damage;
  }

  if (event.name === 'footstep') {
    const foot: 'front' | 'back' = event.data.foot;
    // @ts-expect-error footstep markers do not carry combat data.
    void event.data.attackId;
    void foot;
  }

  if (event.name === 'recover') {
    assertType<Equal<typeof event.data, { attackId: string } | undefined>>();

    if (event.data !== undefined) {
      const attackId: string = event.data.attackId;
      void attackId;
    }
  }
});
inferred.set('grounded', false);
// @ts-expect-error event inference must preserve parameter validation.
inferred.set('speed', true);
// @ts-expect-error event inference must preserve state inference.
inferred.play('missing');

// Distinct source unions can be composed by declaring the controller's full event union.
const mixed = new AnimationController<Parameters, State, AttackEvent | FootstepEvent>({
  parameters: { speed: 0, grounded: true },
  states: { attack },
  layers: { upper: { states: { upper: frames } } },
});
mixed.onEvent.add(event => assertType<Equal<typeof event, AttackEvent | FootstepEvent>>());

// Previously untyped heterogeneous sources still compile and keep parameter/state inference.
const legacyMixed = new AnimationController({
  parameters: { speed: 0, grounded: true },
  states: { attack },
  layers: { upper: { states: { upper: { clip: frames, speed: p => p.speed } } } },
});
legacyMixed.onEvent.add((event, stateName) => {
  assertType<Equal<typeof event, AnimationEvent>>();
  assertType<Equal<typeof stateName, 'attack' | 'upper'>>();
});
// @ts-expect-error the untyped fallback must retain parameter validation.
legacyMixed.set('grounded', 1);
// @ts-expect-error the untyped fallback must retain state validation.
legacyMixed.play('missing');

// @ts-expect-error an explicit event schema cannot use the untyped inference fallback.
new AnimationController<Parameters, State, AttackEvent>({
  states: { idle: legacySource },
});

const procedural: AnimationSource<RigEvent> = {
  duration: 1,
  loop: false,
  events: [{ name: 'parry-open', time: 0.1 }],
  bind: () => ({ sample() {} }),
};
const proceduralController = new AnimationController({ states: { idle: procedural } });
proceduralController.onEvent.add(event => assertType<Equal<typeof event, RigEvent>>());

declare const importedClip: AnimationClipDefinition;
const imported = new AnimationClip(importedClip);
const legacy = new AnimationController({ states: { imported } });
legacy.onEvent.add(event => {
  assertType<Equal<typeof event, AnimationEvent>>();
  // @ts-expect-error event names do not validate imported payloads.
  void event.data.attackId;
});
// @ts-expect-error a type argument cannot validate imported events.
new AnimationClip<RigEvent>(importedClip);
const mixedUnknown = new AnimationController({ states: { idle, imported } });
mixedUnknown.onEvent.add(event => assertType<Equal<typeof event, AnimationEvent>>());
const mixedUnknownLayer = new AnimationController({ states: { idle: imported }, layers: { upper: { states: { upper: idle } } } });
mixedUnknownLayer.onEvent.add(event => assertType<Equal<typeof event, AnimationEvent>>());

// Explicit P/S keep their existing untyped default; supplying E opts into typed payloads.
const explicitLegacy = new AnimationController<Parameters, State>({ states: { attack } });
explicitLegacy.onEvent.add(event => assertType<Equal<typeof event, AnimationEvent>>());

const rigDefinition: SkeletonDefinition<RigEvent> = {
  bones: [{ name: 'root' }],
  animations: {
    attack: attackDefinition,
    idle: {
      duration: 1,
      events: [
        { name: 'recover', time: 0.1 },
        { name: 'land', time: 0.2 },
      ],
    },
    walk: { duration: 1, events: [{ name: 'footstep', time: 0.1, data: { foot: 'front' } }] },
  },
};
const rig = new SkeletonData(rigDefinition);
assertType<Equal<typeof rig, SkeletonData<RigEvent>>>();
assertType<Equal<ReturnType<typeof rig.animation>, AnimationClip<RigEvent>>>();
assertType<Equal<typeof rig.animations, ReadonlyMap<string, AnimationClip<RigEvent>>>>();
const skeleton = new Skeleton(rig, { clock: 'fixed' });
const attached = skeleton.animate({
  clock: 'fixed',
  parameters: { speed: 0, grounded: true },
  states: { idle: rig.animation('idle'), attack: { clip: rig.animation('attack'), speed: p => p.speed } },
});
attached.onEvent.add((event, stateName) => {
  assertType<Equal<typeof event, RigEvent>>();
  assertType<Equal<typeof stateName, 'idle' | 'attack'>>();
});
const attachedExplicit = skeleton.animate<Parameters, State, RigEvent>(options);
attachedExplicit.onEvent.add(event => assertType<Equal<typeof event, RigEvent>>());
const genericHelper = <E extends AnimationEvent>(definition: AnimationClipDefinition<E>): SkeletonData<E> =>
  new SkeletonData({ bones: [{ name: 'root' }], animations: { idle: definition } });
assertType<Equal<ReturnType<typeof genericHelper<FootstepEvent>>, SkeletonData<FootstepEvent>>>();

declare const importedRig: SkeletonDefinition;
// @ts-expect-error imported skeleton format checks do not check a game's event schema.
new SkeletonData<RigEvent>(importedRig);
const fromSpine = convertSpineSkeleton({ bones: [{ name: 'root' }] });
assertType<Equal<typeof fromSpine.definition, SkeletonDefinition>>();
const unknownRig = new SkeletonData(fromSpine.definition);
assertType<Equal<ReturnType<typeof unknownRig.animation>, AnimationClip<AnimationEvent>>>();

const legacyMixedRig = new SkeletonData({
  bones: [{ name: 'root' }],
  animations: {
    attack: attackDefinition,
    walk: { events: [{ name: 'footstep', time: 0, data: { foot: 'front' } }] },
  },
});
assertType<Equal<ReturnType<typeof legacyMixedRig.animation>, AnimationClip<AnimationEvent>>>();
const legacyMixedAttached = skeleton.animate({ states: { attack, walk: frames } });
legacyMixedAttached.onEvent.add((event, stateName) => {
  assertType<Equal<typeof event, AnimationEvent>>();
  assertType<Equal<typeof stateName, 'attack' | 'walk'>>();
});
// @ts-expect-error the attaching helper cannot falsely type imported events.
skeleton.animate<Parameters, State, RigEvent>({ states: { idle: imported } });

void widenedSource;
void falselyTypedSource;
void explicitFrames;
void typed;
void explicit;
