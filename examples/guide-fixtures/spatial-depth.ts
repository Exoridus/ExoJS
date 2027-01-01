import { Application, Color, Scene } from '@codexo/exojs';
import { Keyboard } from '@codexo/exojs/input';
import { type RenderingContext } from '@codexo/exojs/rendering';
import { Camera3D, createBox3D, LitMaterial3D, Mesh3D, Node3D, SpatialView } from '@codexo/exojs/rendering/3d';
import { Label } from '@codexo/exojs/ui';

class SpatialScene extends Scene {
  private readonly world = this.track(new Node3D('world'));
  private readonly camera = this.track(new Camera3D());
  private readonly view = this.track(new SpatialView(this.world, this.camera, { present: false }));

  public override init(): void {
    this.attachComponentRoot(this.world);
    const geometry = this.track(createBox3D(2, 2, 2));
    const near = new Mesh3D(geometry, this.track(new LitMaterial3D({ color: 0x78bda9 })));
    const far = new Mesh3D(geometry, this.track(new LitMaterial3D({ color: 0xffab45 })));
    near.position.set(-0.45, 0, 1.3);
    far.position.set(0.45, 0, -1.3);
    this.world.addChild(near);
    this.world.addChild(far);
    this.view.clear = new Color(12, 38, 64);
    // #region guide:orbit
    let side = false;
    this.camera.setOrbit(0, 0.3, 10, 0, 0, 0);

    const orbit = () => {
      side = !side;
      this.camera.setOrbit(side ? 1.1 : 0, 0.3, 10, 0, 0, 0);
    };

    this.inputs.onStart(Keyboard.Space, orbit);
    // #endregion guide:orbit
    // #region guide:sun
    let direction = 1;
    const sun = this.view.environment.sun;
    sun.direction.set(1, 0.7, 0.4);

    const light = () => {
      direction *= -1;
      sun.direction.set(direction, 0.7, 0.4);
    };

    this.inputs.onStart(Keyboard.L, light);
    // #endregion guide:sun
    this.track(this.app.input.onPointerTap.subscribe(({ x }) => (x < this.app.width / 2 ? orbit() : light())));
    this.root.addChild(this.view.display);
    const label = new Label('Left / Space: orbit                  Right / L: light', { fontSize: 32, fillColor: Color.white });
    label.setPosition(24, 24);
    this.ui.addChild(label);
  }

  public override draw(context: RenderingContext): void {
    this.view.render(context);
    context.render(this.root);
  }
}

const app = new Application({
  scenes: { SpatialScene },
  canvas: { width: 960, height: 540, mount: document.body, tabIndex: 0 },
});
await app.start(SpatialScene);
