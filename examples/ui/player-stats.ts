import { Application, bindProperty, Color, FixedResolutionCanvasSizing, Observable, Scene } from '@codexo/exojs';
import { Button, Label, ProgressBar, Stack } from '@codexo/exojs/ui';
import { startExample, unitsPerCssPixel } from '@examples/runtime';

// #region guide:player-stats
class PlayerStatsScene extends Scene {
  // One struct holds the state; the HUD below is bound to it once and never
  // updated by hand.
  private readonly player = Observable.struct({
    name: 'Hero',
    health: 100,
    stats: Observable.struct({ ammo: 30, level: 1 }),
  });

  private hud!: Stack;

  override init(): void {
    const player = this.player;
    const { stats } = player;
    this.hud = new Stack({ spacing: 12 });
    const level = new Label('', { fontSize: 26, fontWeight: '600' });
    const health = new ProgressBar({ width: 320, height: 14 });
    const summary = new Label('', { fontSize: 18 });
    const status = new Label('', { fontSize: 16 });
    const commands = new Stack({ direction: 'row', spacing: 8 });

    bindProperty(level, 'text', () => `${player.name} | Level ${stats.level}`);
    bindProperty(health, 'value', () => player.health / 100);
    bindProperty(summary, 'text', () => `${player.health} HP | ${stats.ammo} Ammo`);
    // The reader tracks only the observable branches it actually reads.
    bindProperty(status, 'text', () =>
      player.health === 0 ? 'Down: level up to recover' : stats.ammo === 0 ? 'Out of ammo: reload' : 'Ready',
    );

    commands.addItem(
      this.command('Fire', () => {
        if (stats.ammo > 0 && player.health > 0) {
          stats.ammo--;
        }
      }),
    );
    commands.addItem(this.command('Reload', () => (stats.ammo = 30)));
    commands.addItem(this.command('Take hit', () => (player.health = Math.max(0, player.health - 15))));
    // Public reactions share this batch; visual bindings coalesce until their next demand.
    commands.addItem(
      this.command('Level up', () =>
        Observable.batch(() => {
          stats.level++;
          stats.ammo = 30;
          player.health = 100;
        }),
      ),
    );

    this.hud.addItem(level);
    this.hud.addItem(health);
    this.hud.addItem(summary);
    this.hud.addItem(status);
    this.hud.addItem(commands);
    this.ui.addChild(this.hud);
  }

  override update(): void {
    const scale = unitsPerCssPixel(this.app, this.app.canvas as HTMLCanvasElement);
    const k = Math.min(scale, this.app.width / 584, this.app.height / 204);
    this.ui.uiScale = k;
    this.hud.setPosition((this.app.width / k - 552) / 2, (this.app.height / k - 180) / 2);
  }

  private command(label: string, onClick: () => void): Button {
    const button = new Button({ label, width: 132, height: 40, fontSize: 14 });

    button.onClick.add(onClick);

    return button;
  }
}
// #endregion guide:player-stats

const app = new Application({
  scenes: { PlayerStatsScene },
  canvas: { width: 1280, height: 720, mount: document.body, sizing: new FixedResolutionCanvasSizing() },
  clearColor: new Color(12, 18, 26),
});

await startExample(app, () => app.start(PlayerStatsScene));
