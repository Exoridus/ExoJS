import { Application, Color, FixedResolutionCanvasSizing, Scene, type Seconds } from '@codexo/exojs';
import { Keyboard } from '@codexo/exojs/input';
import { Sprite } from '@codexo/exojs/rendering';
import { assets } from '@codexo/exojs-assets';
import { startExample } from '@examples/runtime';

// #region guide:first-scene
class HelloWorldScene extends Scene {
  private sprite!: Sprite;
  private playing = true;

  override async load(): Promise<void> {
    const texture = await this.loader.load(assets.textures.jumperRabbit);
    this.sprite = new Sprite(texture);
  }

  override init(): void {
    this.sprite
      .setAnchor(0.5)
      .setScale(2)
      .setPosition(this.app.width / 2, this.app.height / 2);
    this.sprite.interactive = true;
    this.root.addChild(this.sprite);

    const toggle = (): void => {
      this.playing = !this.playing;
    };

    this.sprite.onPointerTap.add(toggle);
    this.inputs.onTrigger(Keyboard.Space, toggle);
  }

  override update(delta: Seconds): void {
    if (this.playing) {
      this.sprite.rotate(delta * 90);
    }
  }
}
// #endregion guide:first-scene

const app = new Application({
  scenes: { HelloWorldScene },
  canvas: {
    width: 1280,
    height: 720,
    mount: document.body,
    sizing: new FixedResolutionCanvasSizing(),
  },
  clearColor: new Color(38, 92, 112),
});

await startExample(app, () => app.start(HelloWorldScene));
