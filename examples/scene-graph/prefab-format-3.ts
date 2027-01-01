import { Application, Color, FixedResolutionCanvasSizing, Prefab, Scene } from '@codexo/exojs';
import { Graphics, Sprite, Text, Texture } from '@codexo/exojs/rendering';
import { assets } from '@codexo/exojs-assets';
import { startExample } from '@examples/runtime';

const source = assets.textures.spaceShipBlue.source;

// A saved document with a typed texture reference.
const savedDocument = {
  version: 4,
  root: { type: 'Sprite', x: 0, y: 0, anchorX: 0.5, anchorY: 0.5, texture: { $type: 'texture', source } },
};

class PrefabScene extends Scene {
  private readonly status = this.track(new Text('', { fillColor: Color.white, fontSize: 22 }));

  override async load(): Promise<void> {
    // Preload the texture so either sprite can draw immediately.
    await this.assets.load(new Texture(source));
  }

  override init(): void {
    // #region guide:prefab-format-3
    // Capture a configured sprite. The saved texture is a typed reference.
    const template = new Sprite(source).setAnchor(0.5);
    const current = Prefab.from(template, this.app.loader).toJSON();

    // Both the captured and saved document instantiate the same way.
    let fromCurrent = Prefab.fromJSON(current).instantiate(this.app.loader) as Sprite;
    const fromSaved = Prefab.fromJSON(savedDocument).instantiate(this.app.loader) as Sprite;
    // #endregion guide:prefab-format-3

    template.destroy();
    const bay = new Graphics();
    bay.fillColor = new Color(40, 61, 87);
    bay.drawRectangle(60, 120, 1160, 464);
    bay.fillColor = new Color(103, 158, 191);

    for (let x = 120; x < 1180; x += 96) {
      bay.drawRectangle(x, 346, 48, 12);
    }

    fromCurrent.setPosition(352, 350).setScale(2);
    fromSaved.setPosition(928, 350).setScale(2);
    this.status.setPosition(64, 42);
    this.status.style.fontSize = 38;
    this.status.text = 'Tap the bay to park the left ship.';
    this.root.addChild(bay, fromCurrent, fromSaved, this.status);
    let snapshot = current;
    let phase = 0;
    this.track(
      this.app.input.onPointerDown.subscribe(({ x, y }) => {
        if (phase === 0) {
          fromCurrent.setPosition(Math.max(160, Math.min(720, x)), Math.max(220, Math.min(484, y)));
          this.status.text = 'Tap to save the new position.';
        } else if (phase === 1) {
          snapshot = Prefab.from(fromCurrent, this.app.loader).toJSON();
          this.status.text = 'Saved. Tap to remove the ship.';
        } else if (phase === 2) {
          fromCurrent.destroy();
          this.status.text = 'Tap to rebuild from the saved prefab.';
        } else {
          fromCurrent = Prefab.fromJSON(snapshot).instantiate(this.app.loader) as Sprite;
          this.root.addChild(fromCurrent);
          this.status.text = 'Restored. Tap to park somewhere else.';
        }

        phase = (phase + 1) % 4;
      }),
    );
  }
}

const app = new Application({
  scenes: { PrefabScene },
  canvas: { width: 1280, height: 720, mount: document.body, sizing: new FixedResolutionCanvasSizing() },
  clearColor: new Color(18, 24, 29),
});

await startExample(app, () => app.start(PrefabScene));
