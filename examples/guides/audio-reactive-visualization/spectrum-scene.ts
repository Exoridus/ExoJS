// #region guide:spectrum-scene
import { Color, Scene } from '@codexo/exojs';
import { AudioAnalyser } from '@codexo/exojs/audio/dsp';
import { Graphics } from '@codexo/exojs/rendering';

export class SpectrumScene extends Scene {
  private analyser!: AudioAnalyser;
  private readonly bars: Graphics[] = [];
  private readonly levels = new Uint8Array(32);
  private readonly mapping = { bands: this.levels.length };

  override init(): void {
    this.analyser = this.track(new AudioAnalyser({ source: this.app.audio.music, fftSize: 1024 }));
    const ink = new Color(90, 180, 240);
    this.levels.forEach(() => {
      const bar = new Graphics();
      bar.fillColor = ink;
      bar.drawRectangle(0, -1, 1, 1);
      this.bars.push(bar);
      this.root.addChild(bar);
    });
  }

  override update(): void {
    this.analyser.getSpectrumLog(this.levels, this.mapping);
    const width = this.app.width / this.bars.length;

    for (let i = 0; i < this.bars.length; i++) {
      const height = (this.levels[i] / 255) * this.app.height * 0.6;
      this.bars[i].setPosition(i * width, this.app.height).setScale(Math.max(1, width - 2), height);
    }
  }
}
// #endregion guide:spectrum-scene
