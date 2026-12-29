import { Application, Color, FixedResolutionCanvasSizing, Scene, type SceneTransitionSelection, Time } from '@codexo/exojs';
import { Keyboard } from '@codexo/exojs/input';
import { Graphics, Text } from '@codexo/exojs/rendering';
import {
  BurnAwaySceneTransition,
  ParticleDissolveSceneTransition,
  ParticleMorphSceneTransition,
  ParticleReconstructSceneTransition,
  PixelDissolveSceneTransition,
  PortalSceneTransition,
  StarIrisSceneTransition,
} from '@codexo/exojs/vfx';
import { choice, demoPanel, slider, startExample, toggle } from '@examples/runtime';

let style = 'Dissolve + Reconstruct';
let particleCount = 32768;
let duration = 0.8;
let slowLoading = false;
let navigating = false;
const controls = {
  style: choice(
    'Native effect',
    [
      'Dissolve + Reconstruct',
      'Particle Morph',
      'Particle Dissolve',
      'Particle Reconstruct',
      'Burn Away',
      'Pixel Dissolve',
      'Star Iris',
      'Portal',
    ] as const,
    'Dissolve + Reconstruct',
  ),
  particles: slider('Particle cells', { min: 1024, max: 65536, step: 1024, value: 32768 }),
  duration: slider('Each phase', { min: 0.2, max: 2, step: 0.1, value: 0.8 }),
  slow: toggle('Slow loading hold', false),
};

const transition = (): SceneTransitionSelection => {
  const options = { duration: Time.seconds(duration), seed: 42, cellSize: 14 };
  const particles = { duration: options.duration, seed: options.seed, particleCount, dispersion: 200 };

  if (style === 'Dissolve + Reconstruct') {
    return { exit: new ParticleDissolveSceneTransition(particles), enter: new ParticleReconstructSceneTransition(particles) };
  }

  if (style === 'Particle Morph') {
    // Both scenes stay visible, so the morph takes the time of both phases.
    return new ParticleMorphSceneTransition({ duration: Time.seconds(duration * 2), seed: 42, particleCount, arc: 120 });
  }

  if (style === 'Particle Dissolve') {
    return new ParticleDissolveSceneTransition(particles);
  }

  if (style === 'Particle Reconstruct') {
    return new ParticleReconstructSceneTransition(particles);
  }

  if (style === 'Pixel Dissolve') {
    return new PixelDissolveSceneTransition(options);
  }

  if (style === 'Star Iris') {
    return new StarIrisSceneTransition(options);
  }

  if (style === 'Portal') {
    return new PortalSceneTransition({ ...options, edgeColor: [0.2, 0.55, 1] });
  }

  return new BurnAwaySceneTransition(options);
};

class Landscape extends Scene {
  protected night = false;

  public override async load(): Promise<void> {
    if (slowLoading) {
      await new Promise<void>(resolve => setTimeout(resolve, 1800));
    }
  }

  public override init(): void {
    const background = this.track(new Graphics());
    background.fillColor = new Color(this.night ? 0x101a3d : 0x174c60);
    background.drawRectangle(0, 0, 1200, 720);
    background.fillColor = new Color(this.night ? 0xd5e7ff : 0xffc878);
    background.drawCircle(910, 160, this.night ? 62 : 83);

    for (let index = 0; index < 38; index++) {
      background.fillColor = new Color(this.night ? 0xbed8ff : 0x3e7687);
      background.drawCircle(45 + ((index * 127) % 1120), 25 + ((index * 83) % 260), this.night ? 2 : 1);
    }

    background.fillColor = new Color(this.night ? 0x253259 : 0x2d8190);
    background.drawPolygon([0, 470, 160, 300, 330, 470, 530, 240, 780, 450, 1010, 300, 1200, 460, 1200, 720, 0, 720]);
    background.fillColor = new Color(this.night ? 0x101a29 : 0x133d4a);
    background.drawPolygon([0, 570, 180, 400, 450, 550, 690, 390, 950, 570, 1200, 420, 1200, 720, 0, 720]);
    background.interactive = true;
    background.onPointerTap.add(() => this.navigate());
    const title = this.track(
      new Text(this.night ? 'MIDNIGHT PASSAGE' : 'THE DAYLIGHT SHORE', { fillColor: Color.white, fontSize: 42, fontWeight: 'bold' }),
    );
    title.setPosition(48, 65);
    this.root.addChild(background, title);
    // Construction publishes the panel defaults before the selected values are restored.
    const selectedControls = { style, duration, particleCount, slowLoading };
    const panel = demoPanel({
      scene: this,
      title: 'NATIVE SCENE TRANSITIONS',
      hint: 'Analytic GPU capture particles and procedural GLSL / WGSL. Space replays; slow loading keeps the frame covered.',
      layout: 'bar',
      controls,
      actions: { 'Travel / Space': () => this.navigate() },
      onChange: (_key, _value, values) => {
        style = values.style;
        duration = values.duration;
        particleCount = values.particles;
        slowLoading = values.slow;
      },
    });
    panel.set('style', selectedControls.style as typeof controls.style.value);
    panel.set('duration', selectedControls.duration);
    panel.set('particles', selectedControls.particleCount);
    panel.set('slow', selectedControls.slowLoading);
    panel.status(
      `${this.app.backend.backendType} | analytic vertex execution, no numerical simulation | ${particleCount.toLocaleString()} source cells | no capture readback`,
    );
    this.inputs.onTrigger(Keyboard.Space, () => this.navigate());
  }

  private navigate(): void {
    if (navigating) {
      return;
    }

    navigating = true;
    void this.app.scenes
      .change(this.night ? Daylight : Midnight, { transition: transition() })
      .catch(error => console.error('Native transition failed:', error))
      .finally(() => {
        navigating = false;
      });
  }
}
class Daylight extends Landscape {}
class Midnight extends Landscape {
  protected override night = true;
}

const app = new Application({
  scenes: { Daylight, Midnight },
  canvas: { width: 1200, height: 720, mount: document.body, sizing: new FixedResolutionCanvasSizing() },
  clearColor: Color.black,
});
await startExample(app, () => app.start(Daylight));
