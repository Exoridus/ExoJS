// #region guide:aseprite-tags
import { Application, Color, FixedResolutionCanvasSizing, Scene } from '@codexo/exojs';
import { AsepriteSheet } from '@codexo/exojs/aseprite';
import { Keyboard } from '@codexo/exojs/input';
import { ScaleModes, Text } from '@codexo/exojs/rendering';
import { assets } from '@codexo/exojs-assets';

class TagScene extends Scene {
  override async load(): Promise<void> {
    const data = (await this.loader.load(assets.animations.cinderAtlas)) as Parameters<typeof AsepriteSheet.parse>[0];
    const texture = await this.loader.load(assets.textures.cinderImage);
    texture.scaleMode = ScaleModes.Nearest;
    // Keep the artist's hover tag. Define a shorter loop on a copy of the metadata.
    const sheet = AsepriteSheet.parse(
      {
        ...data,
        meta: { ...data.meta, frameTags: [...(data.meta.frameTags ?? []), { name: 'flutter', from: 0, to: 3, direction: 'pingpong' }] },
      },
      texture,
    );
    const spirit = sheet.createAnimatedSprite().setPosition(320, 148).setAnchor(0.5).setScale(7);
    const label = new Text('', { fillColor: Color.white, fontSize: 24, align: 'center' }).setPosition(320, 302).setAnchor(0.5);
    this.root.addChild(spirit, label);
    const tags = ['hover', 'flutter'];
    let index = 0;

    const play = (): void => {
      const tag = tags[index];
      label.text = `${tag}   /   ${sheet.clipFrameIndices.get(tag)?.join(' ')}`;
      spirit.play(tag);
      index = (index + 1) % tags.length;
    };

    this.track(this.app.input.onPointerTap.subscribe(play));
    this.inputs.onTrigger(Keyboard.Space, play);
    play();
  }
}

const app = new Application({
  scenes: { TagScene },
  canvas: { width: 640, height: 360, mount: document.body, sizing: new FixedResolutionCanvasSizing() },
  clearColor: new Color(23, 26, 44),
});
await app.start(TagScene);
// #endregion guide:aseprite-tags
