import { Application, Color, FixedResolutionCanvasSizing, Scene } from '@codexo/exojs';
import { AudioBus, getAudioContext, Sound, type Voice } from '@codexo/exojs/audio';
import { BeatDetector, type BeatInfo, type BeatMap, type BeatPrediction, OfflineBeatAnalyser } from '@codexo/exojs/audio/music';
import { Graphics, Text } from '@codexo/exojs/rendering';
import { Button } from '@codexo/exojs/ui';
import { demoPanel, startExample, toggle } from '@examples/runtime';

const profiles = ['Steady 4/4', 'Waltz 3/4', 'Compound 6/8', 'Seven pulses', 'Syncopated', 'Tempo ramp', 'Quiet introduction'] as const;
type Profile = (typeof profiles)[number];
const controls = {
  audible: toggle('Listen', true),
};
const DURATION = 24;
const RATE = 48_000;
const GROUND = new Color(14, 23, 28);
const SURFACE = new Color(23, 36, 41);
const INK = new Color(237, 244, 241);
const MUTED = new Color(154, 177, 181);
const RULE = new Color(49, 69, 74);
const CHART = new Color(239, 191, 111);
const LIVE = new Color(106, 224, 193);
const OFFLINE = new Color(137, 186, 233);
const PROVISIONAL = new Color(190, 155, 110);

interface Rhythm {
  readonly buffer: AudioBuffer;
  readonly beats: readonly number[];
  readonly cycle: number;
  readonly caption: string;
}

// Original procedural audio. The authored pulse positions are calculated before
// synthesis and stay independent of both analysis algorithms.
const makeRhythm = (profile: Profile): Rhythm => {
  const buffer = new AudioBuffer({ numberOfChannels: 1, length: DURATION * RATE, sampleRate: RATE });
  const samples = buffer.getChannelData(0);
  const cycle = profile === 'Waltz 3/4' ? 3 : profile === 'Compound 6/8' ? 2 : profile === 'Seven pulses' ? 7 : 4;
  const bpm = profile === 'Waltz 3/4' || profile === 'Compound 6/8' ? 96 : profile === 'Seven pulses' ? 112 : 120;
  const start = profile === 'Quiet introduction' ? 4.2 : 0.2;
  const beats: number[] = [];

  const hit = (time: number, strength: number, frequency: number, decay: number): void => {
    const first = Math.round(time * RATE);
    const count = Math.min(samples.length - first, Math.round(RATE * decay * 7));

    for (let frame = 0; frame < count; frame++) {
      const t = frame / RATE;
      const attack = Math.min(1, t / 0.0007);
      const body = Math.cos(2 * Math.PI * frequency * t) + 0.24 * Math.cos(2 * Math.PI * frequency * 3.17 * t);
      samples[first + frame] += body * attack * Math.exp(-t / decay) * strength;
    }
  };

  for (let index = 0; ; index++) {
    const time = start + (profile === 'Tempo ramp' ? (-96 + Math.sqrt(96 ** 2 + 360 * index)) / 3 : (index * 60) / bpm);

    if (time > DURATION - 0.5) {
      break;
    }

    beats.push(time);
    const period = profile === 'Tempo ramp' ? 60 / (96 + 3 * (time - start)) : 60 / bpm;
    const accent = index % cycle === 0;
    hit(time, accent ? 0.43 : profile === 'Syncopated' ? 0.11 : 0.23, accent ? 105 : 175, 0.027);
    const subdivisions = profile === 'Compound 6/8' ? 3 : 2;

    for (let sub = 1; sub < subdivisions; sub++) {
      hit(time + (sub * period) / subdivisions, profile === 'Syncopated' ? 0.26 : 0.055, 2850, 0.006);
    }

    if (accent) {
      // Quiet pitched colour makes a musical phrase without changing the chart.
      hit(time, 0.07, [130.81, 164.81, 196, 146.83][Math.floor(index / cycle) % 4]!, 0.18);
    }
  }

  const caption =
    profile === 'Tempo ramp'
      ? '96 → 166 pulses/min · continuous acceleration'
      : profile === 'Compound 6/8'
        ? '96 dotted-quarter pulses/min · three eighths per pulse'
        : `${bpm} quarter-note beats/min · ${cycle} pulses per authored bar`;

  return { buffer, beats, cycle, caption };
};

// With pulse intervals above 350 ms, the ±70 ms matching windows do not overlap.
const beatF1 = (reference: readonly number[], estimates: readonly number[]): number => {
  let next = 0;
  let matched = 0;

  for (const estimate of estimates) {
    while (next < reference.length && reference[next]! < estimate - 0.07) {
      next++;
    }

    if (next < reference.length && Math.abs(reference[next]! - estimate) <= 0.07) {
      matched++;
      next++;
    }
  }

  return reference.length + estimates.length > 0 ? (2 * matched) / (reference.length + estimates.length) : 0;
};

class BeatIntelligenceLabScene extends Scene {
  private readonly graphics = new Graphics();
  private readonly previousRhythm = new Button({ label: 'Previous rhythm', height: 44, fontSize: 14 });
  private readonly nextRhythm = new Button({ label: 'Next rhythm', height: 44, fontSize: 14 });
  private readonly meterMode = new Button({ label: 'Meter: estimated', height: 44, fontSize: 14 });
  private readonly subdivision = new Button({ label: 'Predict: beat', height: 44, fontSize: 14 });
  private readonly rhythmControls = [this.previousRhythm, this.nextRhythm, this.meterMode, this.subdivision];
  private profileIndex = 0;
  private authoredMeter = false;
  private divisionIndex = 0;
  private readonly labels: Text[] = [];
  private usedLabels = 0;
  private panel!: ReturnType<typeof demoPanel<typeof controls>>;
  private bus!: AudioBus;
  private rhythm = makeRhythm('Steady 4/4');
  private sound: Sound | null = null;
  private voice: Voice | null = null;
  private detector: BeatDetector | null = null;
  private context: AudioContext | null = null;
  private readonly analyser = new OfflineBeatAnalyser();
  private cancellation: AbortController | null = null;
  private map: BeatMap | null = null;
  private readonly liveBeats: BeatInfo[] = [];
  private readonly onsets: number[] = [];
  private prediction: BeatPrediction | null = null;
  private startTime = 0;
  private epoch = 0;
  private alive = true;
  private playbackLabel = 'Ready to listen';
  private analysisState = 'Analyze to build a reusable beat map';
  private playing = false;
  private loading = false;
  private offlineScore: number | null = null;
  private liveScore: number | null = null;

  override init(): void {
    this.root.addChild(this.graphics);
    this.ui.addChild(...this.rhythmControls);
    this.previousRhythm.onClick.add(() => this.changeRhythm(-1));
    this.nextRhythm.onClick.add(() => this.changeRhythm(1));
    this.meterMode.onClick.add(() => {
      this.authoredMeter = !this.authoredMeter;

      if (this.detector) {
        this.detector.manualMeter = this.authoredMeter ? { cyclePulses: this.rhythm.cycle } : null;
      }
    });
    this.subdivision.onClick.add(() => {
      this.divisionIndex = (this.divisionIndex + 1) % 3;
      this.prediction = null;
    });
    this.bus = this.track(new AudioBus('beat-intelligence-lab', { parent: this.app.audio.music, volume: 0.65 }));
    this.panel = demoPanel({
      scene: this,
      layout: 'bar',
      controls,
      actions: {
        Play: () => {
          void this.play();
        },
        Analyze: () => {
          void this.analyze();
        },
        Stop: () => this.stop(),
      },
      onChange: (_key, _value, values) => {
        this.bus.muted = !values.audible;
      },
    });
  }

  private changeRhythm(direction: number): void {
    this.stop();
    this.cancellation?.abort();
    this.sound?.destroy();
    this.sound = null;
    this.profileIndex = (this.profileIndex + direction + profiles.length) % profiles.length;
    this.rhythm = makeRhythm(profiles[this.profileIndex]!);
    this.map = null;
    this.offlineScore = null;
    this.liveScore = null;
    this.liveBeats.length = 0;
    this.onsets.length = 0;
    this.analysisState = 'Analyze to build a reusable beat map';
  }

  private async play(): Promise<void> {
    this.stop();
    const epoch = this.epoch;
    this.loading = true;
    this.playbackLabel = 'Preparing audio';
    this.liveBeats.length = 0;
    this.onsets.length = 0;
    this.liveScore = null;

    try {
      const context = getAudioContext();
      this.context = context;
      await context.resume();

      if (!this.alive || epoch !== this.epoch) {
        return;
      }

      const detector = new BeatDetector({
        manualMeter: this.authoredMeter ? { cyclePulses: this.rhythm.cycle } : null,
      });
      this.detector = detector;
      await detector.ready;

      if (!this.alive || epoch !== this.epoch) {
        return;
      }

      this.sound ??= new Sound(this.rhythm.buffer);
      this.startTime = context.currentTime + 0.12;
      const voice = this.app.audio.play(this.sound, { bus: this.bus, startAt: this.startTime });
      this.voice = voice;
      detector.source = voice;
      detector.onBeat.add(beat => {
        if (epoch === this.epoch && this.liveBeats.length < 512) {
          this.liveBeats.push({ ...beat });
        }
      });
      detector.onOnset.add(onset => {
        if (epoch === this.epoch && this.onsets.length < 512) {
          this.onsets.push(onset.audioTime - this.startTime);
        }
      });
      voice.onEnd.add(() => {
        if (epoch === this.epoch) {
          this.liveScore = beatF1(
            this.rhythm.beats,
            this.liveBeats.map(beat => beat.audioTime - this.startTime),
          );
          this.playing = false;
          this.playbackLabel = 'Take complete';
          detector.notifyDiscontinuity('eof');
        }
      });
      this.loading = false;
      this.playing = !voice.ended;
      this.playbackLabel = voice.ended ? 'Audio is waiting for a user gesture' : 'Listening to the generated take';
    } catch (error) {
      if (epoch === this.epoch && this.alive) {
        this.stop();
        this.panel.status(String(error), 'warning');
      }
    }
  }

  private stop(): void {
    this.epoch++;
    this.detector?.destroy();
    this.detector = null;
    this.voice?.stop();
    this.voice = null;
    this.playing = false;
    this.loading = false;
    this.prediction = null;
    this.playbackLabel = 'Ready to listen';
  }

  private async analyze(): Promise<void> {
    if (this.cancellation) {
      this.cancellation.abort();

      return;
    }

    const cancellation = new AbortController();
    this.cancellation = cancellation;
    const rhythm = this.rhythm;
    this.analysisState = 'Extracting musical evidence';

    try {
      const map = await this.analyser.analyze(
        {
          channels: [rhythm.buffer.getChannelData(0)],
          sampleRate: rhythm.buffer.sampleRate,
          sourceId: `exojs:beat-lab:1:${profiles[this.profileIndex]}`,
        },
        {
          signal: cancellation.signal,
          onProgress: ({ stage, completed, total }) => {
            if (this.alive && rhythm === this.rhythm) {
              this.analysisState = `${stage} · ${Math.round((100 * completed) / Math.max(1, total))}%`;
            }
          },
        },
      );

      if (this.alive && rhythm === this.rhythm) {
        this.map = map;
        this.offlineScore = beatF1(
          rhythm.beats,
          map.beats.map(beat => beat.time),
        );
        this.analysisState = `${map.beats.length} beats · ${(this.analyser.lastMetrics!.totalMilliseconds / 1000).toFixed(2)} s to analyze`;
      }
    } catch (error) {
      if (this.alive && rhythm === this.rhythm) {
        this.analysisState = cancellation.signal.aborted ? 'Analysis cancelled' : String(error);
      }
    } finally {
      if (this.cancellation === cancellation) {
        this.cancellation = null;
      }
    }
  }

  private label(value: string, x: number, y: number, size: number, color = INK): void {
    let label = this.labels[this.usedLabels++];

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
    const viewport = this.panel.fit(this.app, this.app.canvas as HTMLCanvasElement);
    const { width, scale } = viewport;
    const toolbarWidth = Math.max(1, Math.min(900, width - 24));
    const columns = toolbarWidth >= 680 ? 4 : 2;
    const toolbarHeight = (4 / columns) * 52 + 8;
    const contentHeight = Math.max(0, viewport.contentHeight - toolbarHeight);
    const uiScale = scale / this.ui.uiScale;
    const buttonWidth = (toolbarWidth - (columns - 1) * 8) / columns;

    this.previousRhythm.label = width < 340 ? 'Previous' : 'Previous rhythm';
    this.nextRhythm.label = width < 340 ? 'Next' : 'Next rhythm';
    this.meterMode.label = this.authoredMeter ? 'Meter: authored' : width < 340 ? 'Meter: estimate' : 'Meter: estimated';
    this.subdivision.label = `Predict: ${['beat', '1/2 pulse', '1/4 pulse'][this.divisionIndex]}`;

    for (let index = 0; index < this.rhythmControls.length; index++) {
      this.rhythmControls[index]!.setSize(buttonWidth, 44)
        .setScale(uiScale)
        .setPosition(
          ((width - toolbarWidth) / 2 + (index % columns) * (buttonWidth + 8)) * uiScale,
          (contentHeight + 4 + Math.floor(index / columns) * 52) * uiScale,
        );
    }

    const compact = width < 760 || contentHeight < 320;
    const short = contentHeight < 125;
    const w = compact ? 500 : 1120;
    const h = short ? 100 : compact ? 390 : 490;
    const zoom = Math.min(width / w, contentHeight / h);
    this.root.setScale(zoom * scale).setPosition(((width - w * zoom) * scale) / 2, ((contentHeight - h * zoom) * scale) / 2);
    const detector = this.detector;
    const now = this.context?.currentTime ?? 0;
    const position = this.playing
      ? Math.max(0, Math.min(DURATION, now - this.startTime))
      : this.playbackLabel === 'Take complete'
        ? DURATION
        : 0;
    const schedule = detector?.schedule;

    if (schedule && (!this.prediction || schedule.revision !== this.prediction.revision)) {
      const division = 2 ** this.divisionIndex;
      this.prediction = detector!.quantize(now, division);
    }

    this.panel.actions.Play!.label = this.playing ? 'Restart' : 'Play';
    this.panel.actions.Play!.enabled = !this.loading;
    this.panel.actions.Analyze!.label = this.cancellation ? 'Cancel' : 'Analyze';
    this.panel.actions.Stop!.enabled = this.playing || this.loading;
    this.graphics.clear();
    this.usedLabels = 0;
    const tempo = detector?.tempo ?? 0;
    const tempoText = tempo > 0 ? `${tempo.toFixed(1)} BPM` : 'Acquiring pulse';
    const scoreText = this.offlineScore === null ? 'Offline map pending' : `Offline beat F1 ${this.offlineScore.toFixed(3)}`;

    if (short) {
      this.label('Beat Intelligence Lab', 10, 0, 25);
      this.label(`${tempoText} · ${schedule?.status ?? this.playbackLabel}`, 10, 35, 18, LIVE);
      this.label(`${scoreText} · generated reference`, 10, 65, 16, OFFLINE);
    } else {
      this.label('Beat Intelligence Lab', 20, 6, compact ? 28 : 40);
      this.label(`${profiles[this.profileIndex]} · ${this.rhythm.caption}`, 22, compact ? 45 : 57, compact ? 13 : 17, MUTED);
      this.drawTimeline(position, compact);
      this.drawEvidence(detector, now, compact);
      this.label('Scores describe support, not probabilities.', 22, compact ? 368 : 462, compact ? 12 : 14, MUTED);
    }

    for (let i = this.usedLabels; i < this.labels.length; i++) {
      this.labels[i]!.visible = false;
    }
  }

  private drawTimeline(position: number, compact: boolean): void {
    const g = this.graphics;
    const left = compact ? 90 : 146;
    const right = compact ? 480 : 795;
    const firstY = compact ? 100 : 154;
    const gap = compact ? 55 : 87;
    const x = (time: number): number => left + (time / DURATION) * (right - left);
    const lanes = [
      ['Authored', CHART],
      ['Live', LIVE],
      ['Offline', OFFLINE],
    ] as const;

    for (let lane = 0; lane < lanes.length; lane++) {
      const [name, color] = lanes[lane]!;
      const y = firstY + lane * gap;
      g.fillColor = RULE;
      g.drawRectangle(left, y, right - left, 1);
      this.label(name, 22, y - 10, compact ? 14 : 19, color);
    }

    g.fillColor = CHART;

    for (let i = 0; i < this.rhythm.beats.length; i++) {
      const height = i % this.rhythm.cycle === 0 ? 27 : 11;
      g.drawRectangle(x(this.rhythm.beats[i]!) - 1.5, firstY - height, 3, height);
    }

    for (const onset of this.onsets) {
      if (onset >= 0 && onset <= DURATION) {
        g.fillColor = RULE;
        g.drawRectangle(x(onset), firstY + gap - 21, 2, 14);
      }
    }

    for (const beat of this.liveBeats) {
      const time = beat.audioTime - this.startTime;

      if (time >= 0 && time <= DURATION) {
        g.fillColor = beat.status === 'locked' ? LIVE : PROVISIONAL;
        g.drawCircle(x(time), firstY + gap, beat.isDownbeat ? 5 : 3.5);
      }
    }

    if (this.map) {
      for (const beat of this.map.beats) {
        g.fillColor = OFFLINE;
        g.drawCircle(x(beat.time), firstY + gap * 2, beat.downbeat ? 5 : 3.5);
      }
    }

    if (this.playing) {
      g.fillColor = INK;
      g.drawRectangle(x(position), firstY - 38, 1.5, gap * 2 + 46);
    }

    this.label('0 s', left, firstY + gap * 2 + 13, 12, MUTED);
    this.label(`${DURATION} s`, right - 28, firstY + gap * 2 + 13, 12, MUTED);
    this.label(this.analysisState, left, firstY + gap * 2 + 34, compact ? 12 : 15, OFFLINE);
    const liveQuality =
      this.liveScore === null
        ? `${this.liveBeats.length} live beats · ${this.onsets.length} onsets`
        : `Live F1 ${this.liveScore.toFixed(3)}`;
    const offlineQuality = this.offlineScore === null ? '' : ` · offline F1 ${this.offlineScore.toFixed(3)}`;
    this.label(`${liveQuality}${offlineQuality}`, 22, compact ? 273 : 398, compact ? 13 : 18);

    if (!compact) {
      this.label('This generated take · one-to-one beats within ±70 ms · full duration, including acquisition', 22, 428, 14, MUTED);
    }
  }

  private drawEvidence(detector: BeatDetector | null, now: number, compact: boolean): void {
    const g = this.graphics;
    const x = compact ? 22 : 840;
    const y = compact ? 302 : 102;
    const schedule = detector?.schedule;
    const selected = detector?.meterEstimate.selected;
    const current = this.prediction && detector?.isPredictionCurrent(this.prediction);
    const tempo = detector?.tempo ?? 0;
    const meter = selected
      ? `${selected.cyclePulses} pulses · ${selected.phasePulses === null ? 'phase open' : 'phase set'}`
      : 'Meter undetermined';

    if (compact) {
      this.label(`${tempo > 0 ? `${tempo.toFixed(1)} BPM` : 'Acquiring'} · ${schedule?.status ?? this.playbackLabel}`, x, y, 17, LIVE);
      this.label(`${meter} · ${current ? 'prediction current' : 'no current prediction'}`, x, y + 27, 13, MUTED);

      return;
    }

    g.fillColor = SURFACE;
    g.drawRectangle(820, 91, 280, 353);
    this.label('Estimated pulse', x, y, 17, MUTED);
    this.label(tempo > 0 ? tempo.toFixed(1) : '—', x - 1, y + 23, 46, LIVE);
    this.label(`${schedule?.status ?? 'no valid grid'} · support ${(detector?.beatConfidence ?? 0).toFixed(2)}`, x, y + 82, 15);
    this.label(meter, x, y + 111, 16);
    this.label(
      detector?.meterEstimate.origin === 'manual' ? 'Manual counting context' : 'Cycle evidence; notation stays open',
      x,
      y + 136,
      13,
      MUTED,
    );

    const phase = detector?.beatPhase ?? 0;
    const pulse = detector?.pulse ?? 0;
    g.fillColor = RULE;
    g.drawCircle(x + 197, y + 45, 28);
    g.fillColor = SURFACE;
    g.drawCircle(x + 197, y + 45, 23);
    g.fillColor = LIVE;
    g.drawCircle(x + 197, y + 45, 6 + 9 * pulse);
    g.drawCircle(x + 197 + Math.sin(phase * Math.PI * 2) * 28, y + 45 - Math.cos(phase * Math.PI * 2) * 28, 4);
    const candidates = detector?.tempoCandidates ?? [];
    this.label('Competing tempo evidence', x, y + 169, 15, MUTED);

    for (let i = 0; i < Math.min(3, candidates.length); i++) {
      const candidate = candidates[i]!;
      this.label(`${candidate.bpm.toFixed(1)} BPM`, x, y + 195 + i * 22, 14, i === 0 ? LIVE : MUTED);
      this.label(`score ${candidate.score.toFixed(2)}`, x + 117, y + 195 + i * 22, 13, MUTED);
    }

    const prediction = this.prediction;
    const forecast =
      current && prediction
        ? `Next +${Math.max(0, prediction.audioTime - now).toFixed(2)} s · rev ${prediction.revision}`
        : prediction
          ? 'Prediction revised or expired'
          : 'Waiting for a supported prediction';
    this.label(forecast, x, y + 276, 13, current ? LIVE : MUTED);
    this.label(
      current && prediction ? `Evidence expires in ${Math.max(0, prediction.validUntilAudioTime - now).toFixed(2)} s` : this.playbackLabel,
      x,
      y + 299,
      13,
      MUTED,
    );

    const energy = detector?.bandEnergy;
    const values = [energy?.low ?? 0, energy?.mid ?? 0, energy?.high ?? 0];

    for (let i = 0; i < values.length; i++) {
      const height = 20 * (1 - Math.exp(-values[i]! * 0.3));
      g.fillColor = LIVE;
      g.drawRectangle(602 + i * 63, 107 - height, 42, height);
      this.label(['Low', 'Mid', 'High'][i]!, 602 + i * 63, 113, 11, MUTED);
    }
  }

  override destroy(): void {
    this.alive = false;
    this.cancellation?.abort();
    this.stop();
    this.sound?.destroy();
    this.sound = null;
    this.panel?.dispose();
    super.destroy();
  }
}

const app = new Application({
  scenes: { BeatIntelligenceLabScene },
  canvas: { width: 1280, height: 720, mount: document.body, sizing: new FixedResolutionCanvasSizing() },
  clearColor: GROUND,
});
await startExample(app, () => app.start(BeatIntelligenceLabScene));
