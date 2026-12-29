import { SceneAvailability, Time } from '@codexo/exojs';
import {
  AudioEmitterComponent,
  type AudioEmitterOptions,
  AudioGenerator,
  type AudioInput,
  BiquadEffect,
  type MediaAudio,
  type Pausable,
  type Playable,
  type RatePitched,
  type Seekable,
  type Sound,
  type Voice,
} from '@codexo/exojs/audio';
import { Container } from '@codexo/exojs/rendering';

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
const assertType = <T extends true>(): T => true as T;

declare const sound: Sound;
declare const media: MediaAudio;
declare const custom: Playable;
declare const input: AudioInput;

const definition = new BiquadEffect({ frequency: 900 });
const options: AudioEmitterOptions = { effects: [definition], volume: 0.4, when: SceneAvailability.Active };
const node = new Container();
const emitter = node.addComponent(new AudioEmitterComponent(sound, options));
const soundVoice = emitter.play({ effects: undefined });

if ('seek' in soundVoice) {
  soundVoice.seek(1);
  soundVoice.pause();
  soundVoice.loop = true;
  soundVoice.playbackRate = 2;
}

assertType<Equal<typeof soundVoice.effectsReady, Promise<void>>>();
assertType<Equal<typeof soundVoice.processedOutput, AudioNode>>();

const mediaEmitter = new AudioEmitterComponent(media);
const mediaVoice = mediaEmitter.play();

mediaVoice.seek(2);
mediaVoice.pause();
mediaVoice.loop = true;
mediaVoice.detune = 30;

const generator = new AudioGenerator();
const generated = emitter.play(generator);

if ('pause' in generated) {
  const pitched: Voice & Pausable & RatePitched = generated;

  pitched.playbackRate = 1.5;
}

const perCallMedia: Voice & Seekable = emitter.play(media);
const generic: Voice = emitter.play(custom);

void [perCallMedia, generic];
emitter.stopAll(Time.seconds(0.1));
emitter.options.effects = [];
emitter.source = sound;

// @ts-expect-error The node emitter accepts playable assets, not microphone acquisition.
new AudioEmitterComponent(input);
// @ts-expect-error A generator voice has no seek capability.
generated.seek(1);
// @ts-expect-error Runtime insert lists are readonly.
soundVoice.effects.push(definition);
// @ts-expect-error Fade durations require Seconds.
emitter.stopAll(1);
