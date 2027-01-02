import { Application, Color, Scene } from '@codexo/exojs';
import { Rectangle } from '@codexo/exojs/math';
import { Container, Graphics } from '@codexo/exojs/rendering';

class WorldScene extends Scene {
  override init(): void {
    // #region guide:layers
    const world = new Container();
    const hud = new Container();
    // #endregion guide:layers
    // #region guide:add-children
    this.addChild(world);
    this.addChild(hud);
    // #endregion guide:add-children
    // #region guide:equipment
    const player = new Container();
    player.name = 'player';
    const body = new Graphics();
    body.fillColor = new Color(84, 206, 230);
    body.drawCircle(0, 0, 16);
    const weapon = new Graphics();
    weapon.fillColor = new Color(254, 182, 89);
    weapon.drawRectangle(0, -3, 28, 6);
    player.addChild(body, weapon);
    // #endregion guide:equipment
    // #region guide:nested-nodes
    player.setPosition(100, 50);
    weapon.setPosition(20, 0);
    // #endregion guide:nested-nodes
    // #region guide:shear
    body.setShear(15, -5);
    // #endregion guide:shear
    const background = new Graphics();
    background.fillColor = new Color(25, 36, 55);
    background.drawRectangle(0, 0, 400, 300);
    const coin = new Graphics().setPosition(145, 50);
    coin.name = 'coin';
    coin.fillColor = new Color(254, 216, 83);
    coin.drawCircle(0, 0, 9);
    coin.fillColor = new Color(155, 94, 40);
    coin.drawRectangle(-1, -6, 2, 12);
    // #region guide:draw-order
    world.addChild(background, player, coin);
    // #endregion guide:draw-order
    // #region guide:reorder
    world.swapChildren(player, coin);
    world.removeChild(coin);
    world.addChildAt(coin, 1);
    world.setChildIndex(player, 2);
    // #endregion guide:reorder
    // #region guide:find
    const character = world.find(Container, { name: 'player' });
    const coins = world.findAll(Graphics, { name: 'coin' });
    // #endregion guide:find
    // #region guide:mask
    world.mask = new Rectangle(0, 0, 400, 300);
    // #endregion guide:mask
    this.track(
      this.app.input.onPointerTap.subscribe(() => {
        character?.rotate(15);

        for (const item of coins) {
          item.rotate(15);
        }
      }),
    );
  }
}
const app = new Application({ scenes: { WorldScene }, canvas: { mount: document.body, width: 400, height: 300 } });
await app.start(WorldScene);
