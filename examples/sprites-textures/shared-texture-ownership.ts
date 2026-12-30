import { Application, Color, FixedResolutionCanvasSizing, Scene } from '@codexo/exojs';
import { Keyboard } from '@codexo/exojs/input';
import { ScaleModes, Sprite, Text, Texture } from '@codexo/exojs/rendering';
import { assets } from '@codexo/exojs-assets';
import { startExample } from '@examples/runtime';

const source = assets.textures.pixelGrid128.source;

const report = (scene: Scene): string => {
  const row = scene.app.loader.inspect().find(asset => asset.aliases.includes(source));
  const owners = row?.owners.map(owner => owner.kind).join(', ') ?? 'none';

  return `${row?.state ?? 'not requested'} | claims: ${row?.claims ?? 0} | owners: ${owners}`;
};

// #region guide:shared-texture
class FirstScene extends Scene {
  private readonly status = this.track(new Text('', { fillColor: Color.white, fontSize: 24 }));

  override init(): void {
    // Two textures name one file. They share one decoded image and keep their own sampler.
    const crisp = new Sprite(new Texture(source, { scaleMode: ScaleModes.Nearest }));
    const smooth = new Sprite(new Texture(source, { scaleMode: ScaleModes.Linear }));

    crisp
      .setAnchor(0.5)
      .setScale(3)
      .setPosition(this.app.width * 0.3, 400);
    smooth
      .setAnchor(0.5)
      .setScale(3)
      .setPosition(this.app.width * 0.7, 400);
    this.status.setPosition(80, 60);
    this.root.addChild(crisp, smooth, this.status);

    const change = (): void => {
      void this.app.scenes.change(SecondScene);
    };

    this.inputs.onTrigger(Keyboard.Space, change);
    crisp.interactive = true;
    crisp.onPointerTap.add(change);
    smooth.interactive = true;
    smooth.onPointerTap.add(change);
  }

  override update(): void {
    this.status.text = `First scene (tap a grid or press Space)\n${report(this)}`;
  }
}

class SecondScene extends Scene {
  private readonly status = this.track(new Text('', { fillColor: Color.white, fontSize: 24 }));

  override init(): void {
    // The first scene has ended and released its claims; this scene's own claim keeps the image resident.
    const sprite = new Sprite(source)
      .setAnchor(0.5)
      .setScale(3)
      .setPosition(this.app.width / 2, 400);

    this.status.setPosition(80, 60);
    this.root.addChild(sprite, this.status);

    const change = (): void => {
      void this.app.scenes.change(FirstScene);
    };

    this.inputs.onTrigger(Keyboard.Space, change);
    sprite.interactive = true;
    sprite.onPointerTap.add(change);
  }

  override update(): void {
    this.status.text = `Second scene (tap a grid or press Space)\n${report(this)}`;
  }
}
// #endregion guide:shared-texture

const app = new Application({
  scenes: { FirstScene, SecondScene },
  canvas: { width: 1280, height: 720, mount: document.body, sizing: new FixedResolutionCanvasSizing() },
  clearColor: new Color(18, 24, 29),
});

await startExample(app, () => app.start(FirstScene));
