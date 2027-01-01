import { Application, Color, Scene } from '@codexo/exojs';
import { Quadtree, type QuadtreeItem, Rectangle } from '@codexo/exojs/math';
import { Graphics } from '@codexo/exojs/rendering';

const resolveCollision = (a: Graphics, b: Graphics): void => {
  a.alpha = 0.5;
  b.alpha = 0.5;
};

class QuadtreeScene extends Scene {
  private enemies: Graphics[] = [];
  private player = new Graphics();

  override init(): void {
    this.player.fillColor = new Color(115, 214, 242);
    this.player.drawRectangle(-16, -16, 32, 32);
    this.player.setPosition(400, 300);
    this.addChild(this.player);

    for (let i = 0; i < 48; i++) {
      const enemy = new Graphics().setPosition(50 + (i % 8) * 100, 50 + Math.floor(i / 8) * 100);
      enemy.fillColor = new Color(255, 190, 60);
      enemy.drawCircle(0, 0, 14);
      this.addChild(enemy);
      this.enemies.push(enemy);
    }

    this.track(
      this.app.input.onPointerMove.subscribe(pointer => {
        this.player.setPosition(pointer.x, pointer.y);
        this.player.alpha = 1;

        for (const enemy of this.enemies) {
          enemy.alpha = 1;
        }

        this.resolveHits();
      }),
    );
  }

  // #region guide:quadtree
  private readonly tree = this.track(new Quadtree<Graphics>(new Rectangle(0, 0, 800, 600)));
  private readonly nearby: Array<QuadtreeItem<Graphics>> = [];

  private resolveHits(): void {
    this.tree.clear();

    for (const enemy of this.enemies) {
      this.tree.insert({ bounds: enemy.getBounds(), payload: enemy });
    }

    this.nearby.length = 0;
    this.tree.queryRect(this.player.getBounds(), this.nearby);

    for (const item of this.nearby) {
      if (this.player.intersectsWith(item.payload)) {
        resolveCollision(this.player, item.payload);
      }
    }
  }
  // #endregion guide:quadtree
}

const app = new Application({ scenes: { QuadtreeScene }, canvas: { mount: document.body, width: 800, height: 600 } });
await app.start(QuadtreeScene);
