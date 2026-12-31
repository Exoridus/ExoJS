import { type Seconds } from '@codexo/exojs';
import { type Polygon, Sweep } from '@codexo/exojs/math';
import { Sprite, type Texture } from '@codexo/exojs/rendering';

// #region guide:separate-sprites
export const separateSprites = (spriteTexture: Texture) => {
  const hero = new Sprite(spriteTexture);
  hero.setPosition(400, 300);

  const box = new Sprite(spriteTexture);
  box.setPosition(200, 200);

  if (hero.intersectsWith(box)) {
    const response = hero.collidesWith(box);

    if (response) {
      hero.move(-response.projectionV.x, -response.projectionV.y);
    }
  }
};
// #endregion guide:separate-sprites

// #region guide:slide-along-wall
export const slideAlongWall = (player: Sprite, wall: Sprite, velocityX: number, velocityY: number, frameTime: Seconds) => {
  // In your update loop:
  const playerBounds = player.getBounds();
  const moveX = velocityX * frameTime;
  const moveY = velocityY * frameTime;
  const hit = Sweep.rectangle(playerBounds, moveX, moveY, wall.getBounds());

  if (hit !== null) {
    // Move only as far as the impact point
    player.move(hit.x - playerBounds.x, hit.y - playerBounds.y);

    // Optionally slide along the surface by removing the normal component
    const remaining = 1 - hit.t;
    const dot = velocityX * hit.normalX + velocityY * hit.normalY;
    const slideX = (velocityX - dot * hit.normalX) * remaining * frameTime;
    const slideY = (velocityY - dot * hit.normalY) * remaining * frameTime;
    player.move(slideX, slideY);
  } else {
    // No hit. full move
    player.move(moveX, moveY);
  }
};
// #endregion guide:slide-along-wall

// #region guide:sweep-polygon
export const sweepPolygon = (polygon: Polygon, target: Polygon) => {
  const fromX = 0;
  const fromY = 0;
  const dx = 120;
  const dy = 40;
  const maxStepSize = 8;

  for (const snapshot of Sweep.substep(fromX, fromY, dx, dy, maxStepSize)) {
    polygon.setPosition(snapshot.x, snapshot.y);

    if (polygon.intersectsWith(target)) {
      // Hit at snapshot.t. resolve here
      break;
    }
  }
};
// #endregion guide:sweep-polygon
