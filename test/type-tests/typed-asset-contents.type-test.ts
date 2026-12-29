// Type contract for content names inferred from inline definitions: sound
// sprites, spritesheet frames and animations, and animated-sprite clips. Names
// are inferred from the literals without casts or explicit generics; invalid
// statically known names are compile errors; untyped (dynamic) data keeps
// accepting any string.

import { type Loader, type LoadingQueue } from '@codexo/exojs/assets';
import { type AudioSpriteClip, Sound } from '@codexo/exojs/audio';
import { type Rectangle } from '@codexo/exojs/math';
import { AnimatedSprite, Spritesheet, type SpritesheetData, type Texture } from '@codexo/exojs/rendering';

type Equal<A, B> = (<G>() => G extends A ? 1 : 2) extends <G>() => G extends B ? 1 : 2 ? true : false;
type Expect<T extends true> = T;

declare const loader: Loader;
declare const texture: Texture;
declare const frames: Rectangle[];

// ── Sound sprites ────────────────────────────────────────────────────────────
const ui = new Sound('ui.ogg', {
  sprites: {
    click: { start: 0, end: 0.15 },
    confirm: { start: 0.25, end: 0.65 },
    error: { start: 0.8, end: 1.2 },
  },
});

type _UiSprites = Expect<Equal<typeof ui, Sound<'click' | 'confirm' | 'error'>>>;
ui.sprite('click');
// @ts-expect-error - not a declared sprite.
ui.sprite('unknownClip');

// Loading a path-backed sound keeps its sprite names.
const loadedUi = loader.load(ui);
type _LoadedUi = Expect<Equal<typeof loadedUi, LoadingQueue<Sound<'click' | 'confirm' | 'error'>>>>;

// The descriptor form infers them as well.
const described = loader.load({
  type: Sound,
  source: 'ui.ogg',
  sprites: { click: { start: 0, end: 0.15 }, confirm: { start: 0.25, end: 0.65 } },
});
type _DescribedUi = Expect<Equal<typeof described, LoadingQueue<Sound<'click' | 'confirm'>>>>;

// A sidecar sprite sheet names nothing statically ...
const sidecar = loader.load({ type: Sound, source: 'ui.ogg', sprites: 'ui.json' });
type _SidecarUntyped = Expect<Equal<typeof sidecar, LoadingQueue<Sound>>>;
// ... unless generated types supply the names.
type GeneratedUiSprites = 'click' | 'hover';
const generated = new Sound<GeneratedUiSprites>('ui.ogg', { sprites: 'ui.json' });
generated.sprite('hover');
// @ts-expect-error - not in the generated names.
generated.sprite('click2');

// A sound built from a buffer takes only an inline table.
declare const buffer: AudioBuffer;
// @ts-expect-error - a sprite-sheet path needs a path-backed sound.
void new Sound(buffer, { sprites: 'ui.json' });

// Dynamic tables stay dynamic.
declare const dynamicSprites: Record<string, AudioSpriteClip>;
const dynamicSound = new Sound('ui.ogg', { sprites: dynamicSprites });
dynamicSound.sprite('anything');

// A typed sound is still a Sound wherever one is expected.
const asPlain: Sound = ui;
void asPlain;

// ── Spritesheet ──────────────────────────────────────────────────────────────
const frame = (x: number) => ({ frame: { x, y: 0, w: 16, h: 16 } });
const sheet = new Spritesheet(texture, {
  frames: { idle_0: frame(0), idle_1: frame(16), attack_0: frame(32), attack_1: frame(48), attack_2: frame(64) },
  animations: { idle: ['idle_0', 'idle_1'], attack: ['attack_0', 'attack_1', 'attack_2'] },
});

type _SheetNames = Expect<Equal<typeof sheet, Spritesheet<'idle_0' | 'idle_1' | 'attack_0' | 'attack_1' | 'attack_2', 'idle' | 'attack'>>>;
sheet.getFrame('idle_0');
sheet.getFrameSprite('attack_2');
const walkFrames = sheet.getAnimationFrameNames('attack');
type _AnimationFrames = Expect<Equal<typeof walkFrames, ReadonlyArray<'idle_0' | 'idle_1' | 'attack_0' | 'attack_1' | 'attack_2'>>>;
// @ts-expect-error - not a declared frame.
sheet.getFrame('run_0');
// @ts-expect-error - not a declared animation.
sheet.getAnimationFrameNames('walk');

void new Spritesheet(texture, {
  frames: { a: frame(0) },
  // @ts-expect-error - an animation may only reference declared frames.
  animations: { broken: ['a', 'missing'] },
});

declare const json: SpritesheetData;
const dynamicSheet = new Spritesheet(texture, json);
dynamicSheet.getFrame('whatever');

// ── AnimatedSprite ───────────────────────────────────────────────────────────
const hero = new AnimatedSprite(texture, { idle: { frames }, attack: { frames, repeat: 1 } });

type _HeroClips = Expect<Equal<typeof hero, AnimatedSprite<'idle' | 'attack'>>>;
hero.play('attack');
// @ts-expect-error - not a declared clip.
hero.play('jump');

const current = hero.currentClip;
type _CurrentClip = Expect<Equal<typeof current, 'idle' | 'attack' | null>>;
hero.onComplete.add(clip => {
  type _CompleteClip = Expect<Equal<typeof clip, 'idle' | 'attack'>>;
});
hero.onFrame.add((clip, index) => {
  type _FrameClip = Expect<Equal<typeof clip, 'idle' | 'attack'>>;
  void index;
});

// fromSpritesheet carries the sheet's animation names.
const fromSheet = AnimatedSprite.fromSpritesheet(sheet);
type _FromSheet = Expect<Equal<typeof fromSheet, AnimatedSprite<'idle' | 'attack'>>>;
// @ts-expect-error - not one of the sheet's animations.
fromSheet.play('walk');

// Untyped construction stays permissive, and typed sprites stay assignable.
const plain = new AnimatedSprite(texture);
plain.play('anything');
const asPlainSprite: AnimatedSprite = hero;
void asPlainSprite;

// ── Mutation keeps the declared names truthful ───────────────────────────────
hero.addClip('jump', { frames });
hero.removeClip('jump');
// @ts-expect-error - removing a declared clip would leave play('attack') typed but missing.
hero.removeClip('attack');
hero.setClips({ idle: { frames }, attack: { frames }, extra: { frames } });
// @ts-expect-error - a replacement table must keep every declared clip.
hero.setClips({ idle: { frames } });
plain.removeClip('anything');
plain.setClips({});

fromSheet.removeClip('walk');
// @ts-expect-error - declared by the sheet's animations.
fromSheet.removeClip('idle');

ui.addSprite('hover', { start: 1.3, end: 1.4 });
ui.removeSprite('hover');
// @ts-expect-error - removing a declared sprite would leave sprite('click') typed but missing.
ui.removeSprite('click');
ui.setSprites({ click: { start: 0, end: 0.1 }, confirm: { start: 0.2, end: 0.3 }, error: { start: 0.4, end: 0.5 } });
// @ts-expect-error - a replacement table must keep every declared sprite.
ui.setSprites({ click: { start: 0, end: 0.1 } });
dynamicSound.removeSprite('anything');

sheet.addFrame('extra', frame(80));
sheet.removeFrame('extra');
// @ts-expect-error - a declared frame cannot be removed.
sheet.removeFrame('idle_0');
sheet.parse({ frames: { extra: frame(96) } }, true);
// @ts-expect-error - a replacing parse must declare the typed frames.
sheet.parse({ frames: { extra: frame(96) } });
dynamicSheet.clear();
dynamicSheet.removeFrame('whatever');
