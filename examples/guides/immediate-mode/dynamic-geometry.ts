import { Application, Color, Scene } from '@codexo/exojs';
import { Matrix } from '@codexo/exojs/math';
import { Geometry, RenderBatch, type RenderingContext } from '@codexo/exojs/rendering';

const writeWaveVertices = (points: Float32Array, elapsed: number): void => {
  for (let i = 0; i < points.length; i += 6) {
    const x = i * 2;
    const y = 120 + 32 * Math.sin(x / 40 + elapsed);
    points[i] = x;
    points[i + 1] = y;
    points[i + 2] = x + 10;
    points[i + 3] = y;
    points[i + 4] = x + 5;
    points[i + 5] = y - 14;
  }
};

class RibbonScene extends Scene {
  private elapsed = 0;
  private points = new Float32Array(48 * 6);
  private ribbon = this.track(
    new Geometry({
      attributes: [{ name: 'a_position', size: 2, type: 'f32', normalized: false, offset: 0 }],
      vertexData: this.points,
      stride: 8,
      usage: 'dynamic',
    }),
  );

  private batch = this.track(new RenderBatch(this.ribbon));

  override init(): void {
    this.batch.add(new Matrix(), new Color(120, 214, 248));
  }

  override update(delta: number): void {
    this.elapsed += delta;
  }

  public override draw(context: RenderingContext): void {
    // #region guide:dynamic-geometry
    // Rewrite the vertex data in place, then publish the change.
    writeWaveVertices(this.points, this.elapsed);
    this.ribbon.invalidate();

    context.drawBatch(this.batch);
    // #endregion guide:dynamic-geometry
  }
}

const app = new Application({ scenes: { RibbonScene }, canvas: { width: 580, height: 240, mount: document.body } });
await app.start(RibbonScene);
