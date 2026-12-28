// #region guide:basic-lightmap
import { Application, Color, Scene } from '@codexo/exojs';
import { LightmapLighting, OccluderComponent, PointLight } from '@codexo/exojs/lighting/2d';
import { Graphics } from '@codexo/exojs/rendering';

class LightingScene extends Scene {
  override init(): void {
    const floor = new Graphics();
    const lamp = new PointLight({ radius: 360, color: new Color(255, 190, 100) });

    // Takes its application and scene from the registry; the lamp joins it on its own.
    this.systems.add(new LightmapLighting({ ambient: new Color(25, 25, 35) }));
    floor.fillColor = new Color(180, 190, 210);
    floor.drawRectangle(0, 0, this.app.width, this.app.height);
    lamp.setPosition(this.app.width / 2, this.app.height / 2);

    const wall = new Graphics();
    wall.fillColor = new Color(90, 96, 110);
    wall.drawRectangle(0, 0, 20, 100).setPosition(lamp.x + 80, lamp.y - 50);
    wall.addComponent(
      new OccluderComponent({
        points: [
          { x: 0, y: 0 },
          { x: 20, y: 0 },
          { x: 20, y: 100 },
          { x: 0, y: 100 },
        ],
      }),
    );
    this.root.addChild(floor, lamp, wall);
  }
}

const app = new Application({
  scenes: { LightingScene },
  canvas: { width: 800, height: 600, mount: 'body' },
  clearColor: Color.black,
});

await app.start(LightingScene);
// #endregion guide:basic-lightmap
