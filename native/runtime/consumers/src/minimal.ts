import { Color } from '@codexo/exojs';
import { Graphics, Sprite, type Texture } from '@codexo/exojs/rendering';

import { ConsumerScene } from './ConsumerScene.ts';
import { recordFeature } from './telemetry.ts';

export class MinimalScene extends ConsumerScene {
  private ship!: Sprite;
  private texture!: Texture;

  public override async load(): Promise<void> {
    this.texture = await this.loader.load({ type: 'texture', source: './assets/ship.png' });
    await this.loader.load({ type: 'font', source: './assets/font.ttf', family: 'Kenney Future' });
    recordFeature('Loose texture and font', 'pass', 'ExoJS loader fetched local PNG and TTF assets.');
  }

  public override init(): void {
    const rings = new Graphics();
    rings.lineColor = new Color(0x35565c);
    rings.lineWidth = 2;

    for (let radius = 70; radius <= 210; radius += 70) {
      rings.drawCircle(480, 340, radius);
    }

    this.root.addChild(rings);
    this.ship = new Sprite(this.texture).setAnchor(0.5).setScale(2).setPosition(480, 340);
    this.root.addChild(this.ship);
    this.title('OFFLINE / ONLINE', 'One ExoJS application. Loose local assets. Ordinary engine lifecycle.');
  }

  protected override step(): void {
    this.ship.setPosition(480 + Math.sin(this.elapsed * 0.65) * 180, 340 + Math.cos(this.elapsed * 0.65) * 150);
    this.ship.rotation = -this.elapsed * 37;
  }
}
