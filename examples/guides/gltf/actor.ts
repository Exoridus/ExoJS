// #region guide:actor
import { Application, Scene } from '@codexo/exojs';
import { GltfAssetType } from '@codexo/exojs/gltf';
import { type RenderingContext } from '@codexo/exojs/rendering';
import { Camera3D, Node3D, SpatialView } from '@codexo/exojs/rendering/3d';

class ActorScene extends Scene {
  private readonly world = this.track(new Node3D('stage'));
  private readonly camera = this.track(new Camera3D());
  private readonly view = this.track(new SpatialView(this.world, this.camera, { present: false }));

  public override async load(): Promise<void> {
    const model = await this.loader.load({ type: GltfAssetType, source: 'vendor/exojs-assets/media/models/wayfarer.glb' });
    const clip = model.animations[0];

    if (!clip) {
      throw new Error('Export an animation with the model.');
    }

    const actor = model.instantiate({ loop: true });
    this.world.addChild(actor);
    actor.playAnimation(clip.name);
  }

  public override init(): void {
    this.attachComponentRoot(this.world);
    this.camera.setOrbit(0.25, 0.1, 4, 0, 1, 0);
    this.root.addChild(this.view.display);
  }

  public override draw(context: RenderingContext): void {
    this.view.render(context);
    context.render(this.root);
  }
}

const app = new Application({
  scenes: { ActorScene },
  canvas: { width: 800, height: 480, mount: 'body' },
});

await app.start(ActorScene);
// #endregion guide:actor
