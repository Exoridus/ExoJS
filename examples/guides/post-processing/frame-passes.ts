import { Color, Scene } from '@codexo/exojs';
import { BloomFilter, FilterPass, Graphics } from '@codexo/exojs/rendering';

// #region guide:frame-passes
class GlowingScene extends Scene {
  override init(): void {
    const beacon = new Graphics();
    beacon.fillColor = Color.white;
    beacon.drawCircle(this.app.width / 2, this.app.height / 2, 28);
    this.root.addChild(beacon);

    const bloom = this.track(new BloomFilter({ threshold: 0.7, intensity: 1.3, strength: 10 }));
    const passes = this.app.framePasses;
    const pass = this.track(new FilterPass(this.app.frameTexture, bloom));

    this.onActivate.add(() => passes.addPass(pass));
    this.onSuspend.add(() => passes.removePass(pass));
    this.lifecycleSignal.addEventListener('abort', () => passes.removePass(pass), { once: true });
  }
}
// #endregion guide:frame-passes

export { GlowingScene };
