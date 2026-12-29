import { Color, Scene, type Seconds } from '@codexo/exojs';
import { Graphics } from '@codexo/exojs/rendering';

class BarChartScene extends Scene {
  private readonly chart = new Graphics();
  private readonly ink = new Color(0xff6347);

  override init(): void {
    this.chart.setPosition(20, 220);
    this.root.addChild(this.chart);
    this.redraw([0.3, 0.9, 0.6, 0.2]);
  }

  // #region guide:redraw-per-frame
  redraw(values: readonly number[]): void {
    this.chart.clear();
    this.chart.fillColor = this.ink;

    for (let i = 0; i < values.length; i++) {
      const height = values[i] * 200;
      this.chart.drawRectangle(i * 30, -height, 26, height);
    }
  }
  // #endregion guide:redraw-per-frame
}

class GroupedShapesScene extends Scene {
  private readonly group = new Graphics();

  // #region guide:shape-group
  override init(): void {
    this.group.fillColor = new Color(0xdaa520);
    this.group.drawCircle(-40, 0, 20);
    this.group.drawCircle(40, 0, 20);
    this.group.drawRectangle(-10, -15, 20, 30);
    this.group.setPosition(this.app.width / 2, this.app.height / 2);
    this.root.addChild(this.group);
  }

  override update(delta: Seconds): void {
    this.group.rotate(60 * delta);
  }
  // #endregion guide:shape-group
}

export { BarChartScene, GroupedShapesScene };
