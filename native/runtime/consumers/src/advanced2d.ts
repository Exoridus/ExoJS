import { Button } from '@codexo/exojs/ui';
import { Color } from '@codexo/exojs';
import {
  Container,
  DataTexture,
  Graphics,
  RenderTexture,
  type RenderingContext,
  RetainedContainer,
  Sprite,
  Text,
  TextureFormat,
  type Texture,
} from '@codexo/exojs/rendering';
import { Sound } from '@codexo/exojs/audio';

import { ConsumerScene } from './ConsumerScene.ts';
import { recordFeature, runOptions } from './telemetry.ts';

export class Advanced2DScene extends ConsumerScene {
  private texture!: Texture;
  private sound!: Sound;
  private readonly moving: Sprite[] = [];
  private readonly clusters: Container[] = [];
  private readonly miniSource = this.track(new Container());
  private readonly target = this.track(new RenderTexture(240, 140));
  private readonly dynamic = this.track(new DataTexture({ width: 64, height: 32, format: TextureFormat.Rgba8 }));
  private readonly cursor = new Graphics();

  public override async load(): Promise<void> {
    this.texture = await this.loader.load({ type: 'texture', source: './assets/ship.png' });
    this.sound = await this.loader.load({ type: 'sound', source: './assets/tone.wav' });
    await this.loader.load({ type: 'font', source: './assets/font.ttf', family: 'Kenney Future' });
  }

  public override init(): void {
    const retained = new RetainedContainer();

    for (let index = 0; index < 280; index++) {
      const dot = new Sprite(this.texture).setScale(0.1).setPosition(25 + (index % 35) * 26, 110 + Math.floor(index / 35) * 48);
      dot.alpha = 0.3;
      retained.addChild(dot);
    }

    this.root.addChild(retained);

    for (let cluster = 0; cluster < 8; cluster++) {
      const group = new Container();
      group.setPosition(65 + cluster * 116, 330);
      this.clusters.push(group);
      this.root.addChild(group);
    }

    for (let index = 0; index < runOptions.population; index++) {
      const ship = new Sprite(this.texture).setAnchor(0.5).setScale(0.12 + (index % 3) * 0.025);
      ship.setTint(new Color(index % 2 === 0 ? 0x6ab8dc : 0xf2c09b));
      this.clusters[index % this.clusters.length]!.addChild(ship);
      this.moving.push(ship);
    }

    const miniShip = new Sprite(this.texture).setScale(1.8).setPosition(50, 25);
    const miniText = new Text('LIVE RT', { fontSize: 13, fillColor: Color.white }).setPosition(120, 55);
    this.miniSource.addChild(miniShip, miniText);
    this.root.addChild(new Sprite(this.target).setPosition(690, 430));
    const changing = new Sprite(this.dynamic).setPosition(28, 475).setScale(2);
    this.root.addChild(changing);
    this.cursor.fillColor = new Color(0xffc383);
    this.cursor.drawCircle(0, 0, 7);
    this.root.addChild(this.cursor);
    const button = new Button({ label: 'PLAY EXO AUDIO', width: 185, height: 36, fontSize: 11 });
    button.setPosition(205, 500);
    button.onClick.add(() => {
      this.track(
        this.app.audio.onUnlock.subscribe(
          () => {
            this.app.audio.play(this.sound, { volume: 0.12 });
            recordFeature(
              'ExoJS sound playback',
              'pass',
              'AudioSystem.play called after the ordinary browser unlock gesture. Acoustic output requires hardware review.',
            );
          },
          { once: true },
        ),
      );
    });
    this.ui.addChild(button);
    this.track(this.app.input.onPointerMove.subscribe(pointer => this.cursor.setPosition(pointer.x, pointer.y)));
    this.title(
      'RETAINED / DYNAMIC',
      `${runOptions.population.toLocaleString()} sprites, hierarchical updates, text, UI, dynamic upload and live render texture.`,
    );
    recordFeature(
      'Native 2D engine features',
      'pass',
      'Sprite batching, RetainedContainer, Graphics, Text, Button and RenderTexture are active.',
    );
  }

  protected override step(): void {
    for (let index = 0; index < this.moving.length; index++) {
      const phase = index * 2.39996 + this.elapsed * 0.5;
      const radius = 18 + (index % 53) * 0.67;
      this.moving[index]!.setPosition(Math.cos(phase) * radius, Math.sin(phase * 0.8) * (65 + (index % 101)));
    }

    for (let index = 0; index < this.clusters.length; index++) {
      this.clusters[index]!.rotation = Math.sin(this.elapsed + index) * 9;
    }

    for (let index = 0; index < this.dynamic.buffer.length; index += 4) {
      this.dynamic.buffer[index] = (index / 4 + this.elapsed * 45) % 255;
      this.dynamic.buffer[index + 1] = 100;
      this.dynamic.buffer[index + 2] = 160;
      this.dynamic.buffer[index + 3] = 255;
    }

    this.dynamic.commit();
    this.miniSource.rotation = Math.sin(this.elapsed) * 3;
  }

  protected override paint(context: RenderingContext): void {
    context.renderTo(this.miniSource, { target: this.target, clear: new Color(0x17323d) });
    super.paint(context);
  }
}
