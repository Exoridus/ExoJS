// #region guide:pause-scene
import { Application, Color, Scene, SceneAvailability, type Seconds } from '@codexo/exojs';
import { type Tween } from '@codexo/exojs/animation';
import { Keyboard } from '@codexo/exojs/input';
import { BlurFilter, Graphics } from '@codexo/exojs/rendering';
import { Label, Panel } from '@codexo/exojs/ui';

class GameScene extends Scene {
  private readonly player = new Graphics();
  private blur!: BlurFilter;
  private blurIn!: Tween<BlurFilter>;
  private pausePanel!: Panel;

  override init(): void {
    this.player.fillColor = new Color(90, 175, 240);
    this.player.drawRectangle(-180, -15, 360, 30).setPosition(this.app.width / 2, this.app.height / 2);
    this.root.addChild(this.player);

    this.blur = this.track(new BlurFilter({ strength: 0 }));
    this.blurIn = this.tweens.create(this.blur, { when: SceneAvailability.Paused }).to({ strength: 3 }, 0.35);
    this.pausePanel = new Panel({ width: 260, height: 90, cornerRadius: 12, color: new Color(0, 0, 0, 0.7) });
    this.pausePanel.anchorIn(this.ui, 'center');
    const label = new Label('PAUSED', { fontSize: 36 });

    label.setPosition((this.pausePanel.uiWidth - label.uiWidth) / 2, (this.pausePanel.uiHeight - label.uiHeight) / 2);
    this.pausePanel.addChild(label);
    this.pausePanel.visible = false;
    this.ui.addChild(this.pausePanel);
    this.track(this.app.input.onPointerTap.subscribe(() => this.togglePause()));
    this.inputs.onStart(Keyboard.Escape, () => this.togglePause(), { when: SceneAvailability.Always });
  }

  override update(delta: Seconds): void {
    this.player.rotate(90 * delta);
  }

  // #region guide:pause-scene-detail
  private togglePause(): void {
    if (this.paused) {
      this.app.scenes.resume();
      this.blurIn.stop();
      this.root.clearFilters();
      this.pausePanel.visible = false;
    } else {
      this.app.scenes.pause();
      this.blur.strength = 0;
      this.root.filters = [this.blur];
      this.blurIn.play();
      this.pausePanel.visible = true;
    }
  }
  // #endregion guide:pause-scene-detail
}

const app = new Application({
  scenes: { GameScene },
  canvas: { width: 800, height: 450, mount: document.body, tabIndex: 0 },
  clearColor: new Color(20, 24, 34),
});

await app.start(GameScene);
// #endregion guide:pause-scene
