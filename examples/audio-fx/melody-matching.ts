import { Application, Color, FixedResolutionCanvasSizing, Scene, type SignalSubscription, Time } from '@codexo/exojs';
import { AudioInput, getAudioContext, type InputVoice } from '@codexo/exojs/audio';
import { PcmStreamSource, PitchDetector, type PitchObservation } from '@codexo/exojs/audio/dsp';
import { MelodyMatcher, MelodyReference, midiToFrequency, midiToNoteName, TempoMap } from '@codexo/exojs/audio/music';
import { Graphics, Text } from '@codexo/exojs/rendering';
import { demoPanel, slider, startExample, toggle } from '@examples/runtime';

const INK = new Color(232, 241, 242);
const MUTED = new Color(156, 179, 191);
const TARGET = new Color(53, 91, 112);
const PERFORMANCE = new Color(106, 230, 186);
const tempo = new TempoMap([{ beat: 0, bpm: 120 }]);
// Original four-second exercise. Null is an authored rest, not missing data.
const reference = new MelodyReference(
  [60, 62, 64, null, 67, 65, 64, 60].map((midi, beat) => ({
    start: tempo.beatToTime(beat),
    end: tempo.beatToTime(beat + 1),
    midi,
    phraseId: 'original-exercise',
  })),
);
const controls = {
  detune: slider('Test pitch error', { min: -100, max: 100, value: 20, step: 5, format: value => `${value} cents` }),
  offset: slider('Observed - reference offset', { min: -250, max: 250, value: 0, step: 5, format: value => `${value} ms` }),
  octave: toggle('Allow octave equivalents', false),
};

class MelodyMatchingScene extends Scene {
  private readonly chart = new Graphics();
  private readonly labels: Text[] = [];
  private usedLabels = 0;
  private panel!: ReturnType<typeof demoPanel<typeof controls>>;
  private detector: PitchDetector | null = null;
  private stream: PcmStreamSource | null = null;
  private input: AudioInput | null = null;
  private inputSubscription: SignalSubscription | null = null;
  private voice: InputVoice | null = null;
  private request: AbortController | null = null;
  private matcher: MelodyMatcher | null = null;
  private revision = 0;
  private origin: number | null = null;
  private appliedOffset = 0;
  private readonly contourTime = new Float64Array(512);
  private readonly contourMidi = new Float32Array(512);
  private count = 0;
  private mode = 'Idle';

  override init(): void {
    this.root.addChild(this.chart);
    this.panel = demoPanel({
      scene: this,
      layout: 'bar',
      controls,
      actions: {
        'Test performance': () => void this.begin(false),
        'Sing with microphone': () => void this.begin(true),
        'Release / cancel': () => this.release(),
      },
    });
    this.panel.status('Local analysis only. Controls apply to the next take. The test signal is silent.');
  }

  private async begin(microphone: boolean): Promise<void> {
    this.release();
    const revision = this.revision;
    this.count = 0;
    this.matcher = null;
    this.origin = null;
    this.mode = microphone ? 'Opening microphone' : 'Preparing test performance';
    this.panel.status(this.mode);

    try {
      let source: InputVoice | GainNode;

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
        this.inputSubscription = input.onStateChange.subscribe(() => {
          this.checkInput(revision);
        });

        if (!this.checkInput(revision)) {
          return;
        }

        this.voice = this.app.audio.open(input);
        source = this.voice;
      } else {
        const stream = new PcmStreamSource({
          channels: 1,
          capacityFrames: Math.min(1048576, Math.ceil(getAudioContext().sampleRate * 4.25)),
        });
        this.stream = stream;
        source = stream.output;
        stream.onError.add(error => this.fail(error, revision));
        await stream.ready;
      }

      if (revision !== this.revision) {
        return;
      }

      const detector = new PitchDetector({ source, minHz: 65, maxHz: 1200 });
      this.detector = detector;
      detector.onError.add(error => this.fail(error, revision));
      detector.onObservation.add(frame => {
        // Track.stop() can change state without emitting an ended event.
        if (this.checkInput(revision)) {
          this.observe(frame);
        }
      });
      await detector.ready;

      if (!this.checkInput(revision)) {
        return;
      }

      if (this.stream) {
        this.fillPerformance(this.stream);
      }

      // Leave a visible count-in for the player and initial native UI/worker warmup.
      this.origin = getAudioContext().currentTime + 3;
      this.appliedOffset = this.panel.values.offset / 1000;
      this.matcher = new MelodyMatcher(reference, {
        referenceStartAudioTime: this.origin,
        offsetSeconds: Time.seconds(this.appliedOffset),
        octaveTolerant: this.panel.values.octave,
        toleranceCents: 50,
      });
      this.stream?.start(this.origin);
      this.mode = microphone ? 'Microphone take' : 'Generated test take';
      this.panel.status(
        microphone
          ? 'Follow the moving chart after the count-in. Release closes the microphone.'
          : 'Generated PCM follows the original chart. No microphone or speaker route.',
        'success',
      );
    } catch (error) {
      this.fail(error, revision);
    }
  }

  private fillPerformance(stream: PcmStreamSource): void {
    const data = new Float32Array(Math.ceil(stream.sampleRate * 4.25));
    const detune = this.panel.values.detune / 100;
    let phase = 0;

    for (let frame = 0; frame < data.length; frame++) {
      const time = frame / stream.sampleRate;
      const note = reference.noteAt(Time.seconds(time));

      if (note?.midi !== null && note?.midi !== undefined) {
        phase = (phase + midiToFrequency(note.midi + detune) / stream.sampleRate) % 1;
        const envelope = Math.min(1, (time - note.start) / 0.015, (note.end - time) / 0.015);
        data[frame] = 0.18 * envelope * (Math.sin(2 * Math.PI * phase) + 0.2 * Math.sin(4 * Math.PI * phase));
      }
    }

    if (!stream.enqueuePlanar([data])) {
      throw new Error('The bounded test performance did not fit in the PCM source.');
    }
  }

  private readonly observe = (frame: PitchObservation): void => {
    if (!this.matcher || this.origin === null) {
      return;
    }

    this.matcher.observe(frame);
    const time = frame.audioTime - this.origin - this.appliedOffset;

    if (time >= 0 && time <= 4 && this.count < this.contourTime.length) {
      this.contourTime[this.count] = time;
      this.contourMidi[this.count] = frame.midi ?? NaN;
      this.count++;
    }
  };

  override update(): void {
    const { width, contentHeight, scale } = this.panel.fit(this.app, this.app.canvas as HTMLCanvasElement);
    const short = contentHeight < 130;
    const compact = width < 720 || contentHeight < 300;
    const w = compact ? 440 : 1000;
    const h = short ? 82 : compact ? 235 : 430;
    const zoom = Math.min(width / w, contentHeight / h);
    this.root.setScale(zoom * scale).setPosition(((width - w * zoom) * scale) / 2, ((contentHeight - h * zoom) * scale) / 2);
    const g = this.chart.clear();
    this.usedLabels = 0;
    const now = this.origin === null ? null : getAudioContext().currentTime - this.origin - this.appliedOffset;

    if (now !== null && now > 4.4 && this.detector) {
      this.release();
      this.mode = 'Completed take';
      this.panel.status('Take complete; input released. Duration evidence is retained for review.', 'success');
    }

    let observed = 0;
    let correct = 0;

    for (let i = 0; i < reference.notes.length; i++) {
      const result = this.matcher?.result(i);
      observed += result?.observedSeconds ?? 0;
      correct += result?.correctSeconds ?? 0;
    }

    this.label('Melody matching', 12, 4, compact ? 24 : 34, INK);
    this.label(
      `${observed.toFixed(2)} s observed / ${correct.toFixed(2)} s correct / 4.00 s authored`,
      12,
      short ? 38 : compact ? 38 : 51,
      compact ? 16 : 22,
      PERFORMANCE,
    );

    if (!short) {
      const x = 35;
      const y = compact ? 83 : 117;
      const chartWidth = w - 60;
      const chartHeight = compact ? 105 : 230;
      g.lineWidth = 1;
      g.lineColor = new Color(43, 61, 73);

      for (let beat = 0; beat <= 8; beat++) {
        g.moveTo(x + (beat / 8) * chartWidth, y).lineTo(x + (beat / 8) * chartWidth, y + chartHeight);
      }

      for (const note of reference.notes) {
        const left = x + (note.start / 4) * chartWidth;
        const noteY = note.midi === null ? y + chartHeight - 15 : y + ((70 - note.midi) / 12) * chartHeight;
        g.lineWidth = 0;
        g.fillColor = TARGET;
        g.drawRoundedRectangle(left + 2, noteY, ((note.end - note.start) / 4) * chartWidth - 4, compact ? 12 : 22, 3);

        if (!compact) {
          this.label(note.midi === null ? 'Rest' : midiToNoteName(note.midi), left + 6, noteY - 25, 16, MUTED);
        }
      }

      g.lineWidth = 2;
      g.lineColor = PERFORMANCE;
      let connected = false;
      let previousTime = -Infinity;

      for (let i = 0; i < this.count; i++) {
        const midi = this.contourMidi[i]!;
        const time = this.contourTime[i]!;

        if (!Number.isFinite(midi)) {
          connected = false;
          continue;
        }

        const px = x + (time / 4) * chartWidth;
        const py = y + ((70 - Math.max(58, Math.min(70, midi))) / 12) * chartHeight + (compact ? 6 : 11);

        if (connected && time - previousTime <= 0.1) {
          g.lineTo(px, py);
        } else {
          g.moveTo(px, py);
        }

        connected = true;
        previousTime = time;
      }

      if (now !== null && now >= 0 && now <= 4) {
        g.lineColor = INK;
        const cursor = x + (now / 4) * chartWidth;
        g.moveTo(cursor, y - 10).lineTo(cursor, y + chartHeight + 10);
      }

      const status = now === null ? 'Choose a source to begin.' : now < 0 ? `Count-in: ${(-now).toFixed(1)} s` : this.mode;
      this.label(status, 12, h - 30, compact ? 16 : 21, MUTED);
    }

    for (let i = this.usedLabels; i < this.labels.length; i++) {
      this.labels[i]!.visible = false;
    }
  }

  private label(value: string, x: number, y: number, size: number, color: Color): void {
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

  private checkInput(revision: number): boolean {
    if (revision !== this.revision) {
      return false;
    }

    const state = this.input?.state;

    if (state !== undefined && state !== 'live') {
      this.fail(new Error(`Microphone ${state}. Take interrupted; collected evidence is retained. Start a new take to resume.`), revision);

      return false;
    }

    return true;
  }

  private fail(error: unknown, revision: number): void {
    if (revision === this.revision) {
      this.release();
      this.mode = 'Unavailable';
      this.panel.status(String(error), 'error');
    }
  }

  private release(): void {
    this.revision++;
    this.request?.abort();
    this.request = null;
    this.inputSubscription?.();
    this.inputSubscription = null;
    this.detector?.destroy();
    this.detector = null;
    this.stream?.destroy();
    this.stream = null;
    this.voice?.stop();
    this.voice = null;
    this.input?.destroy();
    this.input = null;
    this.mode = 'Released';
    this.panel?.status('Input released. Start a new take to reset the comparison.');
  }

  override destroy(): void {
    this.release();
    this.panel?.dispose();
    super.destroy();
  }
}

const app = new Application({
  scenes: { MelodyMatchingScene },
  canvas: { width: 1280, height: 720, mount: document.body, sizing: new FixedResolutionCanvasSizing() },
  clearColor: new Color(17, 26, 34),
});

await startExample(app, () => app.start(MelodyMatchingScene));
