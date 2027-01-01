// #region guide:basic-hud
import { Application, Color, Scene } from '@codexo/exojs';
import { Button, Label, ProgressBar } from '@codexo/exojs/ui';

class HudScene extends Scene {
  override init(): void {
    const score = new Label('Score: 0', { fontSize: 24 });
    const health = new ProgressBar({ width: 310, height: 28, value: 1 });
    const damage = new Button({ label: 'Take damage', width: 240, height: 88, fontSize: 28 });

    score.anchorIn(this.ui, 'top-left', 20, 20);
    health.anchorIn(this.ui, 'top-left', 20, 56);
    damage.anchorIn(this.ui, 'bottom-right', -20, -20);
    damage.onClick.add(() => {
      health.value = Math.max(0, health.value - 0.1);
    });
    this.ui.addChild(score, health, damage);
  }
}

const app = new Application({
  scenes: { HudScene },
  canvas: { width: 800, height: 450, mount: 'body' },
  clearColor: new Color(20, 24, 32),
});

await app.start(HudScene);
// #endregion guide:basic-hud
