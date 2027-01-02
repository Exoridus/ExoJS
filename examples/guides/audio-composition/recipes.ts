import { type Scene } from '@codexo/exojs';
import { AudioEmitterComponent, type AudioSystem, BiquadEffect, LowpassFilter, type Sound, type Voice } from '@codexo/exojs/audio';
import { BitCrusherEffect, DelayEffect } from '@codexo/exojs/audio/dsp';
import { Container } from '@codexo/exojs/rendering';

// #region guide:compare-inserts
export const compareInserts = (audio: AudioSystem, sound: Sound) => {
  const tone = new LowpassFilter({ frequency: 1800 });
  const echo = new DelayEffect({ delaySeconds: 0.15, feedback: 0.2, wet: 0.3 });
  sound.effects = [tone];

  const normal = audio.play(sound);
  const extended = audio.play(sound, { effects: [...sound.effects, echo] });
  const withoutInserts = audio.play(sound, { effects: [] });
};
// #endregion guide:compare-inserts

// #region guide:adjust-filter
export const adjustFilter = (voice: Voice) => {
  const filter = voice.effects.find(effect => effect instanceof BiquadEffect);

  if (filter instanceof BiquadEffect) {
    filter.frequency = 600;
    // Removing a default-created runtime also destroys its private graph.
    voice.removeEffect(filter);
  }
};
// #endregion guide:adjust-filter

// #region guide:attach-engine
export const attachEngine = (scene: Scene, engine: Sound, warning: Sound) => {
  const machine = new Container();
  scene.root.addChild(machine);
  const muffled = new LowpassFilter({ frequency: 700 });
  const emitter = machine.addComponent(
    new AudioEmitterComponent(engine, {
      effects: [muffled],
      loop: true,
      volume: 0.3,
      refDistance: 100,
    }),
  );

  const running = emitter.play();
  const alarm = emitter.play(warning, { loop: false, effects: [] });
  machine.setPosition(240, 160);
  emitter.enabled = false; // Ends both plays; enabling it again does not restart them.
};
// #endregion guide:attach-engine

// #region guide:prepare-sound
export const prepareSound = async (audio: AudioSystem, sound: Sound) => {
  const crusher = new BitCrusherEffect({ bits: 5, wet: 0.6 });
  const abort = new AbortController();
  const prepared = audio.prepare(sound, { effects: [crusher], signal: abort.signal });

  try {
    await prepared.ready;
    const voice = prepared.start(); // Exactly prepared.voice, with these installed inserts.
    voice.volume = 0.4;
  } catch (error) {
    prepared.cancel();

    throw error;
  }
};
// #endregion guide:prepare-sound
