// #region guide:orbit
import { Application, FixedResolutionCanvasSizing, Scene, type Seconds } from '@codexo/exojs';
import { Container, Sprite, Texture } from '@codexo/exojs/rendering';

export const mountOrbit = async (
  element: HTMLCanvasElement,
  skyPath: string,
  satellitePath: string,
  settings: { radius: number; speed: number },
): Promise<Application> => {
  class OrbitScene extends Scene {
    private readonly arm = new Container();
    private readonly satellite = new Sprite(satellitePath);

    private sky!: Sprite;

    public override async load(): Promise<void> {
      const { image } = await this.loader.load({
        image: { type: 'svg', source: skyPath, width: 960, height: 420 },
        satellite: { type: 'texture', source: satellitePath },
      });
      this.sky = new Sprite(this.track(new Texture(image)));
    }

    public override init(): void {
      this.arm.setPosition(480, 210);
      this.satellite.setAnchor(0.5).setScale(0.8);
      this.satellite.setPosition(settings.radius, 0);
      this.arm.addChild(this.satellite);
      this.root.addChild(this.sky, this.arm);
    }

    public override update(delta: Seconds): void {
      this.satellite.x = settings.radius;
      this.arm.rotate(settings.speed * delta);
    }
  }

  const app = new Application({
    scenes: { OrbitScene },
    canvas: { element, width: 960, height: 420, sizing: new FixedResolutionCanvasSizing() },
  });

  try {
    await app.start(OrbitScene);

    return app;
  } catch (error) {
    await app.destroy();

    throw error;
  }
};
// #endregion guide:orbit
