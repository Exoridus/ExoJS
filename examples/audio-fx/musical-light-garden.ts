import {
  Application,
  AudioInstrument,
  AudioOutputClock,
  AudioRegion,
  Button,
  Color,
  Container,
  FixedResolutionCanvasSizing,
  getAudioContext,
  Graphics,
  Label,
  Scene,
  type Seconds,
  Sound,
  Texture,
  Time,
  Vector,
} from '@codexo/exojs';
import { AudioAnalyser, AudioTimeline, type AudioTimelinePlayback, BeatDetector, type MusicalClockSnapshot } from '@codexo/exojs/audio-fx';
import { LightmapLighting, PointLight } from '@codexo/exojs/lighting';
import { AlphaFadeOverLifetime, BurstSpawn, ConeDirection, Constant, ParticleSystem } from '@codexo/exojs/vfx';
import { startExample } from '@examples/runtime';

const PALETTE = [0x73dfc1, 0x8eade8, 0xebbf75, 0xc3a3e6];

const tone = (drum: boolean): Sound => {
  const rate = 48000;
  const length = drum ? 14400 : rate * 2;
  const buffer = new AudioBuffer({ numberOfChannels: 1, sampleRate: rate, length });
  const pcm = buffer.getChannelData(0);

  for (let frame = 0; frame < length; frame++) {
    const time = frame / rate;
    pcm[frame] = drum
      ? Math.sin(2 * Math.PI * (54 * time + 2 * (1 - Math.exp(-time * 38)))) * Math.exp(-time * 18) * Math.min(1, time * 1200) * 0.65
      : (Math.sin(time * Math.PI * 440) + Math.sin(time * Math.PI * 880) * 0.16 + Math.sin(time * Math.PI * 1320) * 0.07) * 0.18;
  }

  return new Sound(buffer);
};

class MusicalLightGarden extends Scene {
  private readonly timeline = this.track(new AudioTimeline({ bpm: 104, length: 16, loop: true, seed: 414 }));
  private readonly clock = new AudioOutputClock();
  private readonly grove = new Container();
  private readonly stones: Graphics[] = [];
  private readonly lights: PointLight[] = [];
  private readonly bands: Graphics[] = [];
  private playback: AudioTimelinePlayback | undefined;
  private snapshot: MusicalClockSnapshot | undefined;
  private detector!: BeatDetector;
  private analyser!: AudioAnalyser;
  private particles!: ParticleSystem;
  private burst!: BurstSpawn;
  private title!: Label;
  private readout!: Label;
  private caption!: Label;
  private playButton!: Button;
  private modeButton!: Button;
  private lastBeat = -1;
  private lastBar = -1;
  private estimated = false;
  private alive = true;

  public override init(): void {
    this.systems.add(new LightmapLighting({ ambient: new Color(0x536273), lightResolution: 0.5, shadowResolution: 256 }));
    const floor = new Graphics();
    floor.fillColor = new Color(0x243b46);
    floor.drawRectangle(0, 0, 1280, 720);
    this.root.addChild(floor, this.grove);
    this.grove.setPosition(640, 380);

    const paths = new Graphics();
    paths.lineWidth = 2;
    paths.lineColor = new Color(0x477481);

    for (const radius of [108, 172, 245]) {
      paths.drawCircle(0, 0, radius);
    }

    paths.lineWidth = 1;

    for (let index = 0; index < 24; index++) {
      const angle = (index * Math.PI) / 12;
      paths.drawLine(Math.cos(angle) * 104, Math.sin(angle) * 104, Math.cos(angle) * 252, Math.sin(angle) * 252);
    }

    this.grove.addChild(paths);

    for (let index = 0; index < 12; index++) {
      const stone = new Graphics();
      stone.fillColor = new Color(PALETTE[index % 4]!);
      stone.drawRoundedRectangle(-16, -60 - (index % 3) * 10, 32, 90 + (index % 3) * 10, 12);
      stone.fillColor = new Color(0xe4f1e7);
      stone.drawRoundedRectangle(-3, -44 - (index % 3) * 10, 6, 43, 3);
      this.grove.addChild(stone);
      this.stones.push(stone);
    }

    const seeds = new Graphics();
    seeds.fillColor = new Color(0x688888);

    for (let index = 0; index < 160; index++) {
      const angle = index * 2.399963;
      const radius = 280 + (index % 11) * 10;
      seeds.drawCircle(Math.cos(angle) * radius, Math.sin(angle) * radius * 0.62, 1 + (index % 3));
    }

    this.grove.addChild(seeds);
    const heart = new Graphics();
    heart.fillColor = new Color(0xbde9dd);
    heart.drawCircle(0, 0, 32);
    heart.lineWidth = 3;
    heart.lineColor = new Color(0xe1e5b3);
    heart.drawCircle(0, 0, 48);
    this.grove.addChild(heart);

    for (let index = 0; index < 4; index++) {
      const light = new PointLight({ color: new Color(PALETTE[index]!), radius: 470, intensity: 1.6, softness: 0 });
      this.grove.addChild(light);
      this.lights.push(light);
    }

    const particleTexture = this.track(Texture.fromColor(Color.white, 8));
    this.particles = this.track(new ParticleSystem(particleTexture, { capacity: 768 }));
    this.particles.setPosition(640, 380);
    this.burst = new BurstSpawn({
      schedule: [{ time: 0, count: 36 }],
      lifetime: new Constant(1.1),
      velocity: ConeDirection.omni(80, 235),
      scale: new Constant(new Vector(0.35, 0.35)),
    });
    this.particles.addSpawnModule(this.burst);
    this.particles.addUpdateModule(new AlphaFadeOverLifetime());
    this.root.addChild(this.particles);

    const sample = this.track(tone(false));
    const pad = this.track(
      new AudioInstrument(
        new AudioRegion({
          sound: sample,
          rootNote: 57,
          loop: [0, 2],
          envelope: { attack: Time.seconds(0.06), decay: Time.seconds(0.4), sustainLevel: 0.65, release: Time.seconds(0.28) },
        }),
      ),
    );
    const harmony = this.timeline.addTrack(pad, { name: 'Harmonic garden', volume: 0.4 });
    const melody = this.timeline.addTrack(pad, { name: 'Orbit', volume: 0.25 });
    const pulse = this.timeline.addTrack(this.track(tone(true)), { name: 'Pulse', volume: 0.55 });

    [45, 50, 53, 52].forEach((root, index) => {
      harmony.chord(index * 4, [root, root + 7, root + 12], 3.8, 0.65);
    });

    for (let step = 0; step < 32; step++) {
      melody.note(step / 2, [69, 72, 76, 79, 74, 72, 67, 64][step % 8]!, 0.32, step % 4 === 0 ? 0.8 : 0.5);

      if (step % 2 === 0) {
        pulse.trigger(step / 2, step % 8 === 0 ? 1 : 0.65);
      }
    }

    this.analyser = this.track(new AudioAnalyser({ source: this.app.audio.music, fftSize: 512, smoothingTimeConstant: 0.7 }));
    this.detector = this.track(new BeatDetector({ source: this.app.audio.music }));
    this.detector.onBeat.add(beat => {
      if (this.estimated && this.playback?.state === 'playing' && beat.status === 'locked') {
        this.burst.reset();
      }
    });
    this.title = this.label('The Harmonic Garden', 42, 48, 37, 0xe7f0e9);
    this.label('NATIVE AUDIO × LIGHTING × VFX', 45, 26, 12, 0x91ddc7);
    this.label('A continuous musical clock animates the world.', 45, 99, 16, 0xb4c9c8);
    this.playButton = this.button('Enter the garden', 42, 620, 182, () => void this.transport());
    this.modeButton = this.button('Timing: authored', 238, 620, 190, () => {
      this.estimated = !this.estimated;
      this.modeButton.label = this.estimated ? 'Timing: detected' : 'Timing: authored';
      this.detector.reset();
    });
    this.button('Intensify next bar', 442, 620, 186, () => {
      if (this.playback?.state === 'playing') {
        this.playback.setTrackVolume(1, 0.65, { division: 'bar', fadeBeats: 4 });
        this.playback.setTrackVolume(2, 0.85, { division: 'bar', fadeBeats: 4 });
      }
    });
    this.readout = this.label('AUDIO READY', 965, 54, 18, 0x91ddc7);
    this.caption = this.label('Start with authored time, then compare the estimated live grid.', 44, 675, 14, 0xb4c9c8);
    this.label('SPECTRAL ENERGY', 1014, 570, 11, 0xb4c9c8);

    for (let index = 0; index < 24; index++) {
      const bar = new Graphics();
      bar.fillColor = new Color(PALETTE[Math.floor(index / 6)]!);
      bar.drawRoundedRectangle(0, 0, 5, 90, 2);
      bar.setPosition(1014 + index * 8, 550);
      this.ui.addChild(bar);
      this.bands.push(bar);
    }
  }

  private async transport(): Promise<void> {
    try {
      await getAudioContext().resume();

      if (!this.alive) {
        return;
      }

      if (!this.playback || this.playback.ended) {
        this.playback = this.app.audio.play(this.timeline, { volume: 0.6 });
      } else if (this.playback.paused) {
        this.playback.resume();
      } else {
        this.playback.pause();
      }

      this.detector.reset();
      this.playButton.label = this.playback.paused ? 'Resume music' : 'Pause music';
    } catch (error) {
      this.caption.text = String(error);
    }
  }

  public override update(delta: Seconds): void {
    const playing = this.playback?.state === 'playing';
    const present = this.clock.performanceToContextTime(performance.now());
    this.snapshot = this.playback?.read(this.snapshot, present);
    const beat = this.snapshot?.absoluteBeat ?? 0;
    const phase = this.estimated ? this.detector.beatPhase : (this.snapshot?.beatPhase ?? 0);
    const pulse = playing ? (this.estimated ? this.detector.pulse : Math.exp(-phase * 7)) : 0.15;
    const bar = this.snapshot?.bar ?? 0;

    if (playing && !this.estimated && Math.floor(beat) !== this.lastBeat) {
      this.burst.reset();
      this.lastBeat = Math.floor(beat);
    }

    if (bar !== this.lastBar) {
      this.lastBar = bar;
      this.title.setTextStyle({ fillColor: new Color(PALETTE[bar % 4]!) });

      if (!this.estimated) {
        this.lights.forEach((light, index) => {
          light.color = new Color(PALETTE[(index + bar) % 4]!);
        });
      }
    }

    for (let index = 0; index < this.stones.length; index++) {
      const angle = (index * Math.PI) / 6 + beat * 0.012;
      const ring = index % 2 === 0 ? 169 : 236;
      this.stones[index]!.setPosition(Math.cos(angle) * ring, Math.sin(angle) * ring * 0.68 + Math.sin(beat * 0.4 + index) * 9);
      this.stones[index]!.setRotation(Math.sin(beat * 0.16 + index) * 9);
      this.stones[index]!.setScale(1 + pulse * 0.08);
    }

    for (let index = 0; index < this.lights.length; index++) {
      const angle = (index * Math.PI) / 2 + beat * 0.07;
      this.lights[index]!.setPosition(Math.cos(angle) * 176, Math.sin(angle) * 150);
      this.lights[index]!.intensity = 0.8 + pulse * 1.6;
    }

    const spectrum = this.analyser.getSpectrum();

    for (let index = 0; index < this.bands.length; index++) {
      const bin = Math.min(spectrum.length - 1, Math.floor(2 ** (index / 4)));
      this.bands[index]!.scale.y = -Math.max(0.03, spectrum[bin]! / 255);
    }

    this.particles.update(delta);
    this.readout.text = this.estimated
      ? `ESTIMATED\n${this.detector.tempo.toFixed(1)} pulses/min\nscore ${this.detector.phaseConfidence.toFixed(2)}`
      : `AUTHORED\n104 quarter notes/min\nBar ${bar + 1}`;
    this.caption.text = this.estimated
      ? 'Detected pulses are estimates. Particles use locked beats; a time signature is not assumed.'
      : 'Authored beat phase → continuous pulse. Beat boundary → burst. Bar boundary → light colour.';
  }

  private label(text: string, x: number, y: number, size: number, color: number): Label {
    const label = new Label(text, { fontSize: size, fillColor: new Color(color) }).setPosition(x, y);
    this.ui.addChild(label);

    return label;
  }

  private button(label: string, x: number, y: number, width: number, action: () => void): Button {
    const button = new Button({
      label,
      width,
      height: 38,
      fontSize: 14,
      color: new Color(0x294a4f),
      hoverColor: new Color(0x466e6d),
      textColor: new Color(0xe7f0e9),
      cornerRadius: 6,
    }).setPosition(x, y);
    button.onClick.add(action);
    this.ui.addChild(button);

    return button;
  }

  public override destroy(): void {
    this.alive = false;
    this.playback?.destroy();
    super.destroy();
  }
}

export const app = new Application({
  scenes: { MusicalLightGarden },
  canvas: { width: 1280, height: 720, mount: document.body, sizing: new FixedResolutionCanvasSizing() },
  clearColor: new Color(0x11232a),
});
await startExample(app, () => app.start(MusicalLightGarden));
