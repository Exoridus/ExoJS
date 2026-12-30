# Spatial rendering

Use `@codexo/exojs/spatial` to draw a 3D world in an existing ExoJS application. A `SpatialView` renders through the application's backend. Its display can sit behind 2D text and controls on the same canvas. This private workspace supplies several public entries in Core.

All the spatial entries below ship in [Core 0.23](../../docs/README.md#packages).

```sh
npm install --save-exact @codexo/exojs
```

## Draw a box

Replace `src/main.ts` in the [minimal starter](https://exoridus.github.io/ExoJS/guide/getting-started/setup/). Change the first argument of `createBox3D` to stretch the green box along its local x axis.

```ts
import { Application, Scene } from '@codexo/exojs';
import type { RenderingContext } from '@codexo/exojs/rendering';
import { Camera3D, createBox3D, LitMaterial3D, Mesh3D, Node3D, SpatialView } from '@codexo/exojs/spatial';

class BoxScene extends Scene {
  private readonly world = this.track(new Node3D());
  private readonly camera = this.track(new Camera3D());
  private readonly view = this.track(new SpatialView(this.world, this.camera, { present: false }));

  override init(): void {
    this.attachComponentRoot(this.world);
    const geometry = this.track(createBox3D(2, 2, 2));
    const material = this.track(new LitMaterial3D({ color: 0x78bda9 }));

    this.world.addChild(new Mesh3D(geometry, material));
    this.camera.setOrbit(0.65, 0.4, 8);
    this.root.addChild(this.view.display);
  }

  override draw(context: RenderingContext): void {
    this.view.render(context);
    context.render(this.root);
  }
}

const app = new Application({ scenes: { BoxScene }, canvas: { width: 800, height: 600, mount: 'body' } });

await app.start(BoxScene);
```

The world owns the mesh. The mesh borrows the supplied geometry and material. Tracking those resources, the camera, world and view ties their release to the scene. When a host removes the application, call `await app.destroy()`.

## Extend the scene

- Compose a [world and HUD](https://exoridus.github.io/ExoJS/guide/rendering/native-spatial/) or inspect the [village example](../../examples/spatial/hd2d-adventure.ts).
- Load a [glTF character](https://exoridus.github.io/ExoJS/next/guide/rendering/gltf-character/) with `/gltf`. Use `/gltf/formats` for format handling and `/animation/3d` for spatial rigs.
- Add [PBR materials](../../docs/architecture/spatial-pbr.md) with `/spatial/pbr` or [lights](../../docs/architecture/advanced-lighting-integration.md) with `/lighting/3d`.

[Architecture](../../docs/architecture/native-spatial.md) · [Content contracts](../../docs/architecture/spatial-content-contracts.md) · [Renderer qualification](../../docs/qualification/spatial.md)
