import { type Application } from '@codexo/exojs';
import { AudioBus, LowpassFilter, type Sound } from '@codexo/exojs/audio';
import {
  AutoWahEffect,
  BitCrusherEffect,
  CompressorEffect,
  ConvolutionEffect,
  DelayEffect,
  DistortionEffect,
  DuckingEffect,
  FlangerEffect,
  GranularEffect,
  LimiterEffect,
  PhaserEffect,
  PingPongDelayEffect,
  PitchShiftEffect,
  ReverbEffect,
  RingModulatorEffect,
  TremoloEffect,
  VocoderEffect,
} from '@codexo/exojs/audio/dsp';

// #region guide:connect-effects
export const connectEffects = (application: Application) => {
  const compressor = new CompressorEffect({ threshold: -20, ratio: 8 });
  const reverb = new ReverbEffect({ wet: 0.3 });
  const delay = new DelayEffect({ delaySeconds: 0.25, wet: 0.2, feedback: 0.4 });

  application.audio.master.addEffect(compressor);
  application.audio.master.addEffect(reverb);
  application.audio.sound.addEffect(delay);

  return { compressor, reverb, delay };
};
// #endregion guide:connect-effects

// #region guide:compress-mix
export const compressMix = (application: Application) => {
  const compressor = new CompressorEffect({
    threshold: -24, // dBFS. signals above this get compressed
    ratio: 12, // 1:1 = no compression, 20:1 = near-limiting
    attack: 0.003, // seconds. how fast compression kicks in
    release: 0.25, // seconds. how fast it lets go
    knee: 30, // dB. softens the threshold transition
  });

  application.audio.master.addEffect(compressor);

  return compressor;
};
// #endregion guide:compress-mix

// #region guide:duck-music
export const duckMusic = (application: Application) => {
  const voiceBus = new AudioBus('voice-over', { parent: application.audio.master });
  application.audio.registerBus(voiceBus);

  const ducker = new DuckingEffect({
    sidechain: voiceBus,
    threshold: -30, // dBFS. sidechain level that triggers ducking
    ratio: 6, // gain reduction ratio
    attackMs: 25, // how fast ducking engages
    releaseMs: 260, // how fast audio recovers after sidechain drops
  });

  application.audio.music.addEffect(ducker);

  return { voiceBus, ducker };
};
// #endregion guide:duck-music

// #region guide:distort-sound
export const distortSound = (application: Application) => {
  const dist = new DistortionEffect({ drive: 0.6, tone: 0.7, wet: 0.8 });
  application.audio.sound.addEffect(dist);

  return dist;
};
// #endregion guide:distort-sound

// #region guide:phase-music
export const phaseMusic = (application: Application) => {
  const phaser = new PhaserEffect({ stages: 6, rateHz: 0.3, depth: 0.8, feedback: 0.4, wet: 0.6 });
  application.audio.music.addEffect(phaser);

  return phaser;
};
// #endregion guide:phase-music

// #region guide:flange-sound
export const flangeSound = (application: Application) => {
  const flanger = new FlangerEffect({ delayMs: 3, depthMs: 2, rateHz: 0.25, feedback: 0.5, wet: 0.5 });
  application.audio.sound.addEffect(flanger);

  return flanger;
};
// #endregion guide:flange-sound

// #region guide:pulse-volume
export const pulseVolume = (application: Application) => {
  const tremolo = new TremoloEffect({ rateHz: 5, depth: 0.7, autoPan: true });
  application.audio.music.addEffect(tremolo);

  return tremolo;
};
// #endregion guide:pulse-volume

// #region guide:modulate-sound
export const modulateSound = (application: Application) => {
  const ringMod = new RingModulatorEffect({ frequency: 220, waveform: 'sine', wet: 0.8 });
  application.audio.sound.addEffect(ringMod);

  return ringMod;
};
// #endregion guide:modulate-sound

// #region guide:apply-wah
export const applyWah = (application: Application) => {
  const wah = new AutoWahEffect({ baseFrequency: 300, sensitivity: 2500, q: 5, wet: 0.8 });
  application.audio.sound.addEffect(wah);

  return wah;
};
// #endregion guide:apply-wah

// #region guide:bounce-delay
export const bounceDelay = (application: Application) => {
  const pingPong = new PingPongDelayEffect({ delayTime: 0.3, feedback: 0.5, wet: 0.5 });
  application.audio.music.addEffect(pingPong);

  return pingPong;
};
// #endregion guide:bounce-delay

// #region guide:limit-mix
export const limitMix = (application: Application) => {
  const limiter = new LimiterEffect({ threshold: -3, release: 0.1 });
  application.audio.master.addEffect(limiter);

  return limiter;
};
// #endregion guide:limit-mix

// #region guide:convolve-mix
export const convolveMix = (application: Application, hall: Sound) => {
  const convReverb = new ConvolutionEffect({ impulse: hall, wet: 0.6 });
  application.audio.master.addEffect(convReverb);

  return convReverb;
};
// #endregion guide:convolve-mix

// #region guide:create-worklets
export const createWorklets = (modulatorBus: AudioBus) => {
  // Granular pitch shifting (0.25x to 4x)
  const shifter = new PitchShiftEffect({ pitch: 1.2, wet: 1 });

  // Cross-synthesis between a carrier signal and a modulator bus
  const vocoder = new VocoderEffect({ modulator: modulatorBus, numBands: 14 });

  // Slices input into short grains with random pitch and time offset
  const granular = new GranularEffect({ grainSize: 0.05, density: 50, wet: 1 });

  // Lo-fi bit-depth and sample-rate reduction
  const crusher = new BitCrusherEffect({ bits: 4, frequencyReduction: 0.3, wet: 0.8 });

  return { shifter, vocoder, granular, crusher };
};
// #endregion guide:create-worklets

// #region guide:play-wind
export const playWind = (application: Application, wind: Sound) => {
  const ambientBus = new AudioBus('ambient', { parent: application.audio.master });
  application.audio.registerBus(ambientBus);

  const reverb = new ReverbEffect({ wet: 0.6, durationSeconds: 3 });
  const lowpass = new LowpassFilter({ frequency: 800 });
  ambientBus.addEffect(reverb);
  ambientBus.addEffect(lowpass);
  const voice = application.audio.play(wind, { bus: ambientBus, loop: true });

  return () => {
    voice.stop();
    application.audio.unregisterBus(ambientBus);
    lowpass.destroy();
    reverb.destroy();
  };
};
// #endregion guide:play-wind
