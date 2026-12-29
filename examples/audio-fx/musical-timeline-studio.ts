import { Application, Color, FixedResolutionCanvasSizing, Scene, Time } from '@codexo/exojs';
import { AudioInstrument, AudioOutputClock, AudioRegion, getAudioContext, Sound } from '@codexo/exojs/audio';
import { AudioCalibration, type AudioCalibrationPair } from '@codexo/exojs/audio/dsp';
import { AudioTimeline, type AudioTimelinePlayback, type AudioTimelineTrack, type MusicalClockSnapshot } from '@codexo/exojs/audio/music';
import { Keyboard } from '@codexo/exojs/input';
import { Graphics } from '@codexo/exojs/rendering';
import { Button, Label, Slider } from '@codexo/exojs/ui';
import { startExample } from '@examples/runtime';

const INK = new Color(0xe9f0e9);
const DIM = new Color(0x9baeb0);
const TEAL = new Color(0x8de4c8);
const GOLD = new Color(0xeec47c);
const SURFACE = new Color(0x18272e);
const COLORS = [0x8de4c8, 0x94bde7, 0xeec47c, 0xdf9388, 0xc2acd9];
const NAMES = ['CHORDS', 'MELODY', 'KICK', 'SNARE', 'HI-HAT'];
const DEFAULTS = [
  [0, 4, 8, 12],
  [0, 3, 5, 6, 8, 11, 13, 14],
  [0, 4, 8, 12],
  [2, 6, 10, 14],
  [0, 2, 4, 6, 8, 10, 12, 14],
];

// Original procedural samples: shared decoded resources, no second AudioContext.
const sample = (kind: 'keys' | 'kick' | 'snare' | 'hat' | 'cue'): Sound => {
  const rate = 48000;
  const duration = kind === 'keys' || kind === 'cue' ? 1.6 : 0.35;
  const buffer = new AudioBuffer({ numberOfChannels: 1, sampleRate: rate, length: Math.ceil(rate * duration) });
  const pcm = buffer.getChannelData(0);
  let state = 0x27a0431;

  for (let frame = 0; frame < pcm.length; frame++) {
    const time = frame / rate;
    state = Math.imul(state ^ (state >>> 13), 1597334677) >>> 0;
    const noise = state / 0x80000000 - 1;
    const attack = Math.min(1, time * 1500);
    const fundamental = Math.sin(time * Math.PI * 2 * 261.625565);

    if (kind === 'keys') {
      pcm[frame] = (fundamental + Math.sin(time * Math.PI * 2 * 523.25113) * 0.27) * Math.exp(-time * 1.7) * attack * 0.28;
    } else if (kind === 'kick') {
      pcm[frame] = Math.sin(2 * Math.PI * (48 * time + 2.4 * (1 - Math.exp(-time * 38)))) * Math.exp(-time * 17) * attack * 0.72;
    } else if (kind === 'snare') {
      pcm[frame] = (noise * 0.7 + Math.sin(time * 2 * Math.PI * 185) * 0.3) * Math.exp(-time * 25) * attack * 0.44;
    } else if (kind === 'hat') {
      pcm[frame] = noise * Math.sin(time * 2 * Math.PI * 8357) * Math.exp(-time * 64) * attack * 0.24;
    } else {
      pcm[frame] =
        (Math.sin(time * 2 * Math.PI * 523.25113) + Math.sin(time * 2 * Math.PI * 659.255) + Math.sin(time * 2 * Math.PI * 783.991)) *
        Math.exp(-time * 4) *
        attack *
        0.15;
    }
  }

  return new Sound(buffer);
};

class MusicalTimelineStudio extends Scene {
  private readonly timeline = this.track(new AudioTimeline({ bpm: 112, length: 8, loop: true, seed: 2718 }));
  private readonly clock = new AudioOutputClock();
  private readonly patterns = DEFAULTS.map(steps => Array.from({ length: 16 }, (_, index) => steps.includes(index)));
  private readonly tracks: AudioTimelineTrack[] = [];
  private readonly cells: Button[][] = [];
  private readonly meters: Graphics[] = [];
  private readonly held = new Set<number>();
  private readonly taps: AudioCalibrationPair[] = [];
  private playback: AudioTimelinePlayback | undefined;
  private snapshot: MusicalClockSnapshot | undefined;
  private cueSample!: Sound;
  private playButton!: Button;
  private readout!: Label;
  private status!: Label;
  private score!: Label;
  private tempoLabel!: Label;
  private marker!: Graphics;
  private calibrationMs = 0;
  private lastColumn = -1;
  private combat = false;
  private alive = true;

  public override init(): void {
    this.panel(24, 24, 1232, 104);
    this.panel(24, 146, 960, 402);
    this.panel(1002, 146, 254, 402);
    this.panel(24, 566, 1232, 130);
    this.label('EXOJS / MUSICAL AUDIO', 46, 40, 12, TEAL);
    this.label('Musical Timeline Studio', 44, 60, 33);
    this.label('Compose a phrase. Change the scene. Keep the beat.', 48, 104, 13, DIM);
    this.readout = this.label('READY  /  TWO BARS', 892, 48, 18, TEAL);
    this.label('Space: transport    F: rhythm tap', 892, 83, 13, DIM);
    this.label('FIVE LAYERS / SIXTEEN STEPS', 44, 164, 12, DIM);
    this.label('Click a step to edit future attacks.', 658, 164, 12, DIM);

    const keys = this.track(sample('keys'));
    const piano = this.track(
      new AudioInstrument(
        new AudioRegion({
          sound: keys,
          rootNote: 60,
          envelope: { attack: Time.seconds(0.005), release: Time.seconds(0.18) },
        }),
      ),
    );
    const sounds = [piano, piano, this.track(sample('kick')), this.track(sample('snare')), this.track(sample('hat'))];
    this.cueSample = this.track(sample('cue'));

    for (let row = 0; row < sounds.length; row++) {
      const color = new Color(COLORS[row]!);
      const track = this.timeline.addTrack(sounds[row]!, { name: NAMES[row]!, volume: row === 0 ? 0.32 : 0.6 });
      this.tracks.push(track);
      const y = 214 + row * 60;
      this.label(NAMES[row]!, 44, y + 5, 13, color);
      const mute = this.button('M', 148, y, 34, () => {
        track.muted = !track.muted;
        mute.setFill({ color: track.muted ? color : SURFACE });
        this.playback?.setTrackMute(row, track.muted);
      });
      const solo = this.button('S', 186, y, 34, () => {
        track.solo = !track.solo;
        solo.setFill({ color: track.solo ? color : SURFACE });
        this.playback?.setTrackSolo(row, track.solo);
      });
      const volume = new Slider({ width: 76, height: 22, min: 0, max: 1, value: track.volume, step: 0.02 }).setPosition(228, y + 6);
      volume.onChange.add(value => {
        track.volume = value;
        this.playback?.setTrackVolume(row, value);
      });
      this.ui.addChild(volume);
      const buttons: Button[] = [];

      for (let column = 0; column < 16; column++) {
        const button = this.button('', 326 + column * 39, y, 32, () => {
          this.patterns[row]![column] = !this.patterns[row]![column];
          this.author(row);
          this.playback?.update(this.timeline);
          this.paintSteps();
          this.status.text = 'Future attacks updated. Sounding notes retain their releases.';
        });
        buttons.push(button);

        if (row === 0) {
          this.label(column % 2 === 0 ? String(column / 2 + 1) : '·', 335 + column * 39, 193, 11, DIM);
        }
      }

      this.cells.push(buttons);
      this.author(row);
    }

    this.marker = new Graphics();
    this.marker.fillColor = TEAL;
    this.marker.drawRectangle(0, 0, 2, 286);
    this.marker.setPosition(324, 208);
    this.ui.addChild(this.marker);
    this.label('ADAPTIVE SCENE', 1022, 168, 12, TEAL);
    this.label('One continuous transport', 1022, 190, 14);
    this.button('Exploration', 1022, 228, 214, () => this.intensity(false));
    this.button('Combat', 1022, 272, 214, () => this.intensity(true), GOLD);
    this.button('Victory stinger', 1022, 316, 214, () => {
      if (this.playback?.state === 'playing') {
        this.playback.cue(this.cueSample, { division: 'bar', volume: 0.7 });
        this.status.text = 'Victory cue joins on the next bar. The arrangement keeps running.';
      }
    });
    this.label('Layers enter on a bar boundary\nand crossfade over four beats.', 1022, 370, 13, DIM);

    for (let index = 0; index < 24; index++) {
      const bar = new Graphics();
      bar.fillColor = new Color(COLORS[Math.floor(index / 5) % COLORS.length]!);
      bar.drawRoundedRectangle(0, 0, 5, 64, 2);
      bar.setPosition(1024 + index * 9, 510);
      bar.scale.y = -0.08;
      this.ui.addChild(bar);
      this.meters.push(bar);
    }

    this.playButton = this.button('Play', 44, 586, 94, () => void this.transport(), TEAL);
    this.button('Stop', 146, 586, 82, () => {
      this.playback?.destroy();
      this.playback = undefined;
      this.playButton.label = 'Play';
      this.taps.length = 0;
    });
    this.tempoLabel = this.label('112 BPM', 252, 583, 13, TEAL);
    const tempo = new Slider({ width: 150, height: 26, min: 72, max: 176, value: 112, step: 1 }).setPosition(252, 607);
    tempo.onChange.add(value => {
      this.timeline.bpm = value;

      if (this.playback) {
        this.playback.bpm = value;
      }

      this.tempoLabel.text = `${value} BPM`;
      this.taps.length = 0;
    });
    this.ui.addChild(tempo);
    this.label('SEEK / BEATS', 428, 583, 12, DIM);
    const seek = new Slider({ width: 180, height: 26, min: 0, max: 7.5, value: 0, step: 0.5 }).setPosition(428, 607);
    seek.onChange.add(value => {
      this.playback?.seekBeat(value, 'retrigger');
      this.taps.length = 0;
    });
    this.ui.addChild(seek);
    this.button('Tap rhythm / F', 632, 586, 148, () => this.tap(performance.now()));
    this.button('Calibrate taps', 790, 586, 146, () => {
      if (this.taps.length < 4) {
        this.status.text = 'Tap at least four distinct beats first. This estimates your input/display path.';

        return;
      }

      const result = AudioCalibration.estimate(
        this.taps,
        'Manual keyboard/pointer taps against authored quarter-note audio; browser output-clock mapping.',
      );
      this.calibrationMs = result.offsetSeconds * 1000;
      this.status.text = `Tap offset ${this.calibrationMs.toFixed(1)} ms, spread ${((result.jitterSeconds ?? 0) * 1000).toFixed(1)} ms. No physical latency measurement.`;
    });
    this.score = this.label('Tap F with the pulse', 960, 591, 17, GOLD);
    this.status = this.label('Press Play to unlock audio. Step changes affect future notes.', 44, 660, 13, DIM);
    this.label('Direct samples + instruments · quarter-note authoring · audio clock transport', 44, 636, 12, DIM);
    this.paintSteps();
    this.track(
      this.app.input.onCapture.subscribe(capture => {
        if (capture.device !== 'keyboard' || this.app.platform.textInputFocused) {
          return;
        }

        for (const change of capture.channels) {
          const down = change.value > 0;
          const started = down && !this.held.has(change.channel);

          if (down) {
            this.held.add(change.channel);
          } else {
            this.held.delete(change.channel);
          }

          if (started && change.channel === Keyboard.Space) {
            this.app.interaction.blur();
            void this.transport();
          } else if (started && change.channel === Keyboard.F) {
            this.tap(capture.capturedAt);
          }
        }
      }),
    );
  }

  private author(row: number): void {
    const track = this.tracks[row]!;
    track.clear();
    const melody = [72, 76, 79, 74, 72, 67, 69, 71];

    for (let column = 0; column < 16; column++) {
      if (!this.patterns[row]![column]) {
        continue;
      }

      if (row === 0) {
        const root = [48, 53, 57, 55][Math.floor(column / 4)]!;
        track.chord(column / 2, [root, root + 7, root + 12], Math.min(1.7, 8 - column / 2), 0.7);
      } else if (row === 1) {
        track.note(column / 2, melody[column % melody.length]!, 0.36, column % 4 === 0 ? 0.85 : 0.6);
      } else {
        track.trigger(column / 2, column % 4 === 0 ? 0.95 : 0.65);
      }
    }
  }

  private async transport(): Promise<void> {
    try {
      await getAudioContext().resume();

      if (!this.alive) {
        return;
      }

      if (!this.playback || this.playback.ended) {
        this.playback = this.app.audio.play(this.timeline, { volume: 0.72 });
        this.playback.onScheduleError.add(error => {
          this.status.text = error.message;
        });
      } else if (this.playback.paused) {
        this.playback.resume();
      } else {
        this.playback.pause();
      }

      this.playButton.label = this.playback.paused ? 'Resume' : 'Pause';
      this.status.text = this.playback.paused
        ? 'Paused. Resume continues the same musical position.'
        : 'Playing on the audio clock. Step changes affect future attacks.';
    } catch (error) {
      this.status.text = String(error);
    }
  }

  private intensity(combat: boolean): void {
    this.combat = combat;

    if (this.playback?.state !== 'playing') {
      this.status.text = 'Start the music first, then choose the next scene.';

      return;
    }

    for (const index of [2, 3, 4]) {
      const volume = combat ? 0.85 : index === 4 ? 0.15 : 0.3;
      this.playback.setTrackVolume(index, volume, { division: 'bar', fadeBeats: 4 });
    }

    this.status.text = `${combat ? 'Combat' : 'Exploration'} queued for the next bar, with a four-beat crossfade.`;
  }

  private tap(performanceTime: number): void {
    if (this.playback?.state !== 'playing') {
      return;
    }

    const time = this.clock.performanceToContextTime(performanceTime);
    const position = this.playback.read(undefined, time);
    const nearest = Math.round(position.absoluteBeat);
    const secondsPerBeat = 60 / (position.bpm * position.playbackRate);
    const error = (position.absoluteBeat - nearest) * secondsPerBeat;
    const reference = time - error;

    if (!this.taps.some(pair => Math.abs(pair.referenceTime - reference) < 0.05)) {
      this.taps.push({ referenceTime: reference, observedTime: time });

      if (this.taps.length > 16) {
        this.taps.shift();
      }
    }

    const corrected = error * 1000 - this.calibrationMs;
    this.score.text = `${corrected >= 0 ? '+' : ''}${corrected.toFixed(0)} ms  /  ${Math.abs(corrected) < 45 ? 'ON BEAT' : Math.abs(corrected) < 100 ? 'CLOSE' : 'KEEP GOING'}`;
  }

  private paintSteps(): void {
    this.cells.forEach((row, index) =>
      row.forEach((button, column) => {
        button.setFill({
          color: this.patterns[index]![column] ? new Color(COLORS[index]!) : new Color(column % 4 === 0 ? 0x32424a : 0x23343c),
        });
      }),
    );
  }

  public override update(): void {
    if (!this.playback) {
      this.readout.text = 'READY  /  TWO BARS';

      return;
    }

    const present = this.clock.performanceToContextTime(performance.now());
    this.snapshot = this.playback.read(this.snapshot, present);
    const { beat, beatPhase, bar, state } = this.snapshot;
    this.marker.x = 324 + beat * 78;
    const column = Math.floor(beat * 2);

    if (column !== this.lastColumn || state !== 'playing') {
      this.readout.text = `${state.toUpperCase()}  /  BAR ${bar + 1}  /  BEAT ${((beat % 4) + 1).toFixed(1)}`;
      this.lastColumn = column;
    }

    for (let index = 0; index < this.meters.length; index++) {
      const height = state === 'playing' ? 0.16 + Math.exp(-beatPhase * 6) * (0.25 + 0.55 * Math.sin(index * 0.7 + beat) ** 2) : 0.08;
      this.meters[index]!.scale.y = -height * (this.combat ? 1.2 : 1);
    }
  }

  private panel(x: number, y: number, width: number, height: number): void {
    const shape = new Graphics();
    shape.fillColor = SURFACE;
    shape.drawRoundedRectangle(x, y, width, height, 12);
    this.ui.addChild(shape);
  }

  private label(text: string, x: number, y: number, size: number, color = INK): Label {
    const label = new Label(text, { fontSize: size, fillColor: color }).setPosition(x, y);
    this.ui.addChild(label);

    return label;
  }

  private button(label: string, x: number, y: number, width: number, action: () => void, color = SURFACE): Button {
    const button = new Button({
      label,
      width,
      height: 34,
      color,
      hoverColor: color === SURFACE ? new Color(0x52766d) : color,
      pressedColor: color === SURFACE ? new Color(0x38564e) : color,
      textColor: color === SURFACE ? INK : new Color(0x152a27),
      fontSize: 13,
      cornerRadius: 5,
    }).setPosition(x, y);
    button.setFill({ color }, 'focused');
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
  scenes: { MusicalTimelineStudio },
  canvas: { width: 1280, height: 720, mount: document.body, sizing: new FixedResolutionCanvasSizing() },
  clearColor: new Color(0x0d191f),
});
await startExample(app, () => app.start(MusicalTimelineStudio));
