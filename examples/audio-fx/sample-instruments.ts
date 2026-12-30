import { Application, Color, FixedResolutionCanvasSizing, Scene, Time } from '@codexo/exojs';
import {
  AudioInstrument,
  AudioInstrumentBank,
  type AudioRegionOptions,
  type EnvelopeOptions,
  getAudioContext,
  InstrumentPerformance,
  type InstrumentVoice,
  Sound,
} from '@codexo/exojs/audio';
import { loadSfz, MidiInstrumentInput, midiToNoteName } from '@codexo/exojs/audio/music';
import { Keyboard, type Pointer } from '@codexo/exojs/input';
import { Graphics, Text } from '@codexo/exojs/rendering';
import { Button, Slider, Toggle } from '@codexo/exojs/ui';
import { siteUITheme, startExample } from '@examples/runtime';

const ink = new Color(236, 242, 235);
const muted = new Color(141, 161, 163);
const accent = new Color(131, 236, 188);
const amber = new Color(246, 184, 111);
const surface = new Color(22, 38, 42);
const blackKey = new Color(17, 29, 32);
const programs = ['Single sample', 'Velocity layers', 'Round robin', 'SFZ mallet'] as const;
type Program = (typeof programs)[number];
const contours = ['Pluck', 'Pad'] as const;
type Contour = (typeof contours)[number];
const envelopes: Record<Contour, EnvelopeOptions> = {
  Pluck: { attack: Time.seconds(0.004), decay: Time.seconds(0.16), sustainLevel: 0.3, release: Time.seconds(0.18) },
  Pad: { attack: Time.seconds(0.12), decay: Time.seconds(0.24), sustainLevel: 0.72, release: Time.seconds(0.65) },
};
const keyboard = [
  { key: Keyboard.A, offset: 0, label: 'A', slot: 0 },
  { key: Keyboard.W, offset: 1, label: 'W', slot: 0.7, black: true },
  { key: Keyboard.S, offset: 2, label: 'S', slot: 1 },
  { key: Keyboard.E, offset: 3, label: 'E', slot: 1.7, black: true },
  { key: Keyboard.D, offset: 4, label: 'D', slot: 2 },
  { key: Keyboard.F, offset: 5, label: 'F', slot: 3 },
  { key: Keyboard.T, offset: 6, label: 'T', slot: 3.7, black: true },
  { key: Keyboard.G, offset: 7, label: 'G', slot: 4 },
  { key: Keyboard.Y, offset: 8, label: 'Y', slot: 4.7, black: true },
  { key: Keyboard.H, offset: 9, label: 'H', slot: 5 },
  { key: Keyboard.U, offset: 10, label: 'U', slot: 5.7, black: true },
  { key: Keyboard.J, offset: 11, label: 'J', slot: 6 },
  { key: Keyboard.K, offset: 12, label: 'K', slot: 7 },
] as const;

// Original procedural PCM: no recording downloads or third-party sample license.
const makeSample = (root: number, harmonic: number, decay = 0): Sound => {
  const rate = 48000;
  const buffer = new AudioBuffer({ numberOfChannels: 1, length: rate, sampleRate: rate });
  const samples = buffer.getChannelData(0);
  const hz = 440 * 2 ** ((root - 69) / 12);

  for (let frame = 0; frame < samples.length; frame++) {
    const time = frame / rate;
    const phase = 2 * Math.PI * hz * time;
    samples[frame] = (Math.sin(phase) + harmonic * Math.sin(2 * phase) + 0.08 * Math.sin(3 * phase)) * 0.28 * Math.exp(-time * decay);
  }

  return new Sound(buffer);
};

const loopFor = (root: number): readonly [number, number] => {
  const hz = 440 * 2 ** ((root - 69) / 12);

  return [12 / hz, 96 / hz];
};

class InstrumentStudioScene extends Scene {
  private readonly low = this.track(makeSample(60, 0.15));
  private readonly high = this.track(makeSample(72, 0.22));
  private readonly bright = this.track(makeSample(60, 0.8));
  private readonly takes = [0.12, 0.32, 0.58, 0.82].map(harmonic => this.track(makeSample(60, harmonic)));
  private readonly mallets = [this.track(makeSample(60, 0.36, 7)), this.track(makeSample(60, 0.72, 9))];
  private readonly bank = this.track(new AudioInstrumentBank());
  private readonly importRequest = new AbortController();
  private readonly held = new Map<number, number>();
  private readonly active = new Map<InstrumentVoice, { note: number; at: number }>();
  private readonly strikes = new Uint32Array(128);
  private readonly lit = new Set<number>();
  private readonly keys = new Map<number, { button: Button; black: boolean; lit: boolean }>();
  private readonly envelopeGraph = new Graphics();
  private readonly sampleGraph = new Graphics();
  private readonly noteLabel = new Text('Ready to play', { fontSize: 24, fillColor: ink }).setPosition(374, 161);
  private readonly detail = new Text('', { fontSize: 15, fillColor: muted }).setPosition(374, 193);
  private readonly status = new Text('Click a key or play the phrase to unlock audio.', { fontSize: 15, fillColor: muted }).setPosition(
    350,
    661,
  );
  private readonly voicesLabel = new Text('00', { fontSize: 38, fillColor: accent }).setPosition(1164, 148);
  private readonly takeLabel = new Text('TAKE 01 / 04', { fontSize: 14, fillColor: amber }).setPosition(1038, 262);
  private readonly midiLabel = new Text('MIDI optional', { fontSize: 13, fillColor: muted }).setPosition(32, 666);
  private readonly programButtons = new Map<Program, Button>();
  private readonly envelopeButtons = new Map<Contour, Button>();
  private performance: InstrumentPerformance | undefined;
  private midi: MidiInstrumentInput | undefined;
  private midiPort: MIDIInput | undefined;
  private program: Program = 'Round robin';
  private contour: Contour = 'Pluck';
  private velocity = 0.75;
  private bend = 0;
  private expression = 0.85;
  private pan = 0;
  private sustain = false;
  private alive = true;
  private take = 0;
  private lastCount = -1;

  override init(): void {
    this.ui.theme = siteUITheme();
    this.buildBank();
    this.drawSurface();
    this.buildControls();
    this.buildKeyboard();
    this.ui.addChild(
      this.envelopeGraph,
      this.sampleGraph,
      this.noteLabel,
      this.detail,
      this.status,
      this.voicesLabel,
      this.takeLabel,
      this.midiLabel,
    );
    this.selectProgram();
    this.app.input.onPointerUp.add(this.releasePointer);
    this.app.input.onPointerCancel.add(this.releasePointer);
    this.app.onVisibilityChange.add(this.visibilityChanged);
    this.inputs.onStart(Keyboard.Space, () => void this.unlocked(() => this.playPhrase()));
    window.__EXAMPLE_PREVIEW_AUTOPLAY__ = this.preview;
    void this.loadMallets();
  }

  private buildBank(): void {
    // The simple workflow is deliberately a single constructor argument.
    const single = this.track(new AudioInstrument(this.low));
    this.bank.set('Single sample', single);
    this.bank.set(0, single);

    for (const contour of contours) {
      const envelope = envelopes[contour];
      const regions: AudioRegionOptions[] = [
        { sound: this.low, keyRange: [0, 65], rootNote: 60, loop: loopFor(60), gain: 0.65, envelope },
        { sound: this.high, keyRange: [66, 127], rootNote: 72, loop: loopFor(72), gain: 0.65, envelope },
        { sound: this.bright, velocityRange: [0.65, 1], loop: loopFor(60), gain: 0.25, pan: 0.2, envelope },
      ];
      const layers = this.track(new AudioInstrument({ regions }));
      const variations = this.track(
        new AudioInstrument({
          regions: this.takes.map(sound => ({ sound, variation: 'body', loop: loopFor(60), envelope })),
          seed: 20814,
        }),
      );
      this.bank.set(`Velocity layers:${contour}`, layers);
      this.bank.set(`Round robin:${contour}`, variations);

      if (contour === 'Pluck') {
        this.bank.set(1, layers);
        this.bank.set(2, variations);
      }
    }
  }

  private async loadMallets(): Promise<void> {
    try {
      const instrument = await loadSfz(
        '<group> loop_mode=one_shot pitch_keycenter=C4 seq_length=2\n<region> sample=mallet-a.wav seq_position=1\n<region> sample=mallet-b.wav seq_position=2',
        path => {
          if (path === 'mallet-a.wav') {
            return this.mallets[0]!;
          }

          if (path === 'mallet-b.wav') {
            return this.mallets[1]!;
          }

          throw new Error('Unknown procedural sample.');
        },
        { signal: this.importRequest.signal },
      );

      if (!this.alive) {
        instrument.destroy();

        return;
      }

      this.track(instrument);
      this.bank.set('SFZ mallet', instrument);
      this.bank.set(3, instrument);

      if (this.program === 'SFZ mallet') {
        this.selectProgram();
      }
    } catch (error) {
      if (this.alive) {
        this.status.text = String(error);
      }
    }
  }

  private text(label: string, x: number, y: number, size = 15, color = muted): Text {
    const node = new Text(label, { fontSize: size, fillColor: color }).setPosition(x, y);
    this.ui.addChild(node);

    return node;
  }

  private drawSurface(): void {
    const background = new Graphics();
    background.fillColor = new Color(17, 29, 34);
    background.drawRoundedRectangle(16, 20, 294, 680, 18);
    background.fillColor = surface;
    background.drawRoundedRectangle(350, 134, 898, 96, 16);
    background.drawRoundedRectangle(350, 246, 898, 142, 16);
    background.fillColor = new Color(28, 44, 47);
    background.drawRoundedRectangle(350, 410, 898, 230, 18);
    background.fillColor = accent;
    background.drawRoundedRectangle(32, 48, 34, 5, 2);
    this.ui.addChild(background);
    this.text('EXOJS / NATIVE AUDIO', 32, 66, 13, accent);
    this.text('PLAY YOUR SOUND', 32, 98, 21, ink);
    this.text('Instrument Studio', 350, 46, 48, ink);
    this.text('A small instrument. An expressive performance.', 352, 105, 17);
    this.text('UI VOICES', 1148, 195, 12);
    this.text('ENVELOPE PREVIEW', 374, 264, 12);
    this.text('SAMPLE SHAPE', 810, 264, 12);
    this.text('A S D F G H J K   /   W E T Y U for black keys', 374, 615, 14);
    this.text('Space plays a phrase', 1023, 615, 14, accent);
  }

  private buildControls(): void {
    this.text('INSTRUMENT', 32, 145, 12);

    for (const [index, value] of programs.entries()) {
      const button = new Button({ label: value, width: 119, height: 34, fontSize: 13, textColor: ink }).setPosition(
        32 + (index % 2) * 129,
        168 + Math.floor(index / 2) * 40,
      );
      button.onClick.add(() => {
        this.program = value;
        this.selectProgram();
      });
      this.programButtons.set(value, button);
      this.ui.addChild(button);
    }

    this.text('ENVELOPE PRESET', 32, 255, 12);

    for (const [index, value] of contours.entries()) {
      const button = new Button({ label: value, width: 119, height: 32, fontSize: 14, textColor: ink }).setPosition(32 + index * 129, 276);
      button.onClick.add(() => {
        this.contour = value;
        this.selectProgram();
      });
      this.envelopeButtons.set(value, button);
      this.ui.addChild(button);
    }

    this.addSlider('Strike velocity', 327, 0.1, 1, this.velocity, value => {
      this.velocity = value;
    });
    this.addSlider(
      'Pitch bend',
      382,
      -12,
      12,
      this.bend,
      value => {
        this.bend = value;
        this.applyExpression();
      },
      value => `${value.toFixed(1)} st`,
    );
    this.addSlider('Expression', 437, 0, 1, this.expression, value => {
      this.expression = value;
      this.applyExpression();
    });
    this.addSlider(
      'Stereo pan',
      492,
      -1,
      1,
      this.pan,
      value => {
        this.pan = value;
        this.applyExpression();
      },
      value => (value === 0 ? 'Center' : `${Math.round(Math.abs(value) * 100)}% ${value < 0 ? 'L' : 'R'}`),
    );
    const pedal = new Toggle({ label: 'Sustain pedal', checked: false, textStyle: { fontSize: 15 } }).setPosition(32, 548);
    pedal.onChange.add(value => {
      this.sustain = value;

      if (this.performance) {
        this.performance.sustain = value;
      }
    });
    this.ui.addChild(pedal);
    const play = new Button({
      label: 'Play phrase',
      width: 150,
      height: 42,
      color: accent,
      hoverColor: new Color(153, 242, 207),
      pressedColor: new Color(91, 190, 155),
      textColor: new Color(17, 38, 32),
      fontSize: 16,
    }).setPosition(32, 596);
    play.setFill({ color: accent }, 'focused');
    play.onClick.add(() => void this.unlocked(() => this.playPhrase()));
    const midi = new Button({ label: 'MIDI', width: 88, height: 42, fontSize: 16 }).setPosition(192, 596);
    midi.onClick.add(() => void this.connectMidi());
    const release = new Button({ label: 'Release all', width: 112, height: 36, fontSize: 14 }).setPosition(1136, 74);
    release.onClick.add(() => this.releaseAll());
    this.ui.addChild(play, midi, release);
  }

  private addSlider(
    label: string,
    y: number,
    min: number,
    max: number,
    value: number,
    change: (value: number) => void,
    format = (number: number): string => `${Math.round(number * 100)}%`,
  ): void {
    this.text(label, 32, y, 14);
    const readout = this.text(format(value), 224, y, 13, accent);
    const slider = new Slider({ min, max, value, step: (max - min) / 100, width: 248, height: 22 }).setPosition(32, y + 22);
    slider.onChange.add(next => {
      readout.text = format(next);
      change(next);
    });
    this.ui.addChild(slider);
  }

  private buildKeyboard(): void {
    const ordered = [...keyboard].sort((a, b) => Number('black' in a) - Number('black' in b));

    for (const key of ordered) {
      const black = 'black' in key;
      const note = 60 + key.offset;
      const button = new Button({
        label: black ? key.label : `${midiToNoteName(note)}\n\n${key.label}`,
        width: black ? 62 : 103,
        height: black ? 100 : 174,
        color: black ? new Color(17, 29, 32) : ink,
        hoverColor: black ? new Color(38, 74, 66) : new Color(211, 243, 224),
        pressedColor: accent,
        textColor: black ? ink : new Color(41, 58, 54),
        fontSize: black ? 15 : 17,
        cornerRadius: 7,
      }).setPosition(366 + key.slot * 108, 426);
      button.focusable = false;
      button.onPointerDown.add(event => {
        if (event.button === 0) {
          this.hold(event.pointer.id, note);
        }
      });
      this.keys.set(note, { button, black, lit: false });
      this.ui.addChild(button);
      this.inputs.onStart(key.key, () => this.hold(-note, note));
      this.inputs.onStop(key.key, () => this.release(-note));
    }
  }

  private currentInstrument(): AudioInstrument | undefined {
    return this.bank.get(
      this.program === 'Single sample' || this.program === 'SFZ mallet' ? this.program : `${this.program}:${this.contour}`,
    );
  }

  private selectProgram(): void {
    this.releaseAll();
    this.performance?.destroy();
    this.midi?.destroy();
    this.midi = undefined;
    this.strikes.fill(0);
    this.take = 0;
    const instrument = this.currentInstrument();
    this.performance = instrument ? new InstrumentPerformance(this.app.audio, instrument, { seed: 20814 }) : undefined;

    for (const [program, button] of this.programButtons) {
      this.markSelected(button, program === this.program);
    }

    for (const [contour, button] of this.envelopeButtons) {
      button.enabled = this.program === 'Round robin' || this.program === 'Velocity layers';
      this.markSelected(button, contour === this.contour);
    }

    if (this.performance) {
      this.performance.sustain = this.sustain;
      this.applyExpression();
    }

    if (instrument && this.midiPort) {
      this.midi = new MidiInstrumentInput(this.midiPort, this.app.audio, instrument, { pitchBendRange: 12 });
    }

    this.noteLabel.text = this.program;
    this.detail.text =
      this.program === 'Single sample'
        ? 'One Sound. One AudioInstrument. Shared decoded PCM.'
        : this.program === 'Velocity layers'
          ? 'Split samples at F#4. A bright layer joins above 65% velocity.'
          : this.program === 'Round robin'
            ? 'Four original takes, cycling independently for each key.'
            : 'An imported SFZ map. Two mallet takes, one shared native graph.';
    this.drawPreview();
  }

  private markSelected(button: Button, selected: boolean): void {
    const fill = {
      color: selected ? new Color(34, 73, 60) : surface,
      borderColor: selected ? accent : new Color(57, 78, 79),
      borderWidth: selected ? 2 : 1,
    };

    for (const state of ['normal', 'hover', 'pressed', 'focused'] as const) {
      button.setFill(fill, state);
    }
  }

  private applyExpression(): void {
    const expression = { pitchBend: this.bend, expression: this.expression, pan: this.pan };
    this.performance?.setExpression(expression);

    for (const voice of this.active.keys()) {
      voice.setExpression(expression);
    }
  }

  private hold(token: number, note: number): void {
    if (!this.performance || this.held.has(token)) {
      return;
    }

    const alreadyHeld = [...this.held.values()].includes(note);
    this.held.set(token, note);

    if (alreadyHeld) {
      return;
    }

    if (this.app.audio.locked) {
      void this.unlocked(() => {
        // A released gesture must never turn into a delayed stuck key.
        if (this.held.get(token) === note) {
          this.playHeld(note);
        }
      });
    } else {
      this.playHeld(note);
    }
  }

  private playHeld(note: number): void {
    if (!this.performance) {
      return;
    }

    const index = this.strikes[note]!++;
    const voice = this.performance.noteOn(note, { noteVelocity: this.velocity, volume: 0.3, variationIndex: index });
    this.observe(voice, note, getAudioContext().currentTime, index);
  }

  private release(token: number): void {
    const note = this.held.get(token);
    this.held.delete(token);

    if (note !== undefined && ![...this.held.values()].includes(note)) {
      this.performance?.noteOff(note);
    }
  }

  private readonly releasePointer = (pointer: Pointer): void => this.release(pointer.id);
  private readonly visibilityChanged = (visible: boolean): void => {
    if (!visible) {
      this.releaseAll();
    }
  };

  private releaseAll(): void {
    this.held.clear();
    this.performance?.allSoundOff();

    for (let channel = 0; channel < 16; channel++) {
      this.midi?.getPerformance(channel)?.allSoundOff();
    }

    for (const voice of [...this.active.keys()]) {
      voice.stop();
    }
  }

  private observe(voice: InstrumentVoice, note: number, at: number, variation: number): void {
    if (voice.ended) {
      return;
    }

    this.active.set(voice, { note, at });
    voice.onEnd.add(() => this.active.delete(voice));
    this.take = variation % 4;
    this.status.text = `${midiToNoteName(note)}  /  Velocity ${Math.round(this.velocity * 100)}%  /  ${this.program}`;
    this.drawPreview();
  }

  private playPhrase(): void {
    const instrument = this.currentInstrument();

    if (!instrument) {
      return;
    }

    this.releaseAll();
    const start = getAudioContext().currentTime + 0.03;
    const phrase = [[60], [64], [67], [72], [67], [64], [60, 64, 67, 72]];

    for (const [step, chord] of phrase.entries()) {
      for (const note of chord) {
        const index = this.strikes[note]!++;
        const at = start + step * 0.3;
        const voice = this.app.audio.play(instrument, {
          note,
          noteVelocity: this.velocity,
          volume: chord.length > 1 ? 0.18 : 0.3,
          startAt: at,
          pitchBend: this.bend,
          expression: this.expression,
          pan: this.pan,
          variationSeed: 20814,
          variationIndex: index,
        });
        voice.noteOff(at + (chord.length > 1 ? 0.8 : 0.24));
        this.observe(voice, note, at, index);
      }
    }

    this.status.text = 'A seven-step phrase and final chord, scheduled on the audio clock.';
  }

  private drawPreview(): void {
    const region = this.currentInstrument()?.regions[0];
    const shape = region?.envelope ?? {};
    const attack = shape.attack ?? 0.005;
    const decay = shape.decay ?? 0;
    const sustain = shape.sustainLevel ?? 1;
    const release = shape.release ?? 0.04;
    const total = attack + decay + 0.35 + release;
    const x = (time: number): number => 374 + (time / total) * 370;
    const y = (gain: number): number => 365 - gain * 65;
    const envelope = [x(0), y(0), x(attack), y(1), x(attack + decay), y(sustain), x(attack + decay + 0.35), y(sustain)];

    for (let index = 1; index <= 24; index++) {
      envelope.push(x(attack + decay + 0.35 + (release * index) / 24), y(sustain * Math.exp((-3 * index) / 24)));
    }

    const graph = this.envelopeGraph.clear();
    graph.lineColor = accent;
    graph.lineWidth = 3;
    graph.drawPath(envelope);
    const sound = this.program === 'Round robin' ? this.takes[this.take]! : this.program === 'SFZ mallet' ? this.mallets[0]! : this.low;
    const samples = sound.audioBuffer!.getChannelData(0);
    const wave: number[] = [];

    for (let index = 0; index < 192; index++) {
      wave.push(810 + (index / 191) * 414, 332 - samples[index * 3]! * 70);
    }

    const trace = this.sampleGraph.clear();
    trace.lineColor = amber;
    trace.lineWidth = 2;
    trace.drawPath(wave);
    this.takeLabel.text =
      this.program === 'Round robin' ? `TAKE 0${this.take + 1} / 04` : this.program === 'SFZ mallet' ? 'SFZ / ONE SHOT' : 'SHARED SAMPLE';
  }

  private async unlocked(action: () => void): Promise<void> {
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
        this.status.text = String(error);
      }
    }
  }

  private readonly preview = (): Promise<void> => this.unlocked(() => this.playPhrase());

  private async connectMidi(): Promise<void> {
    try {
      if (!navigator.requestMIDIAccess) {
        this.midiLabel.text = 'Web MIDI unavailable';

        return;
      }

      const access = await navigator.requestMIDIAccess({ sysex: false });
      const input = access.inputs.values().next().value;

      if (!this.alive || !input) {
        if (this.alive) {
          this.midiLabel.text = 'No MIDI input connected';
        }

        return;
      }

      await input.open();

      if (!this.alive) {
        await input.close();

        return;
      }

      this.midiPort = input;
      this.midiLabel.text = input.name?.slice(0, 30) ?? 'MIDI connected';
      this.selectProgram();
      await this.unlocked(() => {
        this.status.text = 'MIDI connected. Pitch bend is set to a twelve-semitone range.';
      });
    } catch (error) {
      if (this.alive) {
        this.midiLabel.text = 'MIDI permission unavailable';
        this.status.text = String(error);
      }
    }
  }

  override update(): void {
    const now = getAudioContext().currentTime;
    let sounding = 0;
    this.lit.clear();

    for (const voice of this.active.values()) {
      if (voice.at <= now) {
        sounding++;
        this.lit.add(voice.note);
      }
    }

    if (sounding !== this.lastCount) {
      this.lastCount = sounding;
      this.voicesLabel.text = sounding.toString().padStart(2, '0');
    }

    for (const [note, key] of this.keys) {
      const active = this.lit.has(note);

      if (active !== key.lit) {
        key.lit = active;
        key.button.setFill({ color: active ? accent : key.black ? blackKey : ink });
      }
    }

    if (this.midiPort?.state === 'disconnected') {
      this.midiLabel.text = 'MIDI disconnected';
    }
  }

  override destroy(): void {
    this.alive = false;
    this.importRequest.abort();
    this.app.input.onPointerUp.remove(this.releasePointer);
    this.app.input.onPointerCancel.remove(this.releasePointer);
    this.app.onVisibilityChange.remove(this.visibilityChanged);

    if (window.__EXAMPLE_PREVIEW_AUTOPLAY__ === this.preview) {
      window.__EXAMPLE_PREVIEW_AUTOPLAY__ = null;
    }

    this.releaseAll();
    this.performance?.destroy();
    this.midi?.destroy();
    void this.midiPort?.close();
    super.destroy();
  }
}

const app = new Application({
  scenes: { InstrumentStudioScene },
  canvas: { width: 1280, height: 720, mount: document.body, sizing: new FixedResolutionCanvasSizing() },
  clearColor: new Color(11, 21, 26),
});
await startExample(app, () => app.start(InstrumentStudioScene));
