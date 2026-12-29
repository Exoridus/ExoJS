import { Rectangle, Vector } from '@codexo/exojs/math';

// #region guide:hitbox-tracking
const enemyHitbox: Rectangle = new Rectangle(0, 0, 100, 100);
const pointer: Vector = new Vector(0, 0);

const selectEnemy = (): void => {
  // ... select the enemy under the pointer
};

if (enemyHitbox.contains(pointer.x, pointer.y)) {
  selectEnemy();
}
// #endregion guide:hitbox-tracking
