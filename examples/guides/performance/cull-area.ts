import { Color } from '@codexo/exojs';
import { Rectangle } from '@codexo/exojs/math';
import { Container, Graphics } from '@codexo/exojs/rendering';

// #region guide:cull-area
// Give this debris field known culling bounds from its shard centers and
// radius, avoiding a bounds walk when the aggregate bounds need recomputing.
const debris = new Container();

for (let i = 0; i < 300; i++) {
  const shard = new Graphics();
  shard.fillColor = new Color(0x708090);
  shard.drawCircle(0, 0, 2);
  shard.x = Math.random() * 200;
  shard.y = Math.random() * 200;
  debris.addChild(shard);
}

debris.x = 400;
debris.y = 300;

// cullArea is compared directly against the view's bounds, in the same
// world-space coordinates getBounds() would otherwise produce - it is not
// re-transformed by the node's own position/scale/rotation. Since `debris`
// is positioned once and never moves, a static rectangle here stays correct.
debris.cullArea = new Rectangle(debris.x - 2, debris.y - 2, 204, 204);
// #endregion guide:cull-area
