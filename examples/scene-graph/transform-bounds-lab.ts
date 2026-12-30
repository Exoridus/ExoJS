import { Application, Color, FixedResolutionCanvasSizing, Scene, type SceneNode, type Seconds } from '@codexo/exojs';
import { Matrix, Rectangle, Vector } from '@codexo/exojs/math';
import { Container, Graphics, Mesh, RetainedContainer, Sprite, Text, type Texture } from '@codexo/exojs/rendering';
import { assets } from '@codexo/exojs-assets';
import { demoPanel, slider, startExample } from '@examples/runtime';

const colors = {
  background: new Color(11, 20, 32),
  panel: new Color(18, 31, 47),
  grid: new Color(32, 49, 67),
  text: new Color(228, 239, 247),
  muted: new Color(140, 164, 186),
  world: new Color(107, 235, 190),
  reference: new Color(255, 157, 130),
  render: new Color(114, 173, 255),
  origin: new Color(255, 215, 120),
};

const controls = () => ({
  rotation: slider('Ship rotation', { min: -180, max: 180, step: 1, value: 18, format: value => `${value}°` }),
  shear: slider('X basis shear', { min: -35, max: 35, step: 1, value: 12, format: value => `${value}°` }),
  scale: slider('X scale / reflection', { min: -1.6, max: 1.6, step: 0.05, value: 1.15 }),
  pivot: slider('Origin offset', { min: -50, max: 50, step: 1, value: 0, format: value => `${value} px` }),
});

const text = (value: string, x: number, y: number, size = 16, color = colors.text): Text =>
  new Text(value, { fillColor: color, fontSize: size, fontFamily: 'monospace', lineHeight: 1.55 }).setPosition(x, y);

const segment = (color: Color, width = 1.5): Graphics => {
  const result = new Graphics();
  result.fillColor = color;
  result.drawRectangle(0, -width / 2, 1, width);

  return result;
};

const placeSegment = (line: Graphics, x1: number, y1: number, x2: number, y2: number): void => {
  line.setPosition(x1, y1).setScale(Math.hypot(x2 - x1, y2 - y1), 1);
  line.rotation = (-Math.atan2(y2 - y1, x2 - x1) * 180) / Math.PI;
};

const outline = (color: Color): readonly Graphics[] => Array.from({ length: 4 }, () => segment(color));

const placeOutline = (lines: readonly Graphics[], x: number, y: number, width: number, height: number): void => {
  placeSegment(lines[0], x, y, x + width, y);
  placeSegment(lines[1], x + width, y, x + width, y + height);
  placeSegment(lines[2], x + width, y + height, x, y + height);
  placeSegment(lines[3], x, y + height, x, y);
};

/**
 * Independent scalar reference: move the point through each authored pose.
 * This deliberately does not read engine matrices, vertex caches or bounds.
 * Shear preserves ExoJS's degree/tangent convention: X basis moves toward Y.
 */
const referenceWorldPoint = (node: SceneNode, x: number, y: number, out: Vector): Vector => {
  let current: SceneNode | null = node;

  while (current !== null) {
    const localX = x - current.origin.x;
    const localY = y - current.origin.y;
    const basisX = localX * current.scale.x + localY * Math.tan((current.shearY * Math.PI) / 180);
    const basisY = localX * Math.tan((current.shearX * Math.PI) / 180) + localY * current.scale.y;
    const angle = (-current.rotation * Math.PI) / 180;
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    x = basisX * cos - basisY * sin + current.position.x;
    y = basisX * sin + basisY * cos + current.position.y;
    current = current.parent;
  }

  return out.set(x, y);
};

class TransformBoundsLab extends Scene {
  private readonly presentation = new Container();
  private readonly ordinary = new Container();
  private readonly retained = new RetainedContainer();
  private readonly equipment = new Mesh({
    vertices: new Float32Array([0, -5, 24, -5, 35, -2, 35, 2, 24, 5, 0, 5]),
    indices: new Uint16Array([0, 1, 2, 0, 2, 3, 0, 3, 4, 0, 4, 5]),
  }).setTint(new Color(74, 108, 132));
  private readonly beacon = new Graphics();
  private readonly ownOutline = outline(colors.world);
  private readonly renderOutline = outline(colors.render);
  private readonly quad = outline(colors.reference);
  private readonly markers = Array.from({ length: 4 }, () => {
    const marker = new Graphics();
    marker.fillColor = colors.reference;
    marker.drawCircle(0, 0, 3.5);

    return marker;
  });
  private readonly pivot = new Graphics();
  private readonly readout = text('', 880, 150, 15);
  private readonly errorReadout = text('', 880, 402, 14, colors.world);
  private readonly modeLabel = text('', 50, 124, 13, colors.muted);
  private readonly pointerLabel = text('Tap the ship to toggle its sensor.', 50, 492, 14, colors.muted);
  private readonly reference = Array.from({ length: 4 }, () => this.track(new Vector()));
  private readonly enginePoint = this.track(new Vector());
  private readonly localPointer = this.track(new Vector());
  private readonly ownBounds = this.track(new Rectangle());
  private readonly renderBounds = this.track(new Rectangle());
  private readonly worldMatrix = this.track(new Matrix());
  private panel!: ReturnType<typeof demoPanel<ReturnType<typeof controls>>>;
  private texture!: Texture;
  private ship!: Sprite;
  private running = false;
  private useRetention = true;
  private elapsed = 0;
  private layoutScale = 1;
  private layoutX = 0;
  private layoutY = 0;

  override async load(): Promise<void> {
    this.texture = await this.loader.load(assets.textures.spaceShipBlue);
  }

  override init(): void {
    const background = new Graphics();
    background.fillColor = colors.panel;
    background.drawRoundedRectangle(30, 104, 810, 374, 16);
    background.drawRoundedRectangle(860, 104, 390, 374, 16);
    background.lineWidth = 1;
    background.lineColor = colors.grid;

    for (let x = 58; x < 824; x += 32) {
      background.drawLine(x, 158, x, 461);
    }

    for (let y = 173; y < 470; y += 32) {
      background.drawLine(46, y, 824, y);
    }

    this.ship = new Sprite(this.texture).setAnchor(0.5);
    this.ship.name = 'Survey ship';
    this.ship.interactive = true;
    this.ship.cursor = 'pointer';
    this.ship.onPointerTap.add(event => {
      this.equipment.visible = !this.equipment.visible;

      try {
        this.ship.transform.toLocal(event.x, event.y, this.localPointer);
        this.pointerLabel.text = `Local hit (${this.localPointer.x.toFixed(1)}, ${this.localPointer.y.toFixed(1)}) · sensor ${this.equipment.visible ? 'on' : 'off'}`;
      } catch {
        this.pointerLabel.text = 'Singular transform: no inverse point mapping.';
      }
    });

    this.equipment.name = 'Sensor arm';
    this.equipment.transform.position.set(this.texture.width - 6, this.texture.height * 0.48);
    this.equipment.transform.setShear(0, -8);
    this.beacon.fillColor = colors.world;
    this.beacon.drawCircle(0, 0, 7);
    this.beacon.fillColor = colors.origin;
    this.beacon.drawCircle(0, 0, 2.8);
    this.beacon.transform.position.set(32, 0);
    // The renderable itself owns the attachment; the attachment owns its lamp.
    this.ship.addChild(this.equipment);
    this.equipment.addChild(this.beacon);
    this.retained.addChild(this.ship);

    this.pivot.lineColor = colors.origin;
    this.pivot.lineWidth = 2;
    this.pivot.drawCircle(0, 0, 6);
    this.pivot.drawLine(-11, 0, 11, 0);
    this.pivot.drawLine(0, -11, 0, 11);

    this.presentation.addChild(
      background,
      text('TRANSFORM WORKSHOP / 02', 32, 14, 14, colors.world),
      text('One ship. Nested systems.', 30, 44, 30),
      text('SCALAR REFERENCE', 880, 124, 13, colors.muted),
      this.ordinary,
      this.retained,
      ...this.renderOutline,
      ...this.ownOutline,
      ...this.quad,
      ...this.markers,
      this.pivot,
      this.modeLabel,
      this.readout,
      this.errorReadout,
      this.pointerLabel,
      text('● world geometry AABB', 50, 450, 13, colors.world),
      text('● subtree envelope', 300, 450, 13, colors.render),
      text('● reference corners', 550, 450, 13, colors.reference),
      text('Origin is the gold cross. Anchor derives a pivot from the frame; the slider offsets that pivot.', 32, 526, 13, colors.muted),
    );
    this.root.addChild(this.presentation);
    this.panel = demoPanel({
      scene: this,
      layout: 'bar',
      hint: 'Move through zero scale to inspect singularity. Switch retention without changing the authored pose.',
      controls: controls(),
      actions: {
        Animate: () => {
          this.running = !this.running;
          this.panel.actions.Animate.label = this.running ? 'Pause' : 'Animate';
        },
        'Use ordinary group': () => {
          this.useRetention = !this.useRetention;
          (this.useRetention ? this.retained : this.ordinary).addChild(this.ship);
          this.panel.actions['Use ordinary group'].label = this.useRetention ? 'Use ordinary group' : 'Use retained group';
        },
        Reset: () => {
          this.running = false;
          this.elapsed = 0;
          this.equipment.visible = true;
          this.panel.actions.Animate.label = 'Animate';
          this.panel.set('rotation', 18);
          this.panel.set('shear', 12);
          this.panel.set('scale', 1.15);
          this.panel.set('pivot', 0);
        },
      },
    });
  }

  override update(delta: Seconds): void {
    if (this.running) {
      this.elapsed += delta;
    }

    const app = this.app;
    app.rendering.view.setCenter(app.width / 2, app.height / 2);
    const viewport = this.panel.fit(app, app.canvas as HTMLCanvasElement);
    const availableHeight = viewport.contentHeight * viewport.scale;
    this.layoutScale = Math.max(0.05, Math.min(app.width / 1280, availableHeight / 552));
    this.layoutX = (app.width - 1280 * this.layoutScale) / 2;
    this.layoutY = Math.max(0, (availableHeight - 552 * this.layoutScale) / 2);
    this.presentation.setPosition(this.layoutX, this.layoutY).setScale(this.layoutScale);

    for (const group of [this.ordinary, this.retained]) {
      group.transform.position.set(420, 300);
      group.transform.scale.set(2.15, 1.7);
      group.transform.rotation = -14 + Math.sin(this.elapsed * 0.55) * 18;
    }

    const values = this.panel.values;
    this.ship.transform.rotation = values.rotation;
    this.ship.transform.scale.set(values.scale, 1);
    this.ship.transform.setShear(values.shear, 0);
    this.ship.transform.origin.set(this.texture.width / 2 + values.pivot, this.texture.height / 2);
    this.equipment.transform.rotation = -12 + Math.sin(this.elapsed * 1.7) * 28;
    this.beacon.visible = Math.sin(this.elapsed * 4) > -0.5;
    this.inspectGeometry();
  }

  private inspectGeometry(): void {
    const local = this.ship.getLocalBounds();
    const matrix = this.ship.transform.getWorldMatrix(this.worldMatrix);
    const corners = this.reference;
    referenceWorldPoint(this.ship, local.x, local.y, corners[0]);
    referenceWorldPoint(this.ship, local.x + local.width, local.y, corners[1]);
    referenceWorldPoint(this.ship, local.x + local.width, local.y + local.height, corners[2]);
    referenceWorldPoint(this.ship, local.x, local.y + local.height, corners[3]);
    let maxError = 0;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;

    for (let index = 0; index < 4; index++) {
      const corner = corners[index];
      const x = local.x + (index === 1 || index === 2 ? local.width : 0);
      const y = local.y + (index >= 2 ? local.height : 0);
      this.ship.transform.toWorld(x, y, this.enginePoint);
      maxError = Math.max(maxError, Math.hypot(corner.x - this.enginePoint.x, corner.y - this.enginePoint.y));
      minX = Math.min(minX, corner.x);
      minY = Math.min(minY, corner.y);
      maxX = Math.max(maxX, corner.x);
      maxY = Math.max(maxY, corner.y);
      this.markers[index].setPosition(this.displayX(corner.x), this.displayY(corner.y));
      const next = corners[(index + 1) % 4];
      placeSegment(this.quad[index], this.displayX(corner.x), this.displayY(corner.y), this.displayX(next.x), this.displayY(next.y));
    }

    local.transform(matrix, this.ownBounds);
    const boundsError = Math.max(
      Math.abs(this.ownBounds.x - minX),
      Math.abs(this.ownBounds.y - minY),
      Math.abs(this.ownBounds.right - maxX),
      Math.abs(this.ownBounds.bottom - maxY),
    );
    this.drawBounds(this.ownOutline, this.ownBounds);
    const render = this.ship.getBounds();

    if (this.useRetention) {
      // The retained subtree's box is group-relative. Lifting that AABB is
      // conservative; it must never be confused with the exact own-quad box.
      render.transform(this.retained.getWorldTransform(), this.renderBounds);
    } else {
      this.renderBounds.copy(render);
    }

    this.drawBounds(this.renderOutline, this.renderBounds);
    this.ship.transform.toWorld(this.ship.origin.x, this.ship.origin.y, this.enginePoint);
    this.pivot.setPosition(this.displayX(this.enginePoint.x), this.displayY(this.enginePoint.y));
    const determinant = matrix.a * matrix.d - matrix.b * matrix.c;
    // Both parent scales are nonzero and the ship's Y shear is zero, so a
    // zero X scale is authored singularity even when composed coefficients
    // leave a tiny nonzero determinant through floating-point roundoff.
    const singular = this.ship.scale.x === 0;
    this.modeLabel.text = `${this.useRetention ? 'RETAINED' : 'ORDINARY'} PARENT · nonuniform scale 2.15 × 1.70 · ship → sensor → beacon`;
    this.readout.text = [
      `Frame         ${local.width} × ${local.height}`,
      `Anchor        0.50, 0.50`,
      `Origin        ${this.ship.origin.x.toFixed(1)}, ${this.ship.origin.y.toFixed(1)}`,
      `World AABB    ${this.ownBounds.width.toFixed(1)} × ${this.ownBounds.height.toFixed(1)}`,
      `Render space  ${this.useRetention ? 'group-relative' : 'world'}`,
      `Render AABB   ${render.width.toFixed(1)} × ${render.height.toFixed(1)}`,
      `World det     ${determinant.toFixed(5)}`,
      `Inverse       ${singular ? 'singular / rejected' : 'available'}`,
      `Sensor        ${this.equipment.visible ? 'visible' : 'hidden'}`,
    ].join('\n');
    this.errorReadout.text = `Corner error  ${maxError.toExponential(2)} px\nBounds error  ${boundsError.toExponential(2)} px`;
    this.panel.status(
      `${this.running ? 'Animating' : 'Paused'} · ${singular ? 'singular transform' : determinant < 0 ? 'reflected basis' : 'positive basis'} · scalar reference ${maxError < 1e-8 && boundsError < 1e-8 ? 'agrees' : 'MISMATCH'}`,
      maxError < 1e-8 && boundsError < 1e-8 ? 'success' : 'error',
    );
  }

  private displayX(world: number): number {
    return (world - this.layoutX) / this.layoutScale;
  }

  private displayY(world: number): number {
    return (world - this.layoutY) / this.layoutScale;
  }

  private drawBounds(lines: readonly Graphics[], bounds: Rectangle): void {
    placeOutline(
      lines,
      this.displayX(bounds.x),
      this.displayY(bounds.y),
      bounds.width / this.layoutScale,
      bounds.height / this.layoutScale,
    );
  }
}

const app = new Application({
  scenes: { TransformBoundsLab },
  canvas: { width: 1280, height: 720, mount: document.body, sizing: new FixedResolutionCanvasSizing() },
  clearColor: colors.background,
});
await startExample(app, () => app.start(TransformBoundsLab));
