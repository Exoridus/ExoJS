/* @jsxImportSource @codexo/exojs */
import { Application, Color, Scene } from '@codexo/exojs';
import { jsxTransaction } from '@codexo/exojs/jsx';
import { LightmapLighting, PointLight } from '@codexo/exojs/lighting/2d';
import { Container, Graphics, Sprite, Text, Texture } from '@codexo/exojs/rendering';
import { Label, Panel } from '@codexo/exojs/ui';

const fireTexture = (width: number, height: number) => {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d')!;
  context.fillStyle = '#915433';
  context.fillRect(width / 3, height / 2, width / 3, height / 2);
  context.fillStyle = '#ffae36';
  context.beginPath();
  context.moveTo(width / 2, 0);
  context.lineTo(width, height * 0.65);
  context.lineTo(0, height * 0.65);
  context.fill();

  return new Texture(canvas);
};

// #region guide:scene-composition
class CampScene extends Scene {
  override init(): void {
    const torchTexture = this.track(fireTexture(18, 60));
    const campfireTexture = this.track(fireTexture(48, 36));
    const lighting = new LightmapLighting(this.app, { ambient: new Color(20, 24, 40), scene: this });
    this.systems.add(lighting);

    // Built imperatively because the code below keeps driving it.
    const campfire = new Sprite(campfireTexture);
    campfire.anchor.set(0.5, 1);

    const camp = (
      <Container name="camp" x={this.app.width / 2} y={this.app.height * 0.7}>
        <Graphics
          ref={ground => {
            ground.fillColor = new Color(40, 52, 36);
            ground.drawRectangle(-240, 0, 480, 40);
          }}
        />
        {campfire}
        <PointLight radius={260} color={new Color(255, 170, 80)} y={-24} ref={light => lighting.add(light)} />
        {[-140, 140].map(x => (
          <Container name="torch" x={x}>
            <Sprite texture={torchTexture} anchor={{ x: 0.5, y: 1 }} />
            <PointLight radius={140} color={new Color(255, 200, 120)} y={-48} ref={light => lighting.add(light)} />
          </Container>
        ))}
        <Text text="Camp" fontSize={18} y={24} anchor={{ x: 0.5, y: 0 }} />
      </Container>
    );

    this.root.addChild(camp);
    this.tweens.create(campfire.scale).to({ y: 1.08 }, 0.4).start();
  }
}
// #endregion guide:scene-composition

// #region guide:failed-tree
// Builds the score panel as one unit: if any part of it throws, every node JSX
// built for it is destroyed. The caller's meter is detached and stays alive.
const buildScorePanel = (scoreMeter: Panel): Panel => {
  const panel = new Panel({ width: 240, height: 80 });

  panel.addChild(
    jsxTransaction(() => (
      <Container>
        <Label text="Score" />
        {scoreMeter}
      </Container>
    )),
  );

  return panel;
};
// #endregion guide:failed-tree

export { buildScorePanel };
const app = new Application({ scenes: { CampScene }, canvas: { mount: document.body, width: 640, height: 360 } });
await app.start(CampScene);
