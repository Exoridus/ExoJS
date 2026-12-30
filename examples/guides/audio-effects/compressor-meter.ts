import { Color, Scene } from '@codexo/exojs';
import { CompressorEffect } from '@codexo/exojs/audio/dsp';
import { Graphics } from '@codexo/exojs/rendering';

class MeterScene extends Scene {
  private readonly compressor = this.track(new CompressorEffect({ threshold: -20, ratio: 8 }));
  private readonly meter = new Graphics();

  // #region guide:compressor-meter
  override init(): void {
    const bus = this.app.audio.music;

    const detach = (): void => {
      bus.removeEffect(this.compressor);
    };

    this.onActivate.add(() => bus.addEffect(this.compressor));
    this.onSuspend.add(detach);
    this.lifecycleSignal.addEventListener('abort', detach, { once: true });

    this.meter.fillColor = Color.cyan;
    this.meter.drawRectangle(0, -1, 16, 1).setPosition(20, 140);
    this.root.addChild(this.meter);
  }

  override update(): void {
    this.meter.scale.y = Math.min(120, Math.abs(this.compressor.reduction) * 10);
  }
  // #endregion guide:compressor-meter
}

export { MeterScene };
