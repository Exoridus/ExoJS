import { Application, Color, Scene } from '@codexo/exojs';
import { Circle, Rectangle } from '@codexo/exojs/math';
import { Graphics, Text } from '@codexo/exojs/rendering';

class Separation extends Scene {
  override init(): void {
    const wall = new Rectangle(320, 95, 160, 260);
    const player = new Circle(0, 0, 40);
    const obstacle = new Graphics();
    obstacle.fillColor = new Color(236, 158, 80);
    obstacle.drawRectangle(wall.x, wall.y, wall.width, wall.height);
    const requested = new Graphics();
    requested.fillColor = Color.white;
    requested.drawCircle(0, 0, player.radius);
    requested.alpha = 0.45;
    const resolved = new Graphics();
    resolved.fillColor = new Color(90, 195, 246);
    resolved.drawCircle(0, 0, player.radius);
    const distance = this.track(new Text('', { fontSize: 32, fillColor: Color.white }));
    distance.setPosition(20, 16);
    this.root.addChild(obstacle, requested, resolved, distance);

    const place = ({ x, y }: { x: number; y: number }) => {
      player.setPosition(x, y);
      requested.setPosition(x, y);
      const hit = player.collidesWith(wall);

      if (hit) {
        player.setPosition(x - hit.projectionV.x, y - hit.projectionV.y);
      }

      resolved.setPosition(player.x, player.y);
      distance.text = `Push-out: ${Math.round(Math.hypot(player.x - x, player.y - y))} px`;
    };

    place({ x: 350, y: 200 });
    this.track(this.app.input.onPointerDown.subscribe(place));
    this.track(this.app.input.onPointerMove.subscribe(place));
  }
}

const app = new Application({
  scenes: { Separation },
  canvas: { width: 800, height: 450, mount: document.body },
  clearColor: new Color(18, 17, 28),
});
await app.start(Separation);
