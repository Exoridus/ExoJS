import { Application, Color, FixedResolutionCanvasSizing, Scene } from '@codexo/exojs';
import { AudioOutputClock, type AudioOutputClockSnapshot } from '@codexo/exojs/audio';
import { AudioCalibration, type AudioCalibrationPair } from '@codexo/exojs/audio/dsp';
import { TempoMap } from '@codexo/exojs/audio/music';
import { Graphics, Text } from '@codexo/exojs/rendering';
import { choice, demoPanel, slider, startExample } from '@examples/runtime';

const PAPER = new Color(17, 26, 34);
const INK = new Color(236, 243, 244);
const MUTED = new Color(169, 188, 198);
const RULE = new Color(53, 72, 81);
const OBSERVED = new Color(116, 225, 209);
const APPLIED = new Color(255, 197, 108);
const JITTER_MS = [-2, 1, 0, 3, -1, 1, 2, -2, 0, 2, -1, 0];
const tempo = new TempoMap([
  { beat: 0, bpm: 120 },
  { beat: 32, bpm: 90 },
]);
const layouts = { wide: [900, 404], compact: [450, 152], short: [380, 72] } as const;
const controls = {
  fixture: choice('Synthetic pairs', ['Steady', 'Drifting', 'One outlier']),
  manual: slider('Applied offset', { min: -50, max: 100, step: 0.1, value: 15, format: value => `${value.toFixed(1)} ms` }),
};

const makePairs = (fixture: string): AudioCalibrationPair[] =>
  JITTER_MS.map((noise, index) => {
    const referenceTime = tempo.beatToTime(index * 8);
    const drift = fixture === 'Drifting' ? referenceTime * 0.0006 : 0;
    const outlier = fixture === 'One outlier' && index === 8 ? 0.054 : 0;

    return { referenceTime, observedTime: referenceTime + (35 + noise) / 1000 + drift + outlier };
  });

const signed = (value: number, precision = 1): string => {
  const rounded = Number(value.toFixed(precision));

  return `${rounded > 0 ? '+' : ''}${rounded.toFixed(precision)}`;
};

const latency = (seconds: number | null): string => (seconds === null ? 'unreported' : `${(seconds * 1000).toFixed(1)} ms`);

class CalibrationScene extends Scene {
  private readonly chart = new Graphics();
  private readonly labels: Text[] = [];
  private used = 0;
  private pairs = makePairs('Steady');
  private estimate = AudioCalibration.estimate(this.pairs, 'Synthetic event pairs / Steady');
  private clock: AudioOutputClock | null = null;
  private snapshot: AudioOutputClockSnapshot | null = null;
  private panel!: ReturnType<typeof demoPanel<typeof controls>>;
  private dirty = true;
  private layout: keyof typeof layouts | null = null;

  override init(): void {
    this.root.addChild(this.chart);
    this.panel = demoPanel({
      scene: this,
      layout: 'bar',
      controls,
      actions: {
        'Use median': () => this.panel.set('manual', Math.round(this.estimate.offsetSeconds * 10000) / 10),
        'Read clock': () => {
          try {
            this.clock ??= new AudioOutputClock();
            this.snapshot = this.snapshot ? null : this.clock.snapshot();
            this.panel.status('');
          } catch (error) {
            this.panel.status(`Output clock unavailable: ${String(error)}`, 'warning');
          }

          this.dirty = true;
        },
      },
      onChange: (key, _value, values) => {
        if (key === 'fixture') {
          this.pairs = makePairs(values.fixture);
          this.estimate = AudioCalibration.estimate(this.pairs, `Synthetic event pairs / ${values.fixture}`);
        }

        this.snapshot = null;
        this.dirty = true;
      },
    });
  }

  override update(): void {
    const { width, contentHeight, scale } = this.panel.fit(this.app, this.app.canvas as HTMLCanvasElement);
    let layout: keyof typeof layouts = 'wide';

    if (width < 720 || contentHeight < 280) {
      layout = 'compact';
    }

    if (contentHeight < 112) {
      layout = 'short';
    }

    const [w, h] = layouts[layout];
    const zoom = Math.min(width / w, contentHeight / h);
    this.root.setScale(zoom * scale).setPosition(((width - w * zoom) * scale) / 2, ((contentHeight - h * zoom) * scale) / 2);

    if (!this.dirty && this.layout === layout) {
      return;
    }

    this.layout = layout;
    this.dirty = false;
    this.used = 0;
    this.chart.clear();

    if (layout === 'short') {
      this.showSummary();
    } else if (this.snapshot) {
      this.showClock(this.snapshot, layout === 'compact');
    } else {
      this.showPairs(layout === 'compact');
    }

    for (let i = this.used; i < this.labels.length; i++) {
      this.labels[i]!.visible = false;
    }

    this.panel.actions['Read clock']!.label = this.snapshot ? 'Show pairs' : 'Read clock';
    this.panel.actions['Use median']!.enabled = !this.snapshot;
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

  // At phone preview heights the native control strip leaves room for three readable lines.
  private showSummary(): void {
    if (this.snapshot) {
      const { source, contextTime, performanceTime, baseLatency, outputLatency } = this.snapshot;
      this.label(`Output clock / ${source}`, 7, 0, 17, OBSERVED);
      this.label(`Context ${contextTime.toFixed(3)} s   /   Performance ${performanceTime.toFixed(1)} ms`, 7, 25, 14);
      this.label(`Base ${latency(baseLatency)}   /   Output ${latency(outputLatency)}`, 7, 48, 14, MUTED);

      return;
    }

    const applied = this.panel.values.manual;
    const last = this.pairs[this.pairs.length - 1]!;
    this.label(`Synthetic median ${signed(this.estimate.offsetSeconds * 1000)} ms`, 7, 0, 18, OBSERVED);
    this.label(`Jitter ${latency(this.estimate.jitterSeconds)}   /   Drift ${signed(this.estimate.driftPpm!, 0)} ppm`, 7, 25, 14);
    this.label(
      `Applied ${signed(applied)} ms   /   Last residual ${signed((last.observedTime - last.referenceTime) * 1000 - applied)} ms`,
      7,
      48,
      14,
      APPLIED,
    );
  }

  private showPairs(compact: boolean): void {
    const { estimate, pairs } = this;
    const applied = this.panel.values.manual;
    const measure = signed(estimate.offsetSeconds * 1000);
    const jitter = latency(estimate.jitterSeconds);
    const drift = estimate.driftPpm === null ? 'unknown' : `${signed(estimate.driftPpm, 0)} ppm`;
    const x = compact ? 40 : 64;
    const y = compact ? 51 : 118;
    const w = compact ? 390 : 528;
    const h = compact ? 60 : 174;
    const offsets = pairs.map(pair => (pair.observedTime - pair.referenceTime) * 1000);
    const floor = Math.floor((Math.min(...offsets, applied, 0) - 5) / 20) * 20;
    const ceiling = Math.ceil((Math.max(...offsets, applied) + 5) / 20) * 20;
    const plotY = (ms: number): number => y + (h * (ceiling - ms)) / (ceiling - floor);
    const last = pairs[pairs.length - 1]!;
    this.label('Synthetic timing offsets', compact ? 10 : 24, 0, compact ? 22 : 38);

    if (compact) {
      this.label(`Median ${measure} ms  /  Jitter ${jitter}  /  Drift ${drift}`, 10, 29, 13, MUTED);
    } else {
      this.label('Dots show observed minus reference time in ms. The line shows your applied offset.', 26, 55, 18, MUTED);
      this.label('Median offset', 650, 96, 17, MUTED);
      this.label(`${measure} ms`, 648, 117, 41, OBSERVED);
      this.label('Jitter (median deviation)', 650, 181, 17, MUTED);
      this.label(jitter, 648, 204, 27);
      this.label('Drift across event pairs', 650, 255, 17, MUTED);
      this.label(drift, 648, 279, 27);
    }

    const g = this.chart;
    g.lineWidth = 0;
    g.fillColor = RULE;
    g.drawRectangle(x, plotY(ceiling), w, 1);
    g.drawRectangle(x, plotY(floor), w, 1);
    this.label(`${ceiling}`, compact ? 9 : 23, y - 7, compact ? 12 : 15, MUTED);
    this.label(`${floor}`, compact ? 9 : 23, y + h - 8, compact ? 12 : 15, MUTED);
    g.fillColor = APPLIED;
    g.drawRectangle(x, plotY(applied) - 1, w, 2);

    for (let i = 0; i < pairs.length; i++) {
      const cx = x + (w * pairs[i]!.referenceTime) / last.referenceTime;
      const cy = plotY(offsets[i]!);
      g.fillColor = RULE;
      g.drawRectangle(cx - 1, Math.min(cy, plotY(applied)), 2, Math.abs(plotY(applied) - cy));
      g.fillColor = OBSERVED;
      g.drawCircle(cx, cy, compact ? 3 : 5);
    }

    const captionY = y + h + (compact ? 5 : 12);
    this.label('0 s', x, captionY, compact ? 11 : 15, MUTED);
    this.label(`${last.referenceTime.toFixed(1)} s`, x + w - (compact ? 34 : 43), captionY, compact ? 11 : 15, MUTED);
    const residual = (last.observedTime - applied / 1000 - last.referenceTime) * 1000;
    this.label(`Applied ${signed(applied)} ms`, compact ? 10 : 24, compact ? 133 : 350, compact ? 13 : 20, APPLIED);
    this.label(`Last pair after correction  ${signed(residual)} ms`, compact ? 155 : 255, compact ? 133 : 350, compact ? 13 : 20);

    if (!compact) {
      this.label('These timestamps are generated. Measuring hardware latency requires a physical reference.', 24, 382, 15, MUTED);
    }
  }

  private showClock(snapshot: AudioOutputClockSnapshot, compact: boolean): void {
    const { contextTime, performanceTime, source } = snapshot;
    const x = compact ? 10 : 24;
    this.label('Browser output clock', x, 0, compact ? 22 : 38);
    this.label(source, x, compact ? 28 : 64, compact ? 20 : 37, OBSERVED);
    const explanation =
      source === 'estimated'
        ? 'Audio time paired with a performance-clock reading.'
        : 'The browser correlated an output sample with its presentation time.';
    this.label(explanation, x, compact ? 53 : 118, compact ? 12 : 18, MUTED);
    this.label('Context time', x, compact ? 80 : 180, compact ? 12 : 18, MUTED);
    this.label(`${contextTime.toFixed(3)} s`, x, compact ? 97 : 208, compact ? 20 : 38);
    this.label('Performance time', compact ? 235 : 465, compact ? 80 : 180, compact ? 12 : 18, MUTED);
    this.label(`${performanceTime.toFixed(1)} ms`, compact ? 235 : 465, compact ? 97 : 208, compact ? 20 : 38);
    this.label(
      `Base latency  ${latency(snapshot.baseLatency)}    /    Output latency  ${latency(snapshot.outputLatency)}`,
      x,
      compact ? 132 : 310,
      compact ? 12 : 20,
      MUTED,
    );

    if (!compact) {
      this.label('Reported latencies are telemetry. The paired timestamps already carry their clock correlation.', x, 357, 16, MUTED);
    }
  }

  override destroy(): void {
    this.panel?.dispose();
    super.destroy();
  }
}

const app = new Application({
  scenes: { CalibrationScene },
  canvas: { width: 1280, height: 720, mount: document.body, sizing: new FixedResolutionCanvasSizing() },
  clearColor: PAPER,
});
await startExample(app, () => app.start(CalibrationScene));
