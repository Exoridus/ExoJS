import { Application, Color, FixedResolutionCanvasSizing, LoadingSceneTransition, Scene } from '@codexo/exojs';
import { Keyboard } from '@codexo/exojs/input';
import { Container, Graphics, Sprite, Text, Texture } from '@codexo/exojs/rendering';
import { assets } from '@codexo/exojs-assets';
import { startExample } from '@examples/runtime';

const sources = [
  assets.textures.spaceShipBlue.source,
  assets.textures.spaceEnemyRed.source,
  assets.textures.spaceBossRed.source,
  assets.textures.spaceMeteorBrown.source,
  assets.textures.spaceMeteorGrey.source,
  assets.textures.spaceLaserBlue.source,
];

class MenuScene extends Scene {
  override init(): void {
    const title = this.track(new Text('Tap or press Space to load the level', { fillColor: Color.white, fontSize: 40 }));

    title.setAnchor(0.5).setPosition(this.app.width / 2, this.app.height / 2);
    this.root.addChild(title);

    const enter = () => {
      void this.app.scenes.change(LevelScene, { transition });
    };

    this.track(this.app.input.onPointerTap.subscribe(enter));
    this.inputs.onTrigger(Keyboard.Space, enter);
  }
}

class LevelScene extends Scene {
  private textures: Texture[] = [];

  override async load(): Promise<void> {
    this.textures = await this.assets.load(sources.map(source => new Texture(source)));
    // Stands in for level generation: the overlay stays up until this scene is ready.
    await new Promise(resolve => setTimeout(resolve, 1200));
  }

  override init(): void {
    const [ship, enemy, boss, rock, meteor, laser] = this.textures;
    const hint = new Text('Tap or press Esc to return', { fillColor: Color.white, fontSize: 40 });
    this.root.addChild(
      new Sprite(ship).setAnchor(0.5).setScale(1.4).setPosition(640, 508),
      new Sprite(laser).setAnchor(0.5).setPosition(640, 360),
      new Sprite(boss).setAnchor(0.5).setScale(1.6).setPosition(640, 150),
      new Sprite(enemy).setAnchor(0.5).setPosition(940, 300),
      new Sprite(rock).setAnchor(0.5).setPosition(275, 225),
      new Sprite(meteor).setAnchor(0.5).setPosition(395, 400),
      hint.setAnchor(0.5).setPosition(640, 650),
    );

    const leave = () => {
      void this.app.scenes.change(MenuScene, { transition });
    };

    this.track(this.app.input.onPointerTap.subscribe(leave));
    this.inputs.onTrigger(Keyboard.Escape, leave);
  }
}

// #region guide:loading-overlay
// The transition is created once and reused. Each navigation builds its own overlay and
// destroys it when the new scene is committed, cancelled or failed.
const transition = new LoadingSceneTransition({
  createOverlay: () => {
    const background = new Graphics();
    const bar = new Graphics();
    const label = new Text('Loading', { fillColor: Color.white, fontSize: 40 });

    background.fillColor = new Color(11, 16, 20);
    background.drawRectangle(0, 0, 1, 1);
    bar.fillColor = new Color(136, 233, 126);
    bar.drawRectangle(0, 0, 1, 1);

    return {
      node: new Container().addChild(background, bar, label),
      update(_delta, rendering, progress) {
        const { left, top, width, height } = rendering.screenView.getBounds();
        const length = Math.min(width / 2, 480);
        const fraction = progress === undefined || progress.total === 0 ? 0 : progress.loaded / progress.total;

        background.setPosition(left, top).setScale(width, height);
        bar.setPosition(left + (width - length) / 2, top + height / 2).setScale(length * fraction, 10);
        label.setAnchor(0.5).setPosition(left + width / 2, top + height / 2 - 48);
        label.text = fraction === 1 ? 'Preparing level' : progress?.total ? `Loading ${progress.loaded} / ${progress.total}` : 'Loading';
      },
    };
  },
});
// #endregion guide:loading-overlay

const app = new Application({
  scenes: { MenuScene, LevelScene },
  canvas: { width: 1280, height: 720, mount: document.body, sizing: new FixedResolutionCanvasSizing() },
  clearColor: new Color(18, 24, 29),
});

await startExample(app, () => app.start(MenuScene));
