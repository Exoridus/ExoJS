import { Application, Color, Scene } from '@codexo/exojs';
import { type RenderingContext } from '@codexo/exojs/rendering';
import { Camera3D, createBox3D, LitMaterial3D, Mesh3D, Node3D, SpatialView } from '@codexo/exojs/rendering/3d';
import { Label } from '@codexo/exojs/ui';

class SpatialScene extends Scene {
  private readonly world = this.track(new Node3D('world'));
  private readonly camera = this.track(new Camera3D());
  private readonly view = this.track(new SpatialView(this.world, this.camera, { present: false }));

  public override init(): void {
    this.attachComponentRoot(this.world);
    // #region guide:box
    const geometry = this.track(createBox3D(2, 2, 2));
    const material = this.track(new LitMaterial3D({ color: 0x78bda9 }));
    const mesh = new Mesh3D(geometry, material);
    this.world.addChild(mesh);
    // #endregion guide:box
    this.camera.setOrbit(0.65, 0.4, 8, 0, 0, 0);
    this.view.environment.sun.shadows = true;
    this.root.addChild(this.view.display);
    const label = new Label('Native spatial world', { fontSize: 24, fillColor: Color.white });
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
  canvas: { width: 960, height: 540, mount: document.body },
});
await app.start(SpatialScene);
