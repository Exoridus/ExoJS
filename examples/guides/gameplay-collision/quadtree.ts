import { Scene } from '@codexo/exojs';
import { Quadtree, type QuadtreeItem, Rectangle } from '@codexo/exojs/math';
import { type Sprite } from '@codexo/exojs/rendering';

// The game's own hit reaction: the guide shows which pairs reach it, not what
// it does with them.
declare const resolveCollision: (a: Sprite, b: Sprite) => void;

class QuadtreeScene extends Scene {
  private enemies: Sprite[] = [];
  private player!: Sprite;

  // #region guide:quadtree
  private readonly tree = this.track(new Quadtree<Sprite>(new Rectangle(0, 0, 800, 600)));
  private readonly nearby: Array<QuadtreeItem<Sprite>> = [];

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

export { QuadtreeScene };
