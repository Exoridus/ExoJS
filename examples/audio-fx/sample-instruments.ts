import {
  Application,
  AudioInstrument,
  AudioInstrumentBank,
  AudioRegion,
  Color,
  FixedResolutionCanvasSizing,
  getAudioContext,
  InstrumentPerformance,
  Keyboard,
  Scene,
  Sound,
  Text,
  Time,
} from '@codexo/exojs';
import { loadSfz, MidiInstrumentInput, MusicalSequence, MusicalSequencePlayer, TempoMap } from '@codexo/exojs/audio-fx';
import { choice, demoPanel, slider, startExample, toggle } from '@examples/runtime';

const controls = {
  program: choice('Soundbank program', ['Single sample', 'Split and layers', 'SFZ percussion'] as const, 'Split and layers'),
  note: slider('Root key', { min: 48, max: 76, step: 1, value: 60 }),
  velocity: slider('Strike intensity', { min: 0.1, max: 1, value: 0.68 }),
  sustain: toggle('Sustain'),
  percussion: toggle('Mute percussion'),
};
const tempo = new TempoMap([
  { beat: 0, bpm: 112 },
  { beat: 4, bpm: 132 },
]);
const keys = [Keyboard.A, Keyboard.S, Keyboard.D, Keyboard.F, Keyboard.G, Keyboard.H] as const;
const intervals = [0, 2, 4, 7, 9, 12] as const;

const makeSample = (key: number, bite: number, percussion = false): Sound => {
  const rate = 48000;
  const buffer = new AudioBuffer({ numberOfChannels: 1, length: rate, sampleRate: rate });
  const samples = buffer.getChannelData(0);
  const hz = 440 * 2 ** ((key - 69) / 12);

  for (let frame = 0; frame < samples.length; frame++) {
    const t = frame / rate;
    const phase = 2 * Math.PI * hz * t;
    const amplitude = percussion ? Math.min(1, t * 900) * Math.exp(-t * 18) : 1;
    samples[frame] = (Math.sin(phase) + bite * Math.sin(2 * phase)) * 0.33 * amplitude;
  }

  return new Sound(buffer);
};

const sampleLoop = (rootNote: number): readonly [number, number] => {
  const hz = 440 * 2 ** ((rootNote - 69) / 12);

  return [12 / hz, 96 / hz];
};

class SampleInstrumentsScene extends Scene {
  private readonly low = this.track(makeSample(60, 0.16));
  private readonly high = this.track(makeSample(72, 0.24));
  private readonly bright = this.track(makeSample(60, 0.78));
  private readonly drum = this.track(makeSample(36, 0.1, true));
  private readonly single = this.track(
    new AudioInstrument({
      regions: [new AudioRegion({ sound: this.low, loop: sampleLoop(60) })],
    }),
  );
  private readonly layers = this.track(
    new AudioInstrument({
      regions: [
        new AudioRegion({ sound: this.low, keyRange: [0, 65], loop: sampleLoop(60), gain: 0.62 }),
        new AudioRegion({ sound: this.high, keyRange: [66, 127], rootNote: 72, loop: sampleLoop(72), gain: 0.62 }),
        new AudioRegion({
          sound: this.bright,
          velocityRange: [0.62, 1],
          loop: sampleLoop(60),
          gain: 0.25,
          pan: 0.2,
          envelope: { attack: Time.seconds(0.01), decay: Time.seconds(0.12), sustainLevel: 0.35, release: Time.seconds(0.14) },
        }),
      ],
    }),
  );
  private readonly bank = this.track(
    new AudioInstrumentBank([
      ['Single sample', this.single],
      ['Split and layers', this.layers],
      [0, this.layers],
    ]),
  );
  private readonly drummer = this.track(
    new AudioInstrument({
      regions: [new AudioRegion({ sound: this.drum, fixedPitch: true, oneShot: true })],
    }),
  );
  private readonly pattern = new MusicalSequence({
    tempo,
    length: 8,
    tracks: [
      {
        name: 'Arpeggio',
        sustain: [
          { beat: 2, down: true },
          { beat: 3.5, down: false },
        ],
        notes: Array.from({ length: 16 }, (_, index) => ({
          beat: index / 2,
          duration: 0.4,
          note: [60, 64, 67, 72, 62, 65, 69, 74][index % 8]!,
          velocity: index % 4 === 0 ? 0.82 : 0.48,
        })),
      },
      { name: 'Percussion', notes: Array.from({ length: 8 }, (_, beat) => ({ beat, duration: 0.15, note: 36, velocity: 0.7 })) },
    ],
  });
  private player!: MusicalSequencePlayer;
  private panel!: ReturnType<typeof demoPanel<typeof controls>>;
  private performance: InstrumentPerformance | undefined;
  private midi: MidiInstrumentInput | undefined;
  private midiPort: MIDIInput | undefined;
  private readonly held = new Map<number, number>();
  private readonly activity = new Text('', { fontSize: 24, fillColor: new Color(178, 230, 233) }).setPosition(600, 135);
  private alive = true;
  private label = 'A S D F G H to play. Space to tap the beat.';

  override init(): void {
    this.player = this.track(
      new MusicalSequencePlayer(
        this.app.audio,
        this.pattern,
        [
          { instrument: this.bank.get(0)!, volume: 0.38 },
          { instrument: this.drummer, volume: 0.36 },
        ],
        { loop: { start: 0, end: 8 } },
      ),
    );

    this.panel = demoPanel({
      scene: this,
      title: 'Sample instruments',
      corner: 'top-left',
      controls,
      actions: {
        Chord: () => void this.unlocked(() => this.chord()),
        'Play / Pause loop': () => void this.unlocked(() => (this.player.state === 'playing' ? this.player.pause() : this.player.play())),
        'Tap rhythm cue': () => void this.unlocked(() => this.cue()),
        'Connect MIDI': () => void this.connectMidi(),
      },
      onChange: (key, _, values) => {
        if (key === 'program' && this.panel) {
          this.selectProgram();
        }

        if (key === 'sustain' && this.performance) {
          this.performance.sustain = values.sustain;
        }

        if (key === 'percussion') {
          this.player.setTrackMute(1, values.percussion);
        }
      },
    });

    this.root.addChild(new Text('Musical cues', { fontSize: 45, fillColor: Color.white }).setPosition(600, 68), this.activity);
    this.selectProgram();

    const install = async (): Promise<void> => {
      const sfz = await loadSfz('<group> loop_mode=one_shot amp_veltrack=0\n<region> sample=cue.wav key=36', file => {
        if (file !== 'cue.wav') {
          throw new Error('Unknown generated sample.');
        }

        return this.drum;
      });

      if (!this.alive) {
        sfz.destroy();

        return;
      }

      this.bank.set('SFZ percussion', this.track(sfz));
      await this.bank.prepare();

      if (this.alive && this.panel.values.program === 'SFZ percussion') {
        this.selectProgram();
      }
    };

    void install().catch(error => {
      if (this.alive) {
        this.panel.status(String(error), 'error');
      }
    });

    keys.forEach((key, index) => {
      this.inputs.onStart(key, () => {
        if (!this.performance || this.app.audio.locked) {
          return;
        }

        const note = this.panel.values.program === 'SFZ percussion' ? 36 : this.panel.values.note + intervals[index]!;
        this.held.set(index, note);
        this.performance.noteOn(note, { noteVelocity: this.panel.values.velocity, volume: 0.42 });
      });
      this.inputs.onStop(key, () => {
        const note = this.held.get(index);

        if (note !== undefined) {
          this.performance?.noteOff(note);
        }

        this.held.delete(index);
      });
    });
    this.inputs.onStart(Keyboard.Space, () => void this.unlocked(() => this.cue()));
  }

  private selectProgram(): void {
    this.performance?.destroy();
    this.midi?.destroy();
    this.midi = undefined;
    this.held.clear();
    const instrument = this.bank.get(this.panel.values.program);
    this.performance = instrument ? new InstrumentPerformance(this.app.audio, instrument) : undefined;

    if (this.performance) {
      this.performance.sustain = this.panel.values.sustain;
    }

    if (this.midiPort && instrument) {
      this.midi = new MidiInstrumentInput(this.midiPort, this.app.audio, instrument);
    }
  }

  private async unlocked(action: () => unknown): Promise<void> {
    try {
      const context = getAudioContext();

      if (context.state !== 'running') {
        await context.resume();
      }

      if (this.alive) {
        action();
      }
    } catch (error) {
      if (this.alive) {
        this.panel.status(String(error), 'error');
      }
    }
  }

  private chord(): void {
    const instrument = this.bank.get(this.panel.values.program);

    if (!instrument) {
      return;
    }

    const time = getAudioContext().currentTime + 0.015;
    const notes =
      this.panel.values.program === 'SFZ percussion'
        ? [36]
        : [this.panel.values.note, this.panel.values.note + 4, this.panel.values.note + 7];

    for (const note of notes) {
      this.app.audio.play(instrument, { note, noteVelocity: this.panel.values.velocity, volume: 0.29, startAt: time }).noteOff(time + 0.48);
    }

    this.label = 'Chord queued on the audio clock.';
  }

  private cue(): void {
    const beat = this.player.beat;
    const nearest = Math.round(beat);
    const error = Math.round((tempo.beatToTime(beat) - tempo.beatToTime(nearest)) * 1000);
    const x = nearest % 2 === 0 ? -45 : 45;
    this.app.audio.play(this.drummer, {
      note: 36,
      volume: 0.45,
      position: { x, y: 0 },
      refDistance: 35,
      maxDistance: 180,
    });
    this.label =
      this.player.state === 'playing' ? `${Math.abs(error)} ms from beat ${nearest + 1}` : 'Start the loop to time your next cue.';
  }

  private async connectMidi(): Promise<void> {
    try {
      if (!navigator.requestMIDIAccess) {
        this.panel.status('This browser does not expose Web MIDI.', 'error');

        return;
      }

      const access = await navigator.requestMIDIAccess({ sysex: false });

      if (!this.alive) {
        return;
      }

      this.midiPort = access.inputs.values().next().value;
      this.selectProgram();
      this.panel.status(this.midiPort?.name ?? 'No MIDI input available.');
    } catch (error) {
      if (this.alive) {
        this.panel.status(String(error), 'error');
      }
    }
  }

  override update(): void {
    this.activity.text = `${this.label}\n${this.player.state}   Beat ${(this.player.beat + 1).toFixed(2)}`;
  }

  override destroy(): void {
    this.alive = false;
    this.midi?.destroy();
    this.performance?.destroy();
    this.panel?.dispose();
    super.destroy();
  }
}

const app = new Application({
  scenes: { SampleInstrumentsScene },
  canvas: { width: 1280, height: 720, mount: document.body, sizing: new FixedResolutionCanvasSizing() },
  clearColor: new Color(14, 25, 32),
});
await startExample(app, () => app.start(SampleInstrumentsScene));
