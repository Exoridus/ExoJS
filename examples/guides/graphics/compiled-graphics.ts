import { Color, CompiledGraphics, Graphics, Scene } from '@codexo/exojs';

/** A synthetic panel authored once, with no textures or external assets. */
class StaticMosaicScene extends Scene {
  override init(): void {
    const drawing = new Graphics();
    const palette = [new Color(0x396b87), new Color(0x72a18b), new Color(0xe4b566)];

    drawing.setPosition(24, 24);

    for (let row = 0; row < 8; row++) {
      for (let column = 0; column < 12; column++) {
        drawing.fillColor = palette[(row + column) % palette.length];
        drawing.drawRectangle(column * 20, row * 20, 17, 17);
      }
    }

    drawing.lineColor = new Color(0xffffff, 0.38);
    drawing.lineWidth = 2;
    drawing.drawPath([-4, -4, 240, -4, 240, 160, -4, 160, -4, -4]);

    // The scene owns the source even if compilation rejects unsupported content.
    this.root.addChild(drawing);

    // #region guide:compile-snapshot
    const compiled = new CompiledGraphics(drawing);

    this.root.addChildAt(compiled, this.root.getChildIndex(drawing));
    drawing.destroy();

    // Local position was copied. The independent snapshot remains a normal Container.
    compiled.setRotation(-3);
    // Scene-root destruction releases generated meshes and their Geometry.
    // #endregion guide:compile-snapshot
  }
}

export { StaticMosaicScene };
