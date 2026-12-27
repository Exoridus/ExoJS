import { Application, Color, DestroyScope, FixedResolutionCanvasSizing, Scene } from '@codexo/exojs';
import { AudioInput } from '@codexo/exojs/audio';
import { AudioAnalyser, PcmCapture, type PcmCaptureBlock, PcmStreamSource } from '@codexo/exojs/audio/dsp';
import { Graphics, type RenderingContext, Text } from '@codexo/exojs/rendering';
import { Dropdown } from '@codexo/exojs/ui';
import { type DemoPanel, demoPanel, startExample } from '@examples/runtime';

const blockFrames = 1024;
const spectrumRange = { bands: 32, fMin: 40, fMax: 16000 };
const ink = new Color(226, 238, 241);
const muted = new Color(153, 182, 191);
const trace = new Color(102, 222, 197);
const bars = new Color(235, 182, 108);
const grid = new Color(42, 63, 72);

interface Session {
  scope: DestroyScope;
  analyser: AudioAnalyser;
  generator: PcmStreamSource | null;
}

const flag = (value: boolean | string | undefined): string =>
  value === undefined ? '?' : typeof value === 'string' ? value : value ? 'on' : 'off';

class InputInspectorScene extends Scene {
  private readonly graphics = this.track(new Graphics());
  private readonly deviceTitle = this.track(new Text('Microphone for next open', { fillColor: muted, fontSize: 14 }));
  private readonly details = this.track(new Text('', { fillColor: ink, fontSize: 15 }));
  private readonly waveformTitle = this.track(new Text('Waveform', { fillColor: trace, fontSize: 14 }));
  private readonly spectrumTitle = this.track(new Text('Spectrum', { fillColor: bars, fontSize: 14 }));
  private readonly devices = new Dropdown<string>({ items: [{ label: 'System default', value: '' }], selectedIndex: 0, height: 36 });
  private readonly wave = new Float32Array(256);
  private readonly path = new Array<number>(this.wave.length * 2);
  private readonly spectrum = new Uint8Array(spectrumRange.bands);
  private readonly generatedBlock = new Float32Array(2048);
  private readonly generatedPlanes = [this.generatedBlock];
  private panel!: DemoPanel<Record<string, never>>;
  private session: Session | null = null;
  private pending: AbortController | null = null;
  private deviceRevision = 0;
  private sourceInfo = 'No active source';
  private levels = 'Waiting for samples';
  private compactLevels = 'Waiting for samples';

  override init(): void {
    this.ui.addChild(this.devices);
    this.panel = demoPanel({
      scene: this,
      layout: 'bar',
      controls: {},
      actions: {
        'Open microphone': () => void this.open(true),
        'Generated signal': () => void this.open(false),
        'Release / cancel': () => this.release(),
      },
    });
    this.panel.status('Choose an input or inspect the generated 220 Hz tone. Both routes are silent.');
    navigator.mediaDevices?.addEventListener('devicechange', this.refreshDevices);
    void this.refreshDevices();
  }

  private readonly refreshDevices = async (): Promise<void> => {
    const revision = ++this.deviceRevision;

    try {
      const devices = await AudioInput.enumerateDevices();

      if (revision !== this.deviceRevision) {
        return;
      }

      const selected = this.devices.selectedValue ?? '';
      const items = [
        { label: 'System default', value: '' },
        ...devices
          .filter(device => device.deviceId)
          .map((device, index) => ({
            label: (device.label || `Input ${index + 1}`).slice(0, 40),
            value: device.deviceId,
          })),
      ];

      if (!items.some(item => item.value === selected)) {
        items.push({ label: 'Selected input unavailable', value: selected });
      }

      this.deviceTitle.text = 'Microphone for next open';
      this.devices.setItems(items);
      this.devices.selectedIndex = items.findIndex(item => item.value === selected);
    } catch {
      if (revision === this.deviceRevision) {
        this.deviceTitle.text = 'Device list unavailable - try default';
      }
    }
  };

  private async open(microphone: boolean): Promise<void> {
    this.pending?.abort();
    const request = new AbortController();
    const { signal } = request;
    this.pending = request;
    const scope = new DestroyScope();
    const cancel = (): void => scope.destroy();
    signal.addEventListener('abort', cancel, { once: true });
    this.panel.status(microphone ? 'Waiting for microphone permission...' : 'Preparing generated signal...');

    try {
      let input: AudioInput | null = null;
      let generator: PcmStreamSource | null = null;

      if (microphone) {
        const deviceId = this.devices.selectedValue;
        input = await AudioInput.open({ signal, ...(deviceId && { deviceId: { exact: deviceId } }) });

        // A release can interleave with the continuation after permission was granted.
        if (signal.aborted) {
          input.destroy();

          return;
        }

        scope.track(input);
        void this.refreshDevices();
      } else {
        generator = scope.track(new PcmStreamSource({ channels: 1, capacityFrames: 65536 }));
        await generator.ready;
      }

      signal.throwIfAborted();
      const source = input?.stream ?? generator!.output;
      const analyser = scope.track(new AudioAnalyser({ source, fftSize: 2048 }));
      const capture = scope.track(new PcmCapture({ source, blockFrames }));
      const session = { scope, analyser, generator };

      const failed = (error: Error): void => {
        if (this.session === session) {
          this.clearSession();
          this.panel.status(error.message, 'error');
        }
      };

      capture.onError.add(failed);
      generator?.onError.add(failed);
      capture.onData.add(block => {
        if (this.session === session) {
          this.measure(block);
        }
      });
      await capture.ready;
      signal.throwIfAborted();

      if (generator) {
        this.fillGenerator(generator);
      }

      if (!capture.start() || (generator && !generator.start()) || input?.state === 'ended') {
        throw new Error('The input stopped before capture could begin.');
      }

      const details = input ? this.describeMicrophone(input) : `Generated 220 Hz  /  ${generator!.sampleRate} Hz mono`;
      this.clearSession();
      this.session = session;
      this.sourceInfo = details;
      input?.onStateChange.add(() => {
        if (this.session === session && input) {
          this.sourceInfo = this.describeMicrophone(input);

          if (input.state !== 'live') {
            this.clearMeasurements();
          }
        }
      });
      this.panel.status('Analysing  /  speaker monitoring off');
    } catch (error) {
      scope.destroy();

      if (!signal.aborted) {
        this.panel.status(
          `${error instanceof Error ? error.message : String(error)}${this.session ? '  Previous source still active.' : ''}`,
          'error',
        );
      }
    } finally {
      signal.removeEventListener('abort', cancel);

      if (this.pending === request) {
        this.pending = null;
      }
    }
  }

  private describeMicrophone(input: AudioInput): string {
    const settings = input.getSettings()[0] ?? {};
    const label = input.stream.getAudioTracks()[0]?.label || 'Microphone';

    return `${label.slice(0, 36)}\nTrack ${settings.sampleRate ?? '?'} Hz  /  ${settings.channelCount ?? '?'} ch  /  ${input.state}\nEcho cancel ${flag(settings.echoCancellation)}  /  denoise ${flag(settings.noiseSuppression)}  /  auto gain ${flag(settings.autoGainControl)}`;
  }

  private measure(block: PcmCaptureBlock): void {
    const samples = block.channels[0]!;
    let sum = 0,
      peak = 0,
      fullScale = 0;

    for (const sample of samples) {
      sum += sample * sample;
      peak = Math.max(peak, Math.abs(sample));

      if (Math.abs(sample) >= 1) {
        ++fullScale;
      }
    }

    for (let i = 0; i < this.wave.length; i++) {
      this.wave[i] = samples[Math.floor((i * samples.length) / this.wave.length)]!;
    }

    this.compactLevels = `RMS ${Math.sqrt(sum / samples.length).toFixed(3)}  /  peak ${peak.toFixed(3)}\nFull scale ${fullScale} of ${samples.length}`;
    this.levels = `Graph ${block.sampleRate} Hz  /  first channel\n${this.compactLevels} samples`;
  }

  override update(): void {
    const stream = this.session?.generator;

    if (!stream || stream.state !== 'running') {
      return;
    }

    this.fillGenerator(stream);
  }

  private fillGenerator(stream: PcmStreamSource): void {
    while (stream.bufferedFrames < 49152) {
      const cursor = stream.enqueuedFrames;

      for (let i = 0; i < this.generatedBlock.length; ++i) {
        this.generatedBlock[i] = 0.4 * Math.sin((2 * Math.PI * 220 * (cursor + i)) / stream.sampleRate);
      }

      if (!stream.enqueuePlanar(this.generatedPlanes)) {
        break;
      }
    }
  }

  override draw(context: RenderingContext): void {
    const { scale, width, contentHeight } = this.panel.fit(this.app, this.app.canvas as HTMLCanvasElement);
    const short = contentHeight < 180;
    const margin = short ? 8 : 14;
    const unit = scale / this.ui.uiScale;
    const menuWidth = short ? width * 0.53 - margin * 2 : Math.min(290, width - 2 * margin);
    const menuHeight = short ? 26 : 36;
    this.devices.setScale(unit).setPosition(margin * unit, (short ? 17 : 28) * unit);

    if (this.devices.uiWidth !== menuWidth || this.devices.uiHeight !== menuHeight) {
      this.devices.setSize(menuWidth, menuHeight);
    }

    this.deviceTitle.style.fontSize = short ? 11 : 14;
    this.deviceTitle.setScale(scale).setPosition(margin * scale, (short ? 2 : 6) * scale);
    this.details.style.fontSize = short ? 11 : 15;
    this.details.setScale(scale).setPosition(margin * scale, (short ? 47 : 72) * scale);
    const sourceInfo = short ? this.sourceInfo.slice(this.sourceInfo.indexOf('\n') + 1) : this.sourceInfo;
    this.details.text = `${sourceInfo}\n${short ? this.compactLevels : this.levels}`;
    context.render(this.deviceTitle);
    context.render(this.details);

    const g = this.graphics.clear();
    const top = short ? 2 : 72 + Math.max(60, this.details.textBounds.height) + 10;
    const height = Math.max(1, contentHeight - top - (short ? 25 : 30));
    const left = short ? width * 0.54 : margin;
    const plotWidth = (width - left - 2 * margin) / 2;
    const right = left + plotWidth + margin;
    this.waveformTitle.style.fontSize = short ? 11 : 14;
    this.spectrumTitle.style.fontSize = short ? 11 : 14;
    this.spectrumTitle.text = short ? 'Spectrum' : 'Spectrum  /  40 Hz to 16 kHz, log';
    this.waveformTitle.setScale(scale).setPosition(left * scale, top * scale);
    this.spectrumTitle.setScale(scale).setPosition(right * scale, top * scale);
    const bottom = contentHeight - 8;
    const center = bottom - height / 2;
    g.setScale(scale);
    g.lineWidth = 1;
    g.lineColor = grid;
    g.drawLine(left, center, left + plotWidth, center);
    g.drawLine(right, bottom, right + plotWidth, bottom);
    g.lineColor = trace;
    g.lineWidth = 1.5;

    for (let i = 0; i < this.wave.length; ++i) {
      const x = left + (i / (this.wave.length - 1)) * plotWidth;
      const y = center - (Math.max(-1, Math.min(1, this.wave[i]!)) * height) / 2;

      this.path[i * 2] = x;
      this.path[i * 2 + 1] = y;
    }

    g.drawPath(this.path);
    this.session?.analyser.getSpectrumLog(this.spectrum, spectrumRange);
    g.lineWidth = 0;
    g.fillColor = bars;
    const step = plotWidth / this.spectrum.length;

    for (let i = 0; i < this.spectrum.length; ++i) {
      const bar = (this.spectrum[i]! * height) / 255;

      if (bar > 0) {
        g.drawRectangle(right + i * step, bottom - bar, Math.max(1, step - 2), bar);
      }
    }

    context.render(g);
    context.render(this.waveformTitle);
    context.render(this.spectrumTitle);
  }

  private clearMeasurements(): void {
    this.wave.fill(0);
    this.spectrum.fill(0);
    this.levels = 'Waiting for samples';
    this.compactLevels = this.levels;
  }

  private clearSession(): void {
    const previous = this.session;
    this.session = null;
    previous?.scope.destroy();
    this.sourceInfo = 'No active source';
    this.clearMeasurements();
  }

  private release(): void {
    this.pending?.abort();
    this.clearSession();
    this.panel.status('Released  /  ready for a new input');
  }

  override destroy(): void {
    ++this.deviceRevision;
    navigator.mediaDevices?.removeEventListener('devicechange', this.refreshDevices);
    this.pending?.abort();
    this.clearSession();
    this.panel?.dispose();
    super.destroy();
  }
}

const app = new Application({
  scenes: { InputInspectorScene },
  canvas: { width: 1280, height: 720, mount: document.body, sizing: new FixedResolutionCanvasSizing() },
  clearColor: new Color(12, 21, 28),
});
await startExample(app, () => app.start(InputInspectorScene));
