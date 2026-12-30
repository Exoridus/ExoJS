import { Application, Color, FixedResolutionCanvasSizing } from '@codexo/exojs';
import { type RenderingContext, Sprite } from '@codexo/exojs/rendering';
import { assets } from '@codexo/exojs-assets';

const app = new Application({
  canvas: {
    width: 1280,
    height: 720,
    mount: document.body,
    sizing: new FixedResolutionCanvasSizing(),
  },
  clearColor: new Color(18, 22, 33),
});

const satellite = new Sprite(app.loader.get(assets.textures.satellite)).setAnchor(0.5).setScale(1.8);
let phase = 0;

app.systems.add({
  update(delta) {
    phase += delta;
    satellite.setPosition(app.width / 2 + 280 * Math.cos(phase), app.height / 2 + 120 * Math.sin(phase));
    satellite.rotation = phase * 30;
  },
  draw(context: RenderingContext) {
    context.render(satellite);
  },
});

await app.start();
