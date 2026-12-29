import { Application, Color, FixedResolutionCanvasSizing, Scene, Time } from '@codexo/exojs';
import { getAudioContext } from '@codexo/exojs/audio';
import { PcmStreamSource } from '@codexo/exojs/audio/dsp';
import { BeatDetector, TempoMap } from '@codexo/exojs/audio/music';
import { Graphics, Text } from '@codexo/exojs/rendering';
import { choice, demoPanel, startExample, toggle } from '@examples/runtime';

const PATTERNS = {
  'Four at 120 BPM': { bpm: 120, cycle: 4 },
  'Three at 96 BPM': { bpm: 96, cycle: 3 },
  'Four at 144 BPM': { bpm: 144, cycle: 4 },
} as const;
type Pattern = keyof typeof PATTERNS;
const controls = {
  pattern: choice<Pattern>('Authored pattern', ['Four at 120 BPM', 'Three at 96 BPM', 'Four at 144 BPM']),
  listen: toggle('Listen', false),
};
const BG = new Color(17, 26, 34);
const INK = new Color(235, 243, 244);
const MUTED = new Color(164, 185, 196);
const RULE = new Color(55, 75, 85);
const AUTHORED = new Color(255, 194, 110);
const ESTIMATED = new Color(108, 225, 203);
const MAX_FRAMES = 1_048_576;
const TAKE_STATUS = {
  idle: 'Press Start to generate the pattern.',
  loading: 'Preparing the audio graph...',
  playing: 'Playing',
  silent: 'Silent input',
  finished: 'Take complete',
} as const;

// Synthesize only the transient samples; the remaining PCM is already silent.
const makeRhythm = (map: TempoMap, beats: number, cycle: number, rate: number): Float32Array<ArrayBuffer> => {
  const pcm = new Float32Array(Math.ceil(map.beatToTime(beats) * rate));

  for (let beat = 0; beat < beats; beat++) {
    const start = Math.round(map.beatToTime(beat) * rate);
    const accent = beat % cycle === 0;

    for (let j = 0; j < Math.round(rate * 0.045); j++) {
      const t = j / rate;
      const attack = Math.min(1, j / (0.001 * rate));
      const body = Math.sin(2 * Math.PI * (accent ? 180 : 240) * t) * Math.exp(-t / 0.009);
      const click = Math.sin(2 * Math.PI * 1350 * t) * Math.exp(-t / 0.003);
      pcm[start + j] = (accent ? 0.52 : 0.22) * attack * (body + 0.45 * click);
    }
  }

  return pcm;
};

class RhythmAnalysisScene extends Scene {
  private readonly chart = new Graphics();
  private readonly labels: Text[] = [];
  private used = 0;
  private panel!: ReturnType<typeof demoPanel<typeof controls>>;
  private map = new TempoMap([{ beat: 0, bpm: 120 }]);
  private stream: PcmStreamSource | null = null;
  private detector: BeatDetector | null = null;
  private context: AudioContext | null = null;
  private epoch = 0;
  private startTime = 0;
  private beats = 32;
  private takeState: keyof typeof TAKE_STATUS = 'idle';
  private readonly marks = new Float64Array(32);
  private markCount = 0;
  private lastHit = -Infinity;

  override init(): void {
    this.root.addChild(this.chart);
    this.panel = demoPanel({
      scene: this,
      layout: 'bar',
      controls,
      actions: {
        Start: () => {
          void this.startTake();
        },
        Silence: () => {
          if (this.stream && this.takeState === 'playing') {
            this.stream.output.gain.value = 0;
            this.takeState = 'silent';
          }
        },
        Release: () => this.release(),
      },
      onChange: (key, _value, values) => {
        if (key === 'listen' && this.stream) {
          this.stream.bus = values.listen ? this.app.audio.music : null;
        }

        if (key === 'pattern') {
          this.release();
          const { bpm, cycle } = PATTERNS[values.pattern];
          this.map = new TempoMap([{ beat: 0, bpm }]);
          this.beats = cycle * Math.floor(32 / cycle);
        }
      },
    });
  }

  private async startTake(): Promise<void> {
    this.release();
    const epoch = this.epoch;
    this.takeState = 'loading';

    try {
      const context = getAudioContext();
      this.context = context;
      await context.resume();

      if (epoch !== this.epoch) {
        return;
      }

      const rate = context.sampleRate;
      const { cycle } = PATTERNS[this.panel.values.pattern];
      // Whole accent cycles, sized to a single bounded stream queue even at high graph rates.
      this.beats = cycle * Math.floor(Math.min(32, this.map.timeToBeat(Time.seconds(MAX_FRAMES / rate))) / cycle);
      const pcm = makeRhythm(this.map, this.beats, cycle, rate);
      const stream = new PcmStreamSource({
        channels: 1,
        capacityFrames: pcm.length,
        bus: this.panel.values.listen ? this.app.audio.music : null,
      });
      this.stream = stream;
      stream.onError.add(error => this.fail(epoch, error));
      const detector = new BeatDetector({ source: stream.output });
      this.detector = detector;
      detector.onBeat.add(beat => {
        this.marks[this.markCount++ % this.marks.length] = beat.audioTime;
        this.lastHit = beat.audioTime;
      });
      stream.onEnd.add(() => {
        this.disposeAudio();
        this.takeState = 'finished';
      });
      await Promise.all([stream.ready, detector.ready]);

      if (epoch !== this.epoch) {
        return;
      }

      if (!stream.enqueuePlanar([pcm])) {
        throw new Error('The rhythm did not fit in the PCM queue.');
      }

      this.startTime = Math.ceil((context.currentTime + 0.08) * rate) / rate;

      if (!stream.start(this.startTime)) {
        throw new Error('The PCM stream could not start.');
      }

      stream.close();
      this.takeState = 'playing';
    } catch (error) {
      this.fail(epoch, error);
    }
  }

  private fail(epoch: number, error: unknown): void {
    if (epoch === this.epoch) {
      this.release();
      this.panel.status(String(error), 'warning');
    }
  }

  private disposeAudio(): void {
    this.detector?.destroy();
    this.detector = null;
    this.stream?.destroy();
    this.stream = null;
    this.context = null;
  }

  private release(): void {
    this.epoch++;
    this.disposeAudio();
    this.takeState = 'idle';
    this.markCount = 0;
    this.lastHit = -Infinity;
    this.panel?.status('');
  }

  private label(value: string, x: number, y: number, size: number, color = INK): void {
    let label = this.labels[this.used++];

    if (!label) {
      label = new Text('');
      this.labels.push(label);
      this.root.addChild(label);
    }

    label.visible = true;
    label.text = value;
    label.style.fontSize = size;
    label.style.fillColor = color;
    label.setPosition(x, y);
  }

  override update(): void {
    const { width, contentHeight, scale } = this.panel.fit(this.app, this.app.canvas as HTMLCanvasElement);
    const compact = width < 720 || contentHeight < 280;
    const short = contentHeight < 110;
    const w = compact ? 420 : 920;
    const h = short ? 84 : compact ? 204 : 390;
    const zoom = Math.min(width / w, contentHeight / h);
    this.root.setScale(zoom * scale).setPosition(((width - w * zoom) * scale) / 2, ((contentHeight - h * zoom) * scale) / 2);
    const { bpm, cycle } = PATTERNS[this.panel.values.pattern];
    const now = this.context?.currentTime ?? 0;
    const playing = this.takeState === 'playing' || this.takeState === 'silent';
    const beat =
      this.takeState === 'finished'
        ? this.beats
        : playing
          ? Math.max(0, Math.min(this.beats, this.map.timeToBeat(Time.seconds(now - this.startTime))))
          : 0;
    const track = this.detector;
    const estimated = track?.tempo ?? 0;
    const tempoText = estimated > 0 ? `${estimated.toFixed(1)} BPM` : this.takeState === 'playing' ? 'Acquiring' : 'No estimate';
    const model = track?.meterEstimate.selected;
    const meter = model ? `${model.cyclePulses} pulses${model.phasePulses === null ? ', phase open' : ', phase set'}` : 'undetermined';
    const strength = track?.onsetStrength ?? 0;
    const confidence = track?.beatConfidence ?? 0;
    this.panel.actions.Start!.label = this.takeState === 'idle' ? 'Start' : 'Restart';
    this.panel.actions.Silence!.enabled = this.takeState === 'playing';
    this.panel.actions.Release!.enabled = this.takeState !== 'idle';
    this.chart.clear();
    this.used = 0;

    if (short) {
      this.label(`Authored  ${bpm} BPM   /   beat ${beat.toFixed(1)}`, 6, 0, 20, AUTHORED);
      this.label(`Detected  ${tempoText}   /   pulse score ${confidence.toFixed(2)}`, 6, 29, 17, ESTIMATED);
      this.label(this.takeState === 'idle' ? 'Scroll controls to Start.' : `Experimental cycle  ${meter}`, 6, 56, 16, MUTED);
    } else {
      this.label('Rhythm analysis', 12, 0, compact ? 25 : 39);
      this.label(TAKE_STATUS[this.takeState], 12, compact ? 32 : 54, compact ? 14 : 18, MUTED);
      const x = compact ? 104 : 190;
      const right = w - (compact ? 16 : 26);
      const y1 = compact ? 77 : 139;
      const y2 = compact ? 121 : 225;
      const first = Math.max(0, Math.min(this.beats - 8, Math.floor(beat / 4) * 4));
      const step = (right - x) / 8;
      const g = this.chart;
      g.fillColor = RULE;
      g.drawRectangle(x, y1, right - x, 1);
      g.drawRectangle(x, y2, right - x, 1);
      this.label('Authored', 12, y1 - (compact ? 18 : 34), compact ? 15 : 23, AUTHORED);
      this.label(`${bpm} BPM`, 12, y1 + 1, compact ? 13 : 22);
      this.label('Detected', 12, y2 - (compact ? 17 : 32), compact ? 15 : 23, ESTIMATED);
      this.label(tempoText, 12, y2 + 1, compact ? 13 : 22);
      g.fillColor = AUTHORED;

      for (let i = first; i < first + 8 && i < this.beats; i++) {
        const height = (i % cycle === 0 ? 1 : 0.43) * (compact ? 20 : 37);
        g.drawRectangle(x + (i - first) * step - 2, y1 - height, 4, height);
      }

      g.fillColor = ESTIMATED;

      for (let i = 0; i < Math.min(this.markCount, this.marks.length); i++) {
        const detectedBeat = this.map.timeToBeat(Time.seconds(this.marks[i]! - this.startTime));

        if (detectedBeat >= first && detectedBeat <= first + 8) {
          const pulse = playing && this.marks[i] === this.lastHit ? Math.exp(-Math.max(0, now - this.lastHit) / 0.12) : 0;
          g.drawCircle(x + (detectedBeat - first) * step, y2, (compact ? 4 : 6) + (compact ? 5 : 10) * pulse);
        }
      }

      if (playing) {
        const cursor = x + (beat - first) * step;
        g.fillColor = INK;
        g.drawRectangle(cursor, y1 - 4, 1, y2 - y1 + 8);
      }

      this.label(
        `Beat ${Math.floor(beat) + (beat < this.beats ? 1 : 0)} / ${this.beats}`,
        x,
        y2 + (compact ? 10 : 20),
        compact ? 12 : 16,
        MUTED,
      );
      this.label(`Onset ${strength.toFixed(2)}    Pulse score ${confidence.toFixed(2)}`, 12, compact ? 157 : 301, compact ? 15 : 22);
      this.label(`Experimental cycle  ${meter}`, 12, compact ? 181 : 343, compact ? 14 : 20, MUTED);

      if (!compact) {
        if (Number.isFinite(this.lastHit)) {
          const chartTime = Time.seconds(this.lastHit - this.startTime);
          const nearest = this.map.quantizeBeat(this.map.timeToBeat(chartTime));
          const errorMs = Math.round(1000 * (chartTime - this.map.beatToTime(nearest)));
          this.label(`Last estimate  ${errorMs > 0 ? '+' : ''}${errorMs} ms from nearest chart beat`, x + 170, y2 + 20, 16, MUTED);
        } else {
          this.label('Tall ticks mark accents. Dots mark estimated beats.', x + 170, y2 + 20, 16, MUTED);
        }
      }
    }

    for (let i = this.used; i < this.labels.length; i++) {
      this.labels[i]!.visible = false;
    }
  }

  override destroy(): void {
    this.epoch++;
    this.disposeAudio();
    this.panel?.dispose();
    super.destroy();
  }
}

const app = new Application({
  scenes: { RhythmAnalysisScene },
  canvas: { width: 1280, height: 720, mount: document.body, sizing: new FixedResolutionCanvasSizing() },
  clearColor: BG,
});
await startExample(app, () => app.start(RhythmAnalysisScene));
