import { Application, Color, FixedResolutionCanvasSizing, Scene, SceneAvailability, type Seconds } from '@codexo/exojs';
import {
  AudioBus,
  AudioEmitterComponent,
  BiquadEffect,
  type PlayOptions,
  type PreparedPlayback,
  type Sound,
  type Voice,
} from '@codexo/exojs/audio';
import { BitCrusherEffect, ReverbEffect } from '@codexo/exojs/audio/dsp';
import { Container, Graphics, type RenderingContext, Text } from '@codexo/exojs/rendering';
import { assets } from '@codexo/exojs-assets';
import { choice, type DemoPanel, demoPanel, slider, startExample, toggle } from '@examples/runtime';

const INK = new Color(232, 237, 241);
const MUTED = new Color(140, 157, 170);
const LEFT = new Color(100, 211, 199);
const RIGHT = new Color(240, 178, 113);
const TRACK = new Color(37, 49, 59);

const createControls = () => ({
  target: choice('Play through', ['Source', 'Left emitter', 'Right emitter'], 'Left emitter'),
  chain: choice('Insert choice', ['Defaults', 'Per-play override', 'Empty list']),
  runtimeCutoff: slider('Latest voice cutoff', { min: 200, max: 6000, step: 50, value: 900 }),
  room: toggle('Shared room bus', true),
});

class SourceEffectsAndEmittersScene extends Scene {
  private sound!: Sound;
  private bus!: AudioBus;
  private room!: ReverbEffect;
  private sourceDefault!: BiquadEffect;
  private overrideEffect!: BiquadEffect;
  private crusher!: BitCrusherEffect;
  private left!: AudioEmitterComponent<Sound>;
  private right!: AudioEmitterComponent<Sound>;
  private readonly leftNode = new Container();
  private readonly rightNode = new Container();
  private readonly graphics = this.track(new Graphics());
  private readonly title = this.track(new Text('Independent voices', { fillColor: INK, align: 'center' })).setAnchor(0.5);
  private readonly details = this.track(new Text('', { fillColor: MUTED, align: 'center' })).setAnchor(0.5);
  private readonly listenerLabel = this.track(new Text('Listener / source', { fillColor: MUTED, align: 'center' })).setAnchor(0.5);
  private readonly leftLabel = new Text('', { fillColor: LEFT, align: 'center' }).setAnchor(0.5);
  private readonly rightLabel = new Text('', { fillColor: RIGHT, align: 'center' }).setAnchor(0.5);
  private panel!: DemoPanel<ReturnType<typeof createControls>>;
  private readonly voices = new Set<Voice>();
  private selected: { voice: Voice; label: string; id: number } | null = null;
  private prepared: PreparedPlayback | null = null;
  private preparedReady = false;
  private alive = true;
  private serial = 0;
  private time = 0;
  private worldWidth = 1280;
  private worldHeight = 450;
  private message = 'Click a control to enable audio, then Play. Every voice loops until stopped.';

  override async load(): Promise<void> {
    const borrowed = await this.loader.load(assets.sounds.voiceMissionComplete);

    // Own a playback descriptor while the loader keeps the decoded asset alive.
    this.sound = this.track(borrowed.clip(0, borrowed.duration));
    this.sound.poolSize = 12;
    this.sound.volume = 0.18;
    this.sound.loop = true;
  }

  override init(): void {
    const audio = this.app.audio;

    // #region guide:source-defaults
    this.sourceDefault = this.track(new BiquadEffect({ type: 'lowpass', frequency: 2400 }));
    this.sound.effects = [this.sourceDefault];
    // #endregion guide:source-defaults

    this.overrideEffect = this.track(new BiquadEffect({ type: 'bandpass', frequency: 2200, resonance: 2 }));
    this.crusher = this.track(new BitCrusherEffect({ bits: 5, frequencyReduction: 0.3, wet: 0.7 }));

    this.bus = new AudioBus('emitter-room', { parent: audio.sound });
    this.room = this.track(new ReverbEffect({ durationSeconds: 0.55, wet: 0.2 }));
    this.bus.addEffect(this.room);
    audio.registerBus(this.bus);

    // #region guide:emitter-defaults
    const leftDefault = this.track(new BiquadEffect({ type: 'highpass', frequency: 900 }));
    const rightDefault = this.track(new BiquadEffect({ type: 'lowpass', frequency: 650 }));
    const spatial = { bus: this.bus, refDistance: 200, maxDistance: 1000 };

    this.left = this.leftNode.addComponent(new AudioEmitterComponent(this.sound, { ...spatial, effects: [leftDefault] }));
    this.right = this.rightNode.addComponent(new AudioEmitterComponent(this.sound, { ...spatial, effects: [rightDefault] }));
    this.root.addChild(this.leftNode, this.rightNode);
    // #endregion guide:emitter-defaults

    this.leftNode.addChild(this.leftLabel);
    this.rightNode.addChild(this.rightLabel);
    this.placeEmitters();

    this.panel = demoPanel({
      scene: this,
      corner: 'bottom-right',
      title: 'Source effects and emitters',
      hint: 'Play creates a fresh effect chain. Empty list removes voice inserts while the shared room bus remains audible.',
      controls: createControls(),
      actions: {
        Play: () => this.play(),
        'Overlap pair': () => this.overlap(),
        'Toggle selected emitter': () => this.toggleEmitter(),
        'Prepare worklet': () => this.prepare(),
        'Start prepared': () => this.startPrepared(),
        'Cancel prepared': () => this.cancelPrepared(),
        'Stop all': () => this.stop(),
      },
      onChange: (key, _value, values) => {
        if (key === 'runtimeCutoff') {
          // #region guide:runtime-effect-edit
          const effect = this.selected?.voice.effects.find(candidate => candidate instanceof BiquadEffect);

          if (effect instanceof BiquadEffect) {
            effect.frequency = values.runtimeCutoff;
          }
          // #endregion guide:runtime-effect-edit
        } else if (key === 'room') {
          this.room.wet = values.room ? 0.2 : 0;
        }
      },
    });
  }

  private canPlay(): boolean {
    if (this.app.audio.locked) {
      this.message = 'Audio is unlocking. Press Play once the audio context is ready.';

      return false;
    }

    return true;
  }

  private play(): void {
    if (!this.canPlay()) {
      return;
    }

    // #region guide:play-overrides
    const { target, chain } = this.panel.values;
    const options: PlayOptions = {};

    if (chain === 'Per-play override') {
      options.effects = [this.overrideEffect];
    } else if (chain === 'Empty list') {
      options.effects = [];
    }

    const voice =
      target === 'Source'
        ? this.audio.play(this.sound, { ...options, bus: this.bus, when: SceneAvailability.Active })
        : (target === 'Left emitter' ? this.left : this.right).play(options);
    // #endregion guide:play-overrides

    this.select(voice, `${target}: ${chain}`);
  }

  private overlap(): void {
    if (!this.canPlay()) {
      return;
    }

    this.select(this.left.play(), 'Left emitter: Defaults');
    this.select(this.right.play(), 'Right emitter: Defaults');
    this.message = 'Both emitters use the same Sound. Each new voice owns a different effect runtime.';
  }

  private select(voice: Voice, label: string): void {
    if (voice.ended) {
      this.message = 'This emitter is disabled. Enable it before creating another voice.';

      return;
    }

    this.voices.add(voice);
    voice.onEnd.add(() => this.voices.delete(voice));
    this.selected = { voice, label, id: ++this.serial };
    const effect = voice.effects.find(candidate => candidate instanceof BiquadEffect);

    if (effect instanceof BiquadEffect) {
      this.panel.set('runtimeCutoff', effect.frequency);
    }

    this.message = `Playing voice ${this.serial}. The latest voice slider edits only this runtime.`;
  }

  private toggleEmitter(): void {
    const target = this.panel.values.target;

    if (target === 'Source') {
      this.message = 'Select Left emitter or Right emitter to change component.enabled.';

      return;
    }

    const emitter = target === 'Left emitter' ? this.left : this.right;

    emitter.enabled = !emitter.enabled;
    this.message = `${target} ${emitter.enabled ? 'enabled; previous voices stay ended' : 'disabled; every owned voice stopped'}.`;
  }

  private prepare(): void {
    if (!this.canPlay()) {
      return;
    }

    this.cancelPrepared();

    try {
      // #region guide:prepared-worklet
      // prepare() creates one silent native voice. Readiness concerns its own
      // cloned worklet runtime, and start() returns that same voice.
      const prepared = this.app.audio.prepare(this.sound, { bus: this.bus, effects: [this.crusher] });

      this.prepared = prepared;
      this.audio.add(prepared.voice, { when: SceneAvailability.Active });
      this.message = 'Preparing a silent voice with its own worklet. Start and Cancel remain explicit.';
      void prepared.ready.then(
        () => {
          if (this.alive && this.prepared === prepared) {
            this.preparedReady = true;
            this.message = 'Prepared worklet is installed. Start plays this exact voice; Cancel releases it.';
          }
        },
        error => {
          if (this.alive && this.prepared === prepared) {
            this.prepared = null;
            this.preparedReady = false;
            this.message = error instanceof Error ? error.message : String(error);
          }
        },
      );
      // #endregion guide:prepared-worklet
    } catch (error) {
      this.message = error instanceof Error ? error.message : String(error);
    }
  }

  private startPrepared(): void {
    const prepared = this.prepared;

    if (prepared === null || !this.preparedReady) {
      this.message = 'Prepare a voice and wait for its worklet to finish before starting.';

      return;
    }

    try {
      // #region guide:start-prepared
      this.select(prepared.start(), 'Prepared worklet');
      this.prepared = null;
      this.preparedReady = false;
      // #endregion guide:start-prepared
    } catch (error) {
      this.message = error instanceof Error ? error.message : String(error);
    }
  }

  private cancelPrepared(): void {
    // #region guide:cancel-prepared
    const prepared = this.prepared;

    this.prepared = null;
    this.preparedReady = false;
    prepared?.cancel();
    // #endregion guide:cancel-prepared
    this.message = 'Preparation cancelled. Its pending setup cannot start playback later.';
  }

  private stop(): void {
    this.cancelPrepared();
    this.left?.stopAll();
    this.right?.stopAll();

    for (const voice of this.voices) {
      voice.stop();
    }

    this.voices.clear();
    this.message = 'All voices stopped. Definitions remain available for the next play.';
  }

  override update(delta: Seconds): void {
    this.time += delta;
    this.placeEmitters();
  }

  private placeEmitters(): void {
    const y = this.worldHeight * 0.55;

    this.leftNode.setPosition(this.worldWidth * (0.25 + 0.11 * Math.sin(this.time * 0.7)), y);
    this.rightNode.setPosition(this.worldWidth * (0.75 + 0.11 * Math.sin(this.time * 0.7 + Math.PI)), y);
    this.app.audio.listener.position.set(this.worldWidth / 2, y);
  }

  override draw(context: RenderingContext): void {
    const { scale, width, topWidth, height, contentHeight, compact } = this.panel.fit(this.app, this.app.canvas as HTMLCanvasElement);
    const rail = this.panel.element.visible ? 324 : 0;
    const worldWidth = (compact ? topWidth : Math.max(1, width - rail)) * scale;
    const worldHeight = (compact ? contentHeight : height) * scale;
    const resized = this.worldWidth !== worldWidth || this.worldHeight !== worldHeight;

    this.worldWidth = worldWidth;
    this.worldHeight = worldHeight;

    if (resized) {
      this.placeEmitters();
    }

    const w = this.worldWidth;
    const h = this.worldHeight;
    const y = h * 0.55;
    const g = this.graphics.clear();

    g.fillColor = TRACK;
    g.drawRoundedRectangle(w * 0.12, y - 3 * scale, w * 0.76, 6 * scale, 3 * scale);
    const radius = (compact ? 12 : 20) * scale;
    g.fillColor = this.left.enabled ? LEFT : MUTED;
    g.drawCircle(this.leftNode.x, this.leftNode.y, radius);
    g.fillColor = this.right.enabled ? RIGHT : MUTED;
    g.drawCircle(this.rightNode.x, this.rightNode.y, radius);
    g.fillColor = INK;
    g.drawCircle(w / 2, y, 7 * scale);
    this.leftLabel.text = `LEFT\nDefault highpass 900 Hz\n${this.left.enabled ? 'enabled' : 'disabled'}`;
    this.rightLabel.text = `RIGHT\nDefault lowpass 650 Hz\n${this.right.enabled ? 'enabled' : 'disabled'}`;
    this.leftLabel.style.fontSize = 13 * scale;
    this.rightLabel.style.fontSize = 13 * scale;
    this.leftLabel.setPosition(0, 52 * scale);
    this.rightLabel.setPosition(0, 52 * scale);
    this.title.style.fontSize = (compact ? 16 : 22) * scale;

    if (compact || w < 590 * scale) {
      this.leftLabel.text = 'HP 900 Hz';
      this.rightLabel.text = 'LP 650 Hz';
      this.leftLabel.setPosition(0, (compact ? 20 : 32) * scale);
      this.rightLabel.setPosition(0, (compact ? 20 : 32) * scale);
    }

    this.title.setPosition(w / 2, h * 0.16);
    this.listenerLabel.style.fontSize = 12 * scale;
    this.listenerLabel.setPosition(w / 2, y - 25 * scale);
    this.details.style.fontSize = 13 * scale;
    const selected = this.selected;
    const selectedText =
      selected === null ? 'No selected voice' : `Latest #${selected.id}: ${selected.label}${selected.voice.ended ? ' (ended)' : ''}`;

    this.details.text = `${this.voices.size} live voices | source lowpass ${this.sourceDefault.frequency} Hz | shared room ${this.panel.values.room ? 'on' : 'off'}\n${selectedText}\nPrepared voice: ${this.prepared === null ? 'none' : this.preparedReady ? 'ready, silent' : 'preparing, silent'}`;

    if (compact || w < 420 * scale) {
      this.details.text = `${this.voices.size} voices   Room ${this.panel.values.room ? 'on' : 'off'}`;
    }

    this.details.setPosition(w / 2, h * 0.89);
    context.render(g);
    context.render(this.root);

    if (!compact) {
      context.render(this.title);
    }

    if (!compact || contentHeight > 130) {
      context.render(this.listenerLabel);
    }

    if (compact && contentHeight <= 130) {
      this.details.setPosition(w / 2, 12 * scale);
    }

    context.render(this.details);
    this.panel.status(`${this.app.audio.locked ? 'Audio locked. ' : ''}${this.message}`);
  }

  override destroy(): void {
    this.alive = false;
    this.stop();

    if (this.bus !== undefined) {
      this.bus.removeEffect(this.room);
      this.app.audio.unregisterBus(this.bus);
      this.bus.destroy();
    }

    this.panel?.dispose();
    super.destroy();
  }
}

const app = new Application({
  scenes: { SourceEffectsAndEmittersScene },
  canvas: { width: 1280, height: 720, mount: document.body, sizing: new FixedResolutionCanvasSizing() },
  clearColor: new Color(11, 17, 22),
});

await startExample(app, () => app.start(SourceEffectsAndEmittersScene));
