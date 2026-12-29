import { Application, Color, FixedResolutionCanvasSizing, Scene, type Seconds } from '@codexo/exojs';
import { Graphics, type RenderingContext } from '@codexo/exojs/rendering';
import { Label, ProgressBar } from '@codexo/exojs/ui';

/**
 * A screen-fixed HUD on `scene.ui` sits above the world automatically - no
 * separate overlay scene or stack. The world (a spinning arc) is drawn from
 * `scene.root`; the HUD (a label + a live health bar) lives on `scene.ui` and
 * is auto-rendered on top.
 */
// #region guide:hud-scene
class GameScene extends Scene {
  private angle = 0;
  private time = 0;
  private ring!: Graphics;
  private health!: ProgressBar;

  override init(): void {
    this.ring = new Graphics();

    const title = new Label('HUD Overlay', { fontSize: 22 });
    title.anchorIn(this.ui, 'top-left', 18, 14);
    this.ui.addChild(title);

    this.health = new ProgressBar({ width: 240, height: 12, value: 1 });
    this.health.anchorIn(this.ui, 'top-left', 18, 48);
    this.ui.addChild(this.health);
  }

  override update(delta: Seconds): void {
    this.angle += delta * 90;
    this.time += delta;
    this.health.value = (Math.sin(this.time) + 1) / 2;
  }

  override draw(context: RenderingContext): void {
    const app = this.app;
    const { width, height } = app;

    this.ring.clear();
    this.ring.lineWidth = 20;
    this.ring.lineColor = new Color(90, 180, 255);
    this.ring.drawArc(width / 2, height / 2, 160, 0, (this.angle * Math.PI) / 180);
    context.render(this.ring);
  }
}
// #endregion guide:hud-scene

// #region guide:hud-app
const app = new Application({
  scenes: { GameScene },
  canvas: {
    width: 1280,
    height: 720,
    mount: document.body,
    sizing: new FixedResolutionCanvasSizing(),
  },
  clearColor: new Color(20, 32, 58),
});

void app.start(GameScene);
// #endregion guide:hud-app
