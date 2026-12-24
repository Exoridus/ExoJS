import { Application, Color, FixedResolutionCanvasSizing } from '@codexo/exojs';
import { createBox3D, createCylinder3D, createSphere3D, InstancedMesh3D, LitMaterial3D, Node3D } from '@codexo/exojs/spatial';
import { GeometryLod } from '@codexo/exojs/spatial/lod';
import { startExample } from '@examples/runtime';
import { spatialBackend, SpatialShowcaseScene } from '@examples/spatial-showcase';

class GardenScene extends SpatialShowcaseScene {
  protected readonly heading = 'Terraced Gardens';
  protected readonly subtitle = 'Each grove chooses its own detail. Gold is fine, jade is medium and blue is coarse.';
  protected readonly instructions = 'Right-drag to orbit · Scroll to zoom · Toggle color coding to inspect transitions';
  private readonly groves: Array<{ root: Node3D; lod: GeometryLod; layers: InstancedMesh3D[] }> = [];
  private coded = true;

  protected override buildWorld(): void {
    this.distance = 21;
    this.pitch = 0.46;
    this.yaw = 0.23;
    this.targetY = 2;
    this.maximumDistance = 58;
    this.minimumDistance = 6;
    this.view.clear = new Color(0x263e50);
    this.atmosphere.fogStart = 32;
    this.atmosphere.fogEnd = 76;
    const levels = [40, 16, 8].map(n => this.geometry(createSphere3D(0.65, n, n / 2)));
    const colors = [0xffbd51, 0x47c59f, 0x5da2e5];
    const leaves = colors.map(color => this.material(new LitMaterial3D({ color })));
    const trunk = this.geometry(createCylinder3D(0.14, 0.09, 1.3, 8));
    const bark = this.material(new LitMaterial3D({ color: 0x995539 }));
    const terrace = this.geometry(createBox3D(5.1, 1, 5.1));
    const sandstone = this.material(new LitMaterial3D({ color: 0xe6bb83 }));
    const water = this.material(new LitMaterial3D({ color: 0x215369 }));
    this.mesh(this.geometry(createBox3D(90, 0.1, 90)), water, 0, -0.5, 0);

    for (let row = -2; row <= 2; row++) {
      for (let column = -2; column <= 2; column++) {
        const root = new Node3D();
        root.setPosition(column * 5.6, 1.7 - row * 0.42, row * 5.6);
        this.spatialRoot.addChild(root);
        this.mesh(terrace, sandstone, 0, -1.7, 0, root);
        const layers = levels.map((geometry, i) => {
          const layer = new InstancedMesh3D(geometry, leaves[i], { initialCapacity: 9 });
          root.addChild(layer);

          return layer;
        });

        for (let x = -1; x <= 1; x++) {
          for (let z = -1; z <= 1; z++) {
            this.mesh(trunk, bark, x * 1.6, -0.55, z * 1.6, root);

            for (const layer of layers) {
              layer.add({ position: { x: x * 1.6, y: 0, z: z * 1.6 } });
            }
          }
        }

        this.groves.push({ root, layers, lod: new GeometryLod([0, 0.026, 0.1], 3) });
      }
    }

    const button = this.command('Natural', 934, () => {
      this.coded = !this.coded;

      for (const [i, material] of leaves.entries()) {
        material.color = this.coded ? colors[i]! : 0x47c59f;
      }

      button.label = this.coded ? 'Natural' : 'Levels';
    });
  }

  protected override stepWorld(delta: number): void {
    this.yaw += delta * 0.12;
  }

  protected override beforeSpatial(): void {
    let triangles = 0;
    const counts = [0, 0, 0];

    for (const { root, lod, layers } of this.groves) {
      const level = lod.select(this.camera, root.getWorldMatrix(), 720, 4);

      for (const [index, layer] of layers.entries()) {
        layer.visible = index === level;
      }

      counts[level] = (counts[level] ?? 0) + 1;
      const selected = layers[level]!;
      triangles += (selected.geometry.indexCount / 3) * selected.count;
    }

    this.status.text = `225 crowns  ·  ${counts.join(' / ')} groves by level  ·  ${triangles} crown triangles before culling  ·  4 px tolerance`;
  }
}
export const app = new Application({
  backend: { type: spatialBackend() },
  scenes: { GardenScene },
  canvas: { width: 1280, height: 720, mount: document.body, sizing: new FixedResolutionCanvasSizing() },
  clearColor: Color.black,
});
await startExample(app, () => app.start(GardenScene));
