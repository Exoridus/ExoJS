import { Color, Scene, type Seconds } from '@codexo/exojs';
import { type RenderingContext, Text } from '@codexo/exojs/rendering';

import { runOptions, telemetry } from './telemetry.ts';

export class ConsumerScene extends Scene {
  protected elapsed = 0;

  public override async load(): Promise<void> {
    await this.loader.load({ type: 'font', source: './assets/font.ttf', family: 'Kenney Future' });
  }

  public override update(delta: Seconds): void {
    if (!telemetry.ready || !telemetry.measurementStarted) {
      return;
    }

    const start = performance.now();
    const step = runOptions.fixedSimulation ? 1 / 60 : delta;
    this.elapsed += step;
    this.step(step);
    telemetry.sceneUpdateMs = performance.now() - start;
  }

  public override draw(context: RenderingContext): void {
    const start = performance.now();
    this.paint(context);
    telemetry.sceneDrawMs = performance.now() - start;
  }

  protected step(_delta: number): void {}

  protected paint(context: RenderingContext): void {
    context.render(this.root);
  }

  protected title(text: string, subtitle: string): void {
    const heading = new Text(text, { fontSize: 28, fontFamily: 'Kenney Future', fillColor: new Color(0xe4efea) });
    heading.setPosition(30, 25);
    const description = new Text(subtitle, { fontSize: 13, fillColor: new Color(0x9eb8bc) });
    description.setPosition(32, 65);
    this.ui.addChild(heading, description);
  }
}
