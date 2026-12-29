import { Application, Color, FixedResolutionCanvasSizing, Scene } from '@codexo/exojs';
import { ActionMap, ButtonAction, Keyboard } from '@codexo/exojs/input';
import { type Rectangle } from '@codexo/exojs/math';
import { AnimatedSprite, Graphics, Spritesheet } from '@codexo/exojs/rendering';
import { assets } from '@codexo/exojs-assets';
import { startExample } from '@examples/runtime';

class FrameAnimationScene extends Scene {
  private sprite!: AnimatedSprite;
  private frames: Rectangle[] = [];
  private readonly ground = this.track(new Graphics());
  private readonly actions = new ActionMap({ pause: new ButtonAction(Keyboard.Space) });

  override async load(): Promise<void> {
    const [texture, data] = await Promise.all([
      this.loader.load(assets.textures.platformerCharactersImage),
      this.loader.load(assets.atlases.platformerCharacters),
    ]);

    if (this.lifecycleSignal.aborted) {
      return;
    }

    const sheet = new Spritesheet(texture, data);

    this.track({ destroy: () => sheet.clear() });
    this.frames = ['character_green_walk_a', 'character_green_walk_b'].map(name => sheet.getFrame(name));
    this.sprite = new AnimatedSprite(texture, { walk: { frames: this.frames, fps: 8 } }).setAnchor(0.5, 1).play('walk');
  }

  override init(): void {
    this.root.addChild(this.ground, this.sprite);
    this.sprite.interactive = true;
    this.sprite.onPointerTap.add(() => this.pause());
    this.inputs.attach(this.actions);
    const baseline = this.app.height / 2 + 160;
    this.sprite.setPosition(this.app.width / 2, baseline).setScale(2.5);
    this.ground.lineColor = new Color(134, 155, 141);
    this.ground.lineWidth = 3;
    this.ground.drawLine(416, baseline, 864, baseline);
  }

  private pause(): void {
    if (this.sprite.playing) {
      this.sprite.pause();
    } else {
      this.sprite.resume();
    }
  }

  override update(): void {
    if (this.actions.pause.pressed) {
      this.pause();
    }
  }
}

const app = new Application({
  scenes: { FrameAnimationScene },
  canvas: { width: 1280, height: 720, mount: document.body, sizing: new FixedResolutionCanvasSizing() },
  clearColor: new Color(239, 244, 227),
});

await startExample(app, () => app.start(FrameAnimationScene));
