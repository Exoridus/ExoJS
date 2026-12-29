import type { Scene } from '@codexo/exojs';
import { SceneAvailability } from '@codexo/exojs';
import type { AudioGenerator, AudioSystem, Music, Playable, SoundPlayOptions } from '@codexo/exojs/audio';
import { Sound } from '@codexo/exojs/audio';

declare const system: AudioSystem;
declare const scene: Scene['audio'];
declare const sound: Sound;
declare const music: Music;
declare const generator: AudioGenerator;
declare const unknownSource: Playable;

const options = { startAt: 12.5, late: 'skip', time: 0.25, replace: true } satisfies SoundPlayOptions;
const direct = system.play(sound, options);
const owned = scene.play(sound, { ...options, when: SceneAvailability.Active });

if ('seek' in direct) {
  direct.seek(1);
  direct.time = 0.5;
  direct.pause();
  direct.resume();
  direct.loop = true;
}

if ('seek' in owned) {
  owned.seek(1);
  owned.pause();
  owned.playbackRate = 2;
}

system.play(sound, { startAt: 0, late: 'start-now' });
scene.play(sound, { startAt: 1, when: SceneAvailability.Paused });

// @ts-expect-error An already-ended Sound result still needs a capability check.
direct.seek(0);
// @ts-expect-error Source-offset seconds and an audio deadline are numeric values.
system.play(sound, { startAt: '12.5' });
// @ts-expect-error Only the two explicit late policies are supported.
scene.play(sound, { startAt: 12.5, late: 'seek-ahead' });
// @ts-expect-error Scene availability is not the AudioContext deadline.
scene.play(sound, { when: 12.5 });
// @ts-expect-error Decoded Sound scheduling does not promise media-element scheduling.
system.play(music, { startAt: 12.5 });
// @ts-expect-error Scene media-element playback has no decoded-buffer deadline option.
scene.play(music, { startAt: 12.5 });
// @ts-expect-error Generators do not gain this decoded Sound contract.
system.play(generator, { startAt: 12.5 });
// @ts-expect-error A generic Playable carries no Sound-specific scheduling promise.
scene.play(unknownSource, { startAt: 12.5 });
// @ts-expect-error An absolute deadline belongs to one play, not the asset's construction defaults.
new Sound(null, { startAt: 12.5 });

export { options };
