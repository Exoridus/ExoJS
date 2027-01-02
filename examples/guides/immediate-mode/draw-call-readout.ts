import { Application, Color, Scene } from '@codexo/exojs';
import { Graphics, type RenderingContext } from '@codexo/exojs/rendering';

const hud = document.createElement('output');
document.body.append(hud);

class ReadoutScene extends Scene {
  override init(): void {
    const dot = new Graphics();
    dot.fillColor = new Color(120, 214, 248);
    dot.drawCircle(160, 90, 32);
    this.addChild(dot);
  }

  public override draw(context: RenderingContext): void {
    super.draw(context);
    // #region guide:draw-call-readout
    const drawCalls = context.stats.drawCalls;
    hud.value = `Draw calls: ${drawCalls}`;
    // #endregion guide:draw-call-readout
  }
}

const app = new Application({ scenes: { ReadoutScene }, canvas: { width: 320, height: 180, mount: document.body } });
await app.start(ReadoutScene);
