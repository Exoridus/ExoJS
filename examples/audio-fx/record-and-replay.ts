import { Application, Color, DestroyScope, FixedResolutionCanvasSizing, Scene, type Seconds, Time } from '@codexo/exojs';
import {
  AudioEmitterComponent,
  AudioInput,
  getAudioContext,
  type InputVoice,
  LowpassFilter,
  type Sound,
  type Voice,
} from '@codexo/exojs/audio';
import { AudioRecording, PcmCapture } from '@codexo/exojs/audio/dsp';
import { Container, Graphics, type RenderingContext, Text } from '@codexo/exojs/rendering';
import { choice, demoPanel, slider, startExample } from '@examples/runtime';

const controls = {
  source: choice('Source', ['Generated tones', 'Microphone']),
  recording: choice('Recording', ['Processed PCM', 'Raw stream']),
  playback: choice('Playback', ['Direct Sound', 'Moving emitter']),
  cutoff: slider('Lowpass cutoff', { min: 300, max: 6000, value: 800, step: 100, format: value => `${value} Hz` }),
};
const ink = new Color(228, 238, 242);
const muted = new Color(149, 176, 187);
const accent = new Color(102, 222, 197);
const grid = new Color(43, 66, 77);

/** Native stream startup can contain gaps before its first complete block. */
const awaitInput = async (voice: InputVoice, signal: AbortSignal): Promise<void> => {
  signal.throwIfAborted();
  const capture = new PcmCapture({ source: voice });
  const cancel = (): void => capture.destroy();
  signal.addEventListener('abort', cancel, { once: true });

  try {
    await capture.ready;
    signal.throwIfAborted();
    await new Promise<void>((resolve, reject) => {
      let contiguous = 0;

      const finish = (error?: Error): void => {
        clearTimeout(timer);
        signal.removeEventListener('abort', abort);
        capture.destroy();

        if (error) {
          reject(error);
        } else {
          resolve();
        }
      };

      const abort = (): void => finish(new DOMException('Input preparation was cancelled.', 'AbortError'));
      const timer = setTimeout(() => finish(new Error('The input did not start. Try recording again.')), 3000);
      signal.addEventListener('abort', abort, { once: true });
      capture.onError.add(finish);
      capture.onData.add(block => {
        contiguous = !block.discontinuity && block.droppedFrames === 0 ? contiguous + 1 : 0;

        if (contiguous >= 2) {
          finish();
        }
      });
      capture.start();
    });
  } finally {
    signal.removeEventListener('abort', cancel);
    capture.destroy();
  }
};

class RecordAndReplayScene extends Scene {
  private readonly graphics = this.track(new Graphics());
  private readonly heading = this.track(new Text('Record and replay', { fillColor: ink, fontSize: 28 }));
  private readonly explanation = this.track(new Text('', { fillColor: muted, fontSize: 15 }));
  private readonly clipDetails = this.track(new Text('No recorded clip yet', { fillColor: accent, fontSize: 17 }));
  private readonly listenerLabel = this.track(new Text('Listener', { fillColor: muted, fontSize: 13 }));
  private readonly emitterLabel = this.track(new Text('Moving emitter', { fillColor: accent, fontSize: 13 }));
  private readonly movingNode = new Container();
  private readonly waveform = new Float32Array(256);
  private readonly path = new Array<number>(this.waveform.length * 2);
  private emitter!: AudioEmitterComponent<Sound>;
  private panel!: ReturnType<typeof demoPanel<typeof controls>>;
  private pending: AbortController | null = null;
  private inputScope: DestroyScope | null = null;
  private clip: Sound | null = null;
  private playing: Voice | null = null;
  private phase = -Math.PI / 2;

  override init(): void {
    this.addChild(this.movingNode);
    this.emitter = this.movingNode.addComponent(
      new AudioEmitterComponent<Sound>(null, {
        volume: 0.65,
        refDistance: 100,
        maxDistance: 1400,
        rolloffFactor: 0.25,
        panningModel: 'equalpower',
      }),
    );
    this.panel = demoPanel({
      scene: this,
      layout: 'bar',
      controls,
      actions: {
        'Record 2 seconds': () => void this.record(),
        'Play clip': () => this.play(),
        'Stop / release': () => this.release(),
      },
    });
    this.panel.status('Choose a source, then record. Microphone permission is requested only by Record.');
  }

  private createGeneratedInput(scope: DestroyScope): AudioInput {
    const context = getAudioContext();
    const stream = context.createMediaStreamDestination();
    const gain = context.createGain();
    gain.gain.value = 0.14;
    gain.connect(stream);
    const oscillators = [220, 4400].map(frequency => {
      const oscillator = context.createOscillator();
      oscillator.frequency.value = frequency;
      oscillator.connect(gain);
      oscillator.start();

      return oscillator;
    });
    scope.track({
      destroy: () => {
        for (const oscillator of oscillators) {
          oscillator.stop();
          oscillator.disconnect();
        }

        gain.disconnect();
      },
    });

    return new AudioInput(stream.stream, { ownsTracks: true });
  }

  private async record(): Promise<void> {
    this.releaseInput();
    this.stopPlayback();
    const request = new AbortController();
    const scope = new DestroyScope();
    this.pending = request;
    this.inputScope = scope;
    const { source, recording, cutoff } = this.panel.values;
    this.panel.status(source === 'Microphone' ? 'Waiting for microphone permission...' : 'Preparing generated tones...');

    try {
      const context = getAudioContext();
      await context.resume();
      request.signal.throwIfAborted();
      const input =
        source === 'Microphone'
          ? await AudioInput.open({ signal: request.signal, echoCancellation: false, noiseSuppression: false, autoGainControl: false })
          : this.createGeneratedInput(scope);

      if (request.signal.aborted) {
        input.destroy();

        return;
      }

      scope.track(input);
      // #region guide:recording-input
      const voice = this.app.audio.open(input);
      scope.track({ destroy: () => voice.stop() });
      const filter = scope.track(new LowpassFilter({ frequency: cutoff, resonance: Math.SQRT1_2 }));
      voice.addEffect(filter);
      await voice.effectsReady;
      // #endregion guide:recording-input
      await awaitInput(voice, request.signal);
      request.signal.throwIfAborted();
      this.panel.status(`Recording ${recording.toLowerCase()} / input monitoring off`);
      const duration = Time.seconds(2);
      let sound: Sound;

      if (recording === 'Raw stream') {
        // #region guide:raw-recording
        sound = await voice.record(duration, { signal: request.signal });
        // #endregion guide:raw-recording
      } else {
        // #region guide:processed-recording
        const capture = scope.track(
          new AudioRecording(voice, { duration, stage: 'processed', maxBytes: 1024 * 1024, signal: request.signal }),
        );
        sound = await capture.result;
        // #endregion guide:processed-recording
      }

      if (request.signal.aborted || this.pending !== request) {
        sound.destroy();

        return;
      }

      const previous = this.clip;
      this.clip = sound;
      this.emitter.source = sound;
      previous?.destroy();
      const buffer = sound.audioBuffer!;
      const samples = buffer.getChannelData(0);
      const window = Math.min(samples.length, Math.ceil(buffer.sampleRate / 40));

      for (let index = 0; index < this.waveform.length; ++index) {
        this.waveform[index] = samples[Math.floor((index * window) / this.waveform.length)]!;
      }

      this.clipDetails.text = `${recording} / ${sound.duration.toFixed(2)} seconds / reusable Sound`;
      this.panel.status('Clip ready. Input released. Choose direct playback or the moving emitter.', 'success');
    } catch (error) {
      if (!request.signal.aborted && this.pending === request) {
        this.panel.status(error instanceof Error || error instanceof DOMException ? error.message : String(error), 'error');
      }
    } finally {
      scope.destroy();

      if (this.pending === request) {
        this.pending = null;
        this.inputScope = null;
      }
    }
  }

  private play(): void {
    if (this.clip === null) {
      this.panel.status('Record a clip first. Generated tones work without microphone permission.', 'info');

      return;
    }

    this.releaseInput();
    this.stopPlayback();
    // #region guide:recording-replay
    const moving = this.panel.values.playback === 'Moving emitter';
    const voice = moving ? this.emitter.play() : this.audio.play(this.clip, { volume: 0.65 });
    // #endregion guide:recording-replay
    this.playing = voice;
    this.panel.status(moving ? 'Playing from the moving scene node' : 'Playing the same Sound directly');
    voice.onEnd.once(() => {
      if (this.playing === voice) {
        this.playing = null;
        this.panel.status('Playback finished. The recorded Sound is ready to play again.');
      }
    });
  }

  override update(delta: Seconds): void {
    this.phase += delta * 0.9;
  }

  override draw(context: RenderingContext): void {
    const { scale, width, topWidth, contentHeight } = this.panel.fit(this.app, this.app.canvas as HTMLCanvasElement);
    const short = contentHeight < 310;
    const tiny = contentHeight < 160;
    const margin = 20;
    const center = width / 2;
    const orbitY = short ? contentHeight - 50 : contentHeight * 0.72;
    const orbitWidth = Math.max(30, Math.min(280, width * 0.34));
    const emitterX = center + Math.sin(this.phase) * orbitWidth;
    const emitterY = orbitY - 25 + Math.cos(this.phase) * 22;
    this.movingNode.setPosition(emitterX * scale, emitterY * scale);
    this.app.audio.listener.position.set(center * scale, (orbitY + 35) * scale);
    this.heading.style.fontSize = short ? 19 : 28;
    this.heading.setScale(scale).setPosition(margin * scale, 12 * scale);
    this.explanation.text = short
      ? 'Raw or filtered. Monitoring off.'
      : 'Raw captures the stream. Processed captures the lowpass-filtered voice.\nBoth return a Sound. The input closes when recording finishes.';
    this.explanation.style.fontSize = short ? 11 : 15;
    this.explanation.setScale(scale).setPosition(margin * scale, (short ? 35 : 52) * scale);
    this.clipDetails.style.fontSize = short ? 12 : 17;
    this.clipDetails.setScale(scale).setPosition(margin * scale, (tiny ? 9 : short ? 53 : 103) * scale);
    this.clipDetails.layout = { maxWidth: (tiny ? topWidth : width) - 2 * margin, maxHeight: 24, overflow: 'ellipsis' };
    const plotY = tiny ? contentHeight * 0.65 : short ? 87 : 175;
    const plotHeight = short ? 6 : 22;
    const graphics = this.graphics.clear();
    graphics.setScale(scale);
    graphics.lineWidth = 1;
    graphics.lineColor = grid;
    graphics.drawLine(margin, plotY, width - margin, plotY);

    graphics.lineColor = accent;
    graphics.lineWidth = 1.5;

    for (let index = 0; index < this.waveform.length; ++index) {
      this.path[index * 2] = margin + (index / (this.waveform.length - 1)) * (width - 2 * margin);
      this.path[index * 2 + 1] = plotY - this.waveform[index]! * plotHeight * 3;
    }

    graphics.drawPath(this.path);
    graphics.lineWidth = 0;

    if (tiny) {
      context.render(graphics);
      context.render(this.clipDetails);

      return;
    }

    graphics.fillColor = accent;
    graphics.drawCircle(emitterX, emitterY, this.playing ? 12 : 8);
    graphics.fillColor = ink;
    graphics.drawCircle(center, orbitY + 35, 7);
    this.listenerLabel.setScale(scale).setPosition((center + 13) * scale, (orbitY + 28) * scale);
    this.emitterLabel
      .setScale(scale)
      .setPosition((emitterX > width - 122 ? emitterX - 115 : emitterX + 16) * scale, (emitterY - 6) * scale);
    context.render(graphics);
    context.render(this.heading);
    context.render(this.explanation);
    context.render(this.clipDetails);
    context.render(this.listenerLabel);
    context.render(this.emitterLabel);
  }

  private releaseInput(): void {
    this.pending?.abort();
    this.pending = null;
    this.inputScope?.destroy();
    this.inputScope = null;
  }

  private stopPlayback(): void {
    const previous = this.playing;
    this.playing = null;
    previous?.stop();
    this.emitter?.stopAll();
  }

  private release(): void {
    this.releaseInput();
    this.stopPlayback();
    this.panel.status(this.clip ? 'Stopped. The recorded Sound remains available.' : 'Released. Choose a source to record.');
  }

  override destroy(): void {
    this.releaseInput();
    this.stopPlayback();

    if (this.emitter) {
      this.emitter.source = null;
    }

    this.clip?.destroy();
    this.clip = null;
    this.panel?.dispose();
    super.destroy();
  }
}

const app = new Application({
  scenes: { RecordAndReplayScene },
  canvas: { width: 1280, height: 720, mount: document.body, sizing: new FixedResolutionCanvasSizing() },
  clearColor: new Color(12, 21, 28),
});
await startExample(app, () => app.start(RecordAndReplayScene));
