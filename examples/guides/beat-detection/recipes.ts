import { type Application } from '@codexo/exojs';
import { type Music } from '@codexo/exojs/audio';
import { BeatDetector } from '@codexo/exojs/audio/music';

// #region guide:detect-mix
export const detectMix = (application: Application, track: Music) => {
  application.audio.play(track, { loop: true });

  const detector = new BeatDetector();
  detector.source = application.audio.music; // the bus the track plays through

  return detector;
};
// #endregion guide:detect-mix

// #region guide:detect-track
export const detectTrack = (application: Application, track: Music) => {
  const voice = application.audio.play(track, { loop: true });
  const detector = new BeatDetector({ source: voice });

  return detector;
};
// #endregion guide:detect-track

// #region guide:watch-tempo
export const watchTempo = (detector: BeatDetector) => {
  detector.onTempoChange.add((newBpm, oldBpm) => {
    console.log(`Tempo changed from ${oldBpm} to ${newBpm} BPM`);
  });
};
// #endregion guide:watch-tempo

// #region guide:pulse-on-beat
export const pulseOnBeat = (detector: BeatDetector, particleBurst: { reset(): void }) => {
  const visualState = { pulse: 0 };

  detector.onBeat.add(info => {
    visualState.pulse = 0.3;
    particleBurst.reset();
  });

  return visualState;
};
// #endregion guide:pulse-on-beat

// #region guide:flash-on-bar
export const flashOnBar = (detector: BeatDetector) => {
  const visualState = { barFlash: 0 };

  detector.onDownbeat.add(info => {
    visualState.barFlash = 0.5;
  });

  return visualState;
};
// #endregion guide:flash-on-bar

// #region guide:inspect-beat
export const inspectBeat = (detector: BeatDetector) => {
  detector.onBeat.add(info => {
    if (info.isDownbeat) {
      // big effect on beat 1
    } else if (info.meterKnown && info.beatInBar === 3) {
      // secondary emphasis on beat 3
    }
  });
};
// #endregion guide:inspect-beat

// #region guide:set-meter
export const setMeter = (detector: BeatDetector) => {
  detector.manualMeter = { cyclePulses: 3, phasePulses: 0, denominator: 4 };
  // The next epoch anchors phase 0 to its first tracked beat.
  detector.manualMeter = { cyclePulses: 3 }; // known cycle, unknown phase
  // Return to automatic interpretation.
  detector.manualMeter = null;
};
// #endregion guide:set-meter

// #region guide:configure-detector
export const configureDetector = (application: Application) => {
  const detector = new BeatDetector({
    minBpm: 50, // minimum detectable tempo
    maxBpm: 300, // maximum detectable tempo
    fftSize: 2048, // internal FFT window
    hopSize: 512, // samples between successive FFTs
    fastTempoWindowSec: 2.5, // short tempogram window (reacts to tempo changes)
    stableTempoWindowSec: 8, // long tempogram window (holds the grid steady)
    acfIntervalHops: 15, // hops between tempogram recomputations
    minSettlingMs: 400, // warm-up before the first (provisional) beat
    emitProvisionalBeats: true, // emit early provisional beats for visual reactivity
    melBands: 24, // mel filterbank bands
    enableTimeSignatureDetection: true, // estimate a three-/four-pulse cycle, otherwise unknown
    source: application.audio.music, // initial source: bus or Voice (optional)
  });

  return detector;
};
// #endregion guide:configure-detector
