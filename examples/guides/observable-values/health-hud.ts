// #region guide:health-hud
import { Application, Button, Color, Label, Observable, ProgressBar, Scene } from '@codexo/exojs';

class HealthHudScene extends Scene {
  private readonly health = new Observable(100);

  public override init(): void {
    const label = new Label('', { fontSize: 24 });
    const bar = new ProgressBar({ width: 240, height: 18 });
    const hit = new Button({ label: 'Take damage', width: 180, height: 44 });

    label.anchorIn(this.ui, 'top-left', 24, 24);
    bar.anchorIn(this.ui, 'top-left', 24, 64);
    hit.anchorIn(this.ui, 'top-left', 24, 108);
    this.ui.addChild(label, bar, hit);

    const drawHealth = (health: number): void => {
      label.text = `Health: ${health} / 100`;
      bar.value = health / 100;
    };

    // subscribe reports changes; seed the initial display explicitly.
    drawHealth(this.health.value);
    const unsubscribe = this.health.subscribe(drawHealth);
    this.track({ destroy: unsubscribe });
    this.track(this.health);

    hit.onClick.add(() => {
      this.health.value = Math.max(0, this.health.value - 10);
    });
  }
}
// #endregion guide:health-hud

// #region guide:bootstrap
const app = new Application({
  scenes: [HealthHudScene],
  canvas: { width: 800, height: 600, mount: 'body' },
  clearColor: new Color(21, 35, 52),
});
await app.start(HealthHudScene);
// #endregion guide:bootstrap

export { HealthHudScene };
