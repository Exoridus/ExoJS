import { type Application, Time } from '@codexo/exojs';
import { AudioBus, type Music, type Sound, type Voice } from '@codexo/exojs/audio';

// #region guide:play-on-unlock
export const playOnUnlock = (application: Application, music: Sound) => {
  application.audio.onUnlock.add(() => application.audio.play(music, { loop: true }));
};
// #endregion guide:play-on-unlock

// #region guide:adjust-voice
export const adjustVoice = (application: Application, sound: Sound) => {
  // Per-play overrides (bus, volume, loop, playbackRate, detune, time, muted)
  const voice = application.audio.play(sound, { volume: 0.5, loop: true, playbackRate: 1.2 });

  voice.volume = 0.8; // live volume, range [0, 1]
  voice.fade(0.2, Time.seconds(0.5)); // ramp volume to 0.2 over 0.5s (no stop)

  return voice;
};
// #endregion guide:adjust-voice

// #region guide:compare-sources
export const compareSources = (application: Application, track: Music, sound: Sound) => {
  // Both a SoundVoice and a Music voice are
  // Seekable + Pausable + Loopable + RatePitched + Spatializable.
  const streamVoice = application.audio.play(track, { loop: true });

  streamVoice.seek(10); // Seekable: jump to 10s
  streamVoice.loop = false; // Loopable
  streamVoice.playbackRate = 1.5; // RatePitched: 0.1..20
  streamVoice.detune = 1200; // RatePitched: cents (one octave up)
  streamVoice.pause(); // Pausable
  streamVoice.resume();

  const soundVoice = application.audio.play(sound);

  if ('seek' in soundVoice) {
    soundVoice.seek(0.5); // narrowed to the full SoundVoice surface
  }

  return { streamVoice, soundVoice };
};
// #endregion guide:compare-sources

// #region guide:fade-voice
export const fadeVoice = (voice: Voice, stop: boolean) => {
  if (stop) {
    voice.stop(Time.seconds(0.8));
  } else {
    voice.fade(0.7, Time.seconds(0.5));
  }
};
// #endregion guide:fade-voice

// #region guide:limit-polyphony
export const limitPolyphony = (application: Application, gunshot: Sound) => {
  gunshot.poolSize = 24;

  return () => application.audio.play(gunshot);
};
// #endregion guide:limit-polyphony

// #region guide:vary-pitch
export const varyPitch = (application: Application, sound: Sound) => {
  const cents = Math.random() * 300 - 150; // -150 to +150 cents
  application.audio.play(sound, { playbackRate: Math.pow(2, cents / 1200) });
};
// #endregion guide:vary-pitch

// #region guide:route-dialogue
export const routeDialogue = (application: Application, sound: Sound) => {
  const voiceBus = new AudioBus('voice-over', { parent: application.audio.master });
  application.audio.registerBus(voiceBus);

  return application.audio.play(sound, { bus: voiceBus });
};
// #endregion guide:route-dialogue

// #region guide:play-impact
export const playImpact = (application: Application, sound: Sound) => {
  sound.addSprite('impact', { start: 0.5, end: 0.8 });
  sound.addSprite('whoosh', { start: 1.2, end: 1.6, loop: true });

  // `sprite(name)` is the playback side: it returns a `Sound` over that window.
  application.audio.play(sound.sprite('impact'));
};
// #endregion guide:play-impact
