import { Scene } from '@codexo/exojs';
import { BeatDetector } from '@codexo/exojs/audio/music';
import { Text } from '@codexo/exojs/rendering';

class DetectorScene extends Scene {
  private detector!: BeatDetector;
  private readonly label = new Text('Listening...');

  // #region guide:detector-teardown
  override init(): void {
    this.detector = this.track(new BeatDetector({ source: this.app.audio.music }));
    this.ui.addChild(this.label);
  }
  // #endregion guide:detector-teardown

  // #region guide:tempo-readout
  override update(): void {
    const bpm = this.detector.tempo;
    this.label.text = bpm > 0 ? `${Math.round(bpm)} BPM (${this.detector.confidence.toFixed(2)} confidence)` : 'Listening...';
  }
  // #endregion guide:tempo-readout
}

export { DetectorScene };
