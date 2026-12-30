import { Application, Scene } from '@codexo/exojs';
import { Sprite } from '@codexo/exojs/rendering';
import { ship } from '@codexo/exojs-assets/textures';

class MainScene extends Scene {
  public override init(): void {
    this.addChild(new Sprite(ship.source).setPosition(32, 32));
  }
}

const app = new Application({ scenes: { MainScene } });
await app.start(MainScene);
