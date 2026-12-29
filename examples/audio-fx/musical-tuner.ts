import { Application, Color, FixedResolutionCanvasSizing, Scene } from '@codexo/exojs';
import { AudioBus, AudioGenerator, AudioInput, getAudioContext, type InputVoice, type RatePitched, type Voice } from '@codexo/exojs/audio';
import { PitchDetector, type PitchObservation } from '@codexo/exojs/audio/dsp';
import { midiToNoteName } from '@codexo/exojs/audio/music';
import { Graphics, Text } from '@codexo/exojs/rendering';
import { demoPanel, slider, startExample, toggle } from '@examples/runtime';

const ink = new Color(232, 241, 242);
const quiet = new Color(170, 190, 199);
const accent = new Color(113, 226, 190);
const grid = new Color(48, 69, 78);
const controls = {
  note: slider('Test note', { min: 48, max: 84, value: 69, step: 1, format: midiToNoteName }),
  tuning: slider('A4 on next start', { min: 430, max: 450, value: 440, step: 1, format: value => `${value} Hz` }),
  vibrato: toggle('Test vibrato', false),
};
const layouts = { wide: [900, 385], compact: [460, 147], short: [380, 66] } as const;

class MusicalTunerScene extends Scene {
  private readonly generator = this.track(new AudioGenerator({ frequency: 440, volume: 0.2 }));
  private readonly graph = new Graphics();
  private readonly labels: Text[] = [];
  private usedLabels = 0;
  private detector: PitchDetector | null = null;
  private input: AudioInput | null = null;
  private voice: InputVoice | null = null;
  private tone: (Voice & RatePitched) | null = null;
  private mutedBus: AudioBus | null = null;
  private context: AudioContext | null = null;
  private request: AbortController | null = null;
  private revision = 0;
  private lastTick = -1;
  private layout: keyof typeof layouts | null = null;
  private source = 'Idle';
  private referenceHz = 440;
  private readonly pitches = new Float32Array(400);
  private readonly times = new Float64Array(400);
  private readonly epochs = new Float64Array(400);
  private writeIndex = 0;
  private count = 0;
  private lastNote = 0;
  private lastVoicedTime = -Infinity;
  private panel!: ReturnType<typeof demoPanel<typeof controls>>;

  override init(): void {
    this.root.addChild(this.graph);
    this.panel = demoPanel({
      scene: this,
      layout: 'bar',
      controls,
      actions: {
        'Test tone': () => void this.start(false),
        'Open microphone': () => void this.start(true),
        Release: () => this.release('Released'),
      },
    });
    this.panel.actions.Release!.enabled = false;
  }

  private async start(microphone: boolean): Promise<void> {
    this.release(microphone ? 'Requesting microphone' : 'Starting test tone');
    this.panel.actions.Release!.enabled = true;
    const revision = this.revision;
    this.referenceHz = this.panel.values.tuning;

    try {
      let source: Voice;

      if (microphone) {
        const request = new AbortController();
        this.request = request;
        const input = await AudioInput.open({
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
          signal: request.signal,
        });

        if (revision !== this.revision) {
          input.destroy();

          return;
        }

        this.request = null;
        this.input = input;

        if (input.state === 'ended' || input.state === 'destroyed') {
          throw new Error('The microphone has already ended.');
        }

        this.voice = this.app.audio.open(input);
        source = this.voice;
        input.onStateChange.add(state => {
          if (revision !== this.revision) {
            return;
          }

          if (state === 'ended' || state === 'destroyed') {
            this.release('Microphone ended');
          } else {
            this.source = state === 'muted' ? 'Microphone muted' : 'Microphone';
          }

          this.lastTick = -1;
        });
      } else {
        // Play only after the muted bus has a live route. The detector taps the voice before this bus.
        const context = getAudioContext();

        if (context.state !== 'running') {
          await context.resume();
        }

        if (revision !== this.revision) {
          return;
        }

        this.mutedBus = new AudioBus('tuner-test', { parent: this.app.audio.master, muted: true });

        if (!this.mutedBus.getInputNode()) {
          throw new Error('The muted test bus is unavailable.');
        }

        const voice = this.app.audio.play(this.generator, { bus: this.mutedBus, detune: (this.panel.values.note - 69) * 100 });

        if (voice.ended || !('detune' in voice)) {
          voice.stop();

          throw new Error('The generator could not start.');
        }

        this.tone = voice;
        source = voice;
      }

      this.context = getAudioContext();
      const detector = new PitchDetector({ source, referenceHz: this.referenceHz });
      this.detector = detector;
      detector.onError.add(error => this.fail(revision, error));
      detector.onObservation.add(this.observe);
      await detector.ready;

      if (revision !== this.revision) {
        return;
      }

      this.source = 'Silent test tone';

      if (this.input) {
        this.source = this.input.state === 'muted' ? 'Microphone muted' : 'Microphone';
      }

      this.lastTick = -1;
    } catch (error) {
      this.fail(revision, error);
    }
  }

  private fail(revision: number, error: unknown): void {
    if (revision !== this.revision) {
      return;
    }

    this.release('Source unavailable');
    this.panel.status(error instanceof Error ? error.message : String(error), 'error');
  }

  private readonly observe = (frame: PitchObservation): void => {
    if (frame.voiced && frame.midi !== null) {
      this.lastVoicedTime = frame.audioTime;
      this.lastNote = Math.round(frame.midi);
    }

    this.pitches[this.writeIndex] = frame.midi ?? NaN;
    this.times[this.writeIndex] = frame.audioTime;
    this.epochs[this.writeIndex] = frame.epoch;
    this.writeIndex = (this.writeIndex + 1) % this.times.length;
    this.count = Math.min(this.count + 1, this.times.length);
  };

  override update(): void {
    const now = this.context?.currentTime ?? 0;

    if (this.tone) {
      // Modulate the native generator voice. Its oscillator continues running between presentation frames.
      const cents = (this.panel.values.note - 69) * 100 + (this.panel.values.vibrato ? 35 * Math.sin(2 * Math.PI * 3 * now) : 0);

      if (this.tone.detune !== cents) {
        this.tone.detune = cents;
      }
    }

    const { width, contentHeight, scale } = this.panel.fit(this.app, this.app.canvas as HTMLCanvasElement);
    let layout: keyof typeof layouts = 'wide';

    if (width < 720 || contentHeight < 280) {
      layout = 'compact';
    }

    if (contentHeight < 110) {
      layout = 'short';
    }

    const [w, h] = layouts[layout];
    const zoom = Math.min(width / w, contentHeight / h);
    this.root.setScale(zoom * scale).setPosition(((width - w * zoom) * scale) / 2, ((contentHeight - h * zoom) * scale) / 2);
    const tick = this.context && this.context.state !== 'running' ? -2 : Math.floor(now * 20);

    if (tick === this.lastTick && layout === this.layout) {
      return;
    }

    this.lastTick = tick;
    this.layout = layout;
    this.graph.clear();
    this.usedLabels = 0;
    const frame = this.detector?.latest;
    const midi = frame?.voiced ? frame.midi : null;
    const name = midi !== null && midi >= 0 && midi <= 127 ? midiToNoteName(midi) : '--';
    const hz = frame?.frequencyHz ? `${frame.frequencyHz.toFixed(2)} Hz` : 'Pitch unavailable';
    const cents =
      frame?.cents === null || frame?.cents === undefined ? '' : `${frame.cents >= 0 ? '+' : ''}${frame.cents.toFixed(1)} cents`;
    const state = `${this.source}  /  A4 ${this.referenceHz} Hz`;
    const level = frame ? `RMS ${frame.rms.toFixed(3)}  /  Peak ${frame.peak.toFixed(3)}  /  Clipped samples ${frame.clippedSamples}` : '';

    if (layout === 'short') {
      this.label('Musical tuner', 7, 0, 15, quiet);
      this.label(state, 135, 0, 14, quiet);
      this.label(`${name}    ${hz}    ${cents}`, 7, 19, 20, accent);
      this.label(level, 7, 47, 13, quiet);
    } else {
      const compact = layout === 'compact';
      this.label('Musical tuner', 12, 0, compact ? 17 : 30);
      this.label(state, compact ? 190 : 470, compact ? 2 : 8, compact ? 13 : 18, quiet);
      this.label(name, 12, compact ? 23 : 47, compact ? 31 : 70, accent);
      this.label(hz, compact ? 105 : 234, compact ? 27 : 57, compact ? 20 : 37);
      this.label(cents, compact ? 315 : 632, compact ? 31 : 69, compact ? 14 : 25, accent);
      this.plot(now, midi, compact);

      if (!compact) {
        if (frame) {
          const pitch = frame.midi === null ? '--' : frame.midi.toFixed(3);
          this.label(
            `MIDI ${pitch}  /  Periodicity ${frame.periodicity.toFixed(3)}  /  Window center ${frame.audioTime.toFixed(3)} s`,
            12,
            326,
            17,
          );
          this.label(level, 12, 355, 17, quiet);
        } else {
          const instruction = this.detector
            ? 'Waiting for a fresh analysis window.'
            : 'Start a silent test tone or open a microphone to observe one sustained note.';
          this.label(instruction, 12, 350, 19, quiet);
        }
      }
    }

    for (let i = this.usedLabels; i < this.labels.length; i++) {
      this.labels[i]!.visible = false;
    }
  }

  private label(value: string, x: number, y: number, size: number, color = ink): void {
    let text = this.labels[this.usedLabels++];

    if (!text) {
      text = new Text('');
      this.labels.push(text);
      this.root.addChild(text);
    }

    text.visible = true;
    text.text = value;
    text.style.fontSize = size;
    text.style.fillColor = color;
    text.setPosition(x, y);
  }

  private plot(now: number, midi: number | null, compact: boolean): void {
    const x = compact ? 42 : 62;
    const y = compact ? 72 : 166;
    const width = compact ? 397 : 807;
    const height = compact ? 54 : 142;
    const target = now - this.lastVoicedTime <= 4 ? this.lastNote : null;
    const namedTarget = target !== null && target >= 0 && target <= 127 ? midiToNoteName(target) : null;
    this.label(
      namedTarget ? `Pitch relative to ${namedTarget} (cents)` : 'Pitch history (cents)',
      12,
      compact ? 54 : 127,
      compact ? 12 : 17,
      quiet,
    );
    this.label('Last 4 s', compact ? 388 : 800, compact ? 54 : 127, compact ? 12 : 17, quiet);
    const g = this.graph;
    g.lineWidth = 0;
    g.fillColor = grid;

    for (const cents of [50, 0, -50]) {
      const row = y + ((50 - cents) / 100) * height;
      g.drawRectangle(x, row, width, cents === 0 ? 2 : 1);
      this.label(cents > 0 ? `+${cents}` : String(cents), 12, row - 7, compact ? 11 : 15, quiet);
    }

    if (target === null) {
      return;
    }

    g.lineWidth = compact ? 2 : 3;
    g.lineColor = accent;
    let previousTime = -Infinity;
    let previousEpoch = -1;

    for (let i = 0; i < this.count; i++) {
      const index = (this.writeIndex + this.times.length - this.count + i) % this.times.length;
      const time = this.times[index]!;
      const cents = (this.pitches[index]! - target) * 100;

      if (time < now - 4 || !Number.isFinite(cents) || Math.abs(cents) > 50) {
        previousTime = -Infinity;
        continue;
      }

      const px = x + width * (1 - (now - time) / 4);
      const py = y + ((50 - cents) / 100) * height;

      if (this.epochs[index] === previousEpoch && time - previousTime < 0.1) {
        g.lineTo(px, py);
      } else {
        g.moveTo(px, py);
      }

      previousEpoch = this.epochs[index]!;
      previousTime = time;
    }

    const end = (this.writeIndex + this.times.length - 1) % this.times.length;

    if (midi !== null && this.count > 0 && previousTime === this.times[end]) {
      g.lineWidth = 0;
      g.fillColor = accent;
      g.drawCircle(
        x + width * (1 - (now - previousTime) / 4),
        y + ((50 - (this.pitches[end]! - target) * 100) / 100) * height,
        compact ? 3 : 5,
      );
    }
  }

  private release(status: string): void {
    this.revision++;
    this.request?.abort();
    this.request = null;
    this.detector?.destroy();
    this.detector = null;
    this.tone?.stop();
    this.tone = null;
    this.mutedBus?.destroy();
    this.mutedBus = null;
    this.voice?.stop();
    this.voice = null;
    this.input?.destroy();
    this.input = null;
    this.context = null;
    this.writeIndex = 0;
    this.count = 0;
    this.lastVoicedTime = -Infinity;
    this.source = status;
    this.lastTick = -1;

    if (this.panel) {
      this.panel.actions.Release!.enabled = false;
      this.panel.status('');
    }
  }

  override destroy(): void {
    this.release('Released');
    this.panel?.dispose();
    super.destroy();
  }
}

const app = new Application({
  scenes: { MusicalTunerScene },
  canvas: { width: 1280, height: 720, mount: document.body, sizing: new FixedResolutionCanvasSizing() },
  clearColor: new Color(14, 25, 32),
});
await startExample(app, () => app.start(MusicalTunerScene));
