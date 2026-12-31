/// <reference lib="dom" />
import { Application, ResponsiveCanvasSizing, Scene, SceneAvailability, type Seconds } from '@codexo/exojs';
import { Ease, TweenSystem } from '@codexo/exojs/animation';
import { decodeAudioData, Sound, type Voice } from '@codexo/exojs/audio';
import { GamepadButton, Keyboard } from '@codexo/exojs/input';
import { type RenderingContext } from '@codexo/exojs/rendering';

import { type Entry, Flow, type Registry } from './flow.ts';
import { type Delivery, nightPost } from './night-post.ts';
import { courier } from './pip.ts';
import { coastline } from './sky.ts';

declare const __IMPACTS__: string[];
const source = JSON.stringify(nightPost, null, 2);
const inspect = document.querySelector('dialog')!;
const button = (id: string) => document.querySelector<HTMLButtonElement>(`#${id}`)!;
const notice = document.querySelector<HTMLElement>('#notice')!;
const first = button('first');
const second = button('second');
const back = button('back');
const sound = button('sound');
const title = document.querySelector<HTMLElement>('#title')!;
const speech = document.querySelector<HTMLElement>('#speech')!;
const line = document.querySelector<HTMLElement>('#dialog')!;
const state = document.querySelector<HTMLElement>('#state')!;
const isOneOf =
  <T extends string>(...options: T[]) =>
  (value: unknown): value is T =>
    options.some(key => key === value);

class NightPost extends Scene {
  private readonly motion = this.track(new TweenSystem());
  private readonly pip = courier(this);
  private readonly sky = coastline(this);
  private clips: Sound[] = [];
  private voice: Voice | undefined;
  private time = 0;
  private muted = false;
  private shown: Entry | undefined;
  private readonly registry: Registry<Delivery> = {
    actions: {
      camera: {
        channel: 'lens',
        accepts: isOneOf('close', 'wide', 'home'),
        start: shot => {
          const target = { close: { zoom: 1.21, yaw: -0.18 }, home: { zoom: 1, yaw: 0.12 }, wide: { zoom: 0.81, yaw: 0.38 } }[shot];

          return this.motion
            .create(this.pip.lens)
            .to(target, shot === 'home' ? 0.94 : 1.55)
            .easing(Ease.sineInOut)
            .start();
        },
      },
      gesture: {
        channel: 'rig',
        accepts: isOneOf('greet', 'lift', 'bow', 'settle'),
        start: name => this.pip.animation.play(name, { restart: true, fade: 0.18 }),
      },
      light: {
        channel: 'weather',
        accepts: isOneOf('harbor', 'stars', 'off'),
        start: name =>
          this.motion
            .create(this.pip.light)
            .to({ warm: Number(name === 'harbor'), cold: Number(name === 'stars') }, name === 'off' ? 0.82 : 1.62)
            .easing(Ease.sineInOut)
            .start(),
      },
    },
    conditions: { toHarbor: choice => choice === 'harbor' },
    cues: {
      hello: () => {
        this.play(2);
        line.textContent = 'Evening, keeper.';
      },
      ask: () => {
        line.textContent = 'One last spark. Where should I take it?';
      },
      harbor: () => {
        this.play(0);
        line.textContent = 'Look. The fishing boats can find their way home.';
      },
      stars: () => {
        this.play(1);
        line.textContent = 'A whole sky of letters, and every one a wish.';
      },
      quiet: () => {
        this.voice?.stop();
        line.textContent = '';
      },
    },
  };
  private readonly flow = new Flow(source, this.registry);

  public override async load(): Promise<void> {
    try {
      const buffers = await Promise.all(__IMPACTS__.map(data => decodeAudioData(Uint8Array.from(atob(data), c => c.charCodeAt(0)).buffer)));
      this.clips = buffers.map(buffer => this.track(new Sound(buffer)));
    } catch {
      sound.disabled = true;
      notice.textContent = 'Sound unavailable. Captions are on.';
    }
  }

  private play(index: number): void {
    if (this.muted || this.app.audio.locked || !this.clips[index]) {
      return;
    }

    this.voice?.stop();
    this.voice = this.audio.play(this.clips[index], { when: SceneAvailability.Active, volume: 0.55 });
  }

  public override init(): void {
    notice.hidden = !sound.disabled;
    this.root.addChild(this.pip.view.display);
    this.systems.add(this.flow);
    this.flow.start();
    this.refresh();
    document.querySelector('pre')!.textContent = source;
    button('inspect').onclick = () => inspect.showModal();

    sound.onclick = () => {
      this.muted = !this.muted;

      if (this.muted) {
        this.voice?.stop();
      }

      sound.setAttribute('aria-label', this.muted ? 'Enable sounds' : 'Mute sounds');
      document.querySelector('#waves')!.setAttribute('d', this.muted ? 'M16 9l6 6m-6 0 6-6' : 'M16 8q4 4 0 8m3-11q7 7 0 14');
    };

    const activate = (target: HTMLButtonElement) => {
      if (!inspect.open && !target.hidden) {
        target.click();
      }
    };

    this.inputs.onTrigger([Keyboard.One, GamepadButton.South], () => activate(first));
    this.inputs.onTrigger([Keyboard.Two, GamepadButton.West], () => activate(second));
    const leave = () => activate(this.flow.entry?.name === 'delivered' ? first : back);
    this.inputs.onTrigger(GamepadButton.East, leave);
    window.addEventListener(
      'keydown',
      event => {
        if (event.repeat || event.altKey || event.ctrlKey || event.metaKey || inspect.open) {
          return;
        }

        // The DOM controls can own focus between choices. ExoJS routes keys only to a focused surface.
        if (!this.app.input.canvasFocused && (event.key === '1' || event.key === '2')) {
          activate(event.key === '1' ? first : second);
        }

        if (event.key === 'Escape') {
          leave();
        }
      },
      { signal: this.lifecycleSignal },
    );
  }

  private refresh(): void {
    const entry = this.flow.entry;

    if (!entry) {
      notice.hidden = false;
      notice.textContent = 'Delivery interrupted. Reload to restart.';

      return;
    }

    if (this.shown !== entry) {
      this.shown = entry;
      const { name, send } = entry;
      state.textContent = name;
      title.hidden = name !== 'roost';
      const offer = name === 'offer';
      const delivered = name === 'delivered';

      if (name === 'flying' || name === 'approach') {
        line.textContent = '';
      }

      if (name === 'rest') {
        line.textContent = 'Lost the signal. Let’s fly back.';
      }

      back.hidden = !['approach', 'offer', 'flying'].includes(name);
      back.onclick = () => send('back');
      first.disabled = false;
      first.hidden = !['roost', 'offer', 'delivered', 'rest'].includes(name);
      first.textContent = offer ? 'Light the harbor' : delivered ? 'Return' : name === 'rest' ? 'Try again' : 'Call Pip';
      first.onclick = () => send(offer ? 'harbor' : delivered ? 'back' : name === 'rest' ? 'retry' : 'call');
      second.hidden = !offer;
      second.onclick = () => send('stars');
    }

    speech.hidden = !line.textContent;
  }

  public override fixedUpdate(step: Seconds): void {
    this.time += step;
    this.motion.preFrame(step);
    this.pip.animation.update(step);
  }

  public override update(): void {
    this.refresh();
    const { width, height } = this.app;
    const { lens, light } = this.pip;
    this.pip.update(this.time, width / height);
    this.sky(this.time, width, height, lens.zoom, light.warm, light.cold);
  }

  public override draw(context: RenderingContext): void {
    this.pip.view.render(context);
    context.render(this.root);
  }

  public override destroy(): void {
    this.flow.cancel();

    for (const control of [first, second, back, sound, button('inspect')]) {
      control.onclick = null;
    }
  }
}

const backend = new URLSearchParams(location.search).get('backend');
// Match the initial surface to its host, including a cold start in portrait.
const stage = document.querySelector<HTMLElement>('#stage')!;
const width = Math.max(1, stage.clientWidth);
const height = Math.max(1, stage.clientHeight);
const app = new Application({
  backend: { type: backend === 'webgpu' || backend === 'webgl2' ? backend : 'auto' },
  scenes: { NightPost },
  fixedTimeStep: 1 / 60,
  canvas: { mount: '#stage', width, height, sizing: new ResponsiveCanvasSizing({ minAspect: Math.min(width / height, 0.5) }) },
});

app.onError.add(error => console.error(error));

try {
  await app.start(NightPost);
} catch (error) {
  notice.hidden = false;
  notice.textContent = 'Unable to open Night Post. Try a browser with WebGL2 enabled.';

  throw error;
}
