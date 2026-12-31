import { Time } from '@codexo/exojs';
import {
  type AudioEffectDefinition,
  type AudioGenerator,
  type AudioInput,
  type AudioStream,
  type AudioSystem,
  BaseVoice,
  type BaseVoiceInit,
  type InputPlayOptions,
  type InputVoice,
  LowpassFilter,
  type Pausable,
  type Playable,
  type PlayOptions,
  type Preparable,
  type PreparedPlayback,
  type Seekable,
  type Sound,
  type Voice,
} from '@codexo/exojs/audio';
import { AudioRecording, AudioRecordingError, type AudioRecordingOptions } from '@codexo/exojs/audio/dsp';

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
const assertType = <T extends true>(): T => true as T;

declare const audio: AudioSystem;
declare const input: AudioInput;
declare const sound: Sound;
declare const stream: AudioStream;
declare const generator: AudioGenerator;

const filter = new LowpassFilter({ frequency: 700 });
const definition: AudioEffectDefinition = filter.snapshot();
const instance = definition.instantiate();
const inputOptions: InputPlayOptions = { effects: [filter], volume: 0.4, refDistance: 100 };
const opened: InputVoice = audio.open(input, inputOptions);
void opened.effectsReady.then(() => undefined);
opened.addEffect(instance);
const preparation: PreparedPlayback = audio.prepare(sound, { effects: [], signal: new AbortController().signal });
assertType<Equal<typeof preparation.ready, Promise<void>>>();
const preparedStream = audio.prepare(stream, { effects: [filter] });
const mediaVoice: Voice & Seekable & Pausable = preparedStream.start();
mediaVoice.seek(2);
const generated = audio.prepare(generator);

if ('pause' in generated.voice) {
  generated.voice.pause();
}

const options: AudioRecordingOptions = { duration: Time.seconds(1), stage: 'processed', channels: 2, maxBytes: 1024 * 1024 };
const recording = new AudioRecording(opened, options);
assertType<Equal<typeof recording.result, Promise<Sound>>>();
const result = recording.result.then(clip => audio.play(clip, { effects: [filter] }));
void result;
new AudioRecording(audio.master, { duration: Time.seconds(1), stage: 'output' });
const error = new AudioRecordingError('discontinuity', 2048, 128);
assertType<Equal<typeof error.capturedFrames, number>>();

// @ts-expect-error Live input has no playback rate.
audio.open(input, { playbackRate: 2 });
// @ts-expect-error Live input is acquired and opened, not prepared as a replayable source.
audio.prepare(input);
// @ts-expect-error Recording duration is explicitly measured in Seconds.
new AudioRecording(opened, { duration: 1 });
// @ts-expect-error Recording a source descriptor requires creating its graph first.
new AudioRecording(sound, options);
// @ts-expect-error A generator voice cannot seek.
generated.voice.seek(1);

class PreparedAlert extends BaseVoice {
  public constructor(init: BaseVoiceInit, options: PlayOptions) {
    super({ ...init, prepare: true });
    this._initializeOptions(options);
  }

  public get waiting(): boolean {
    return this._preparing;
  }

  protected override _applyHold(): void {}

  protected override _routeThroughPanner(_panner: PannerNode): void {}

  protected override _routeDirect(): void {}

  protected override _teardownSource(): void {}
}

declare const playOnly: Playable;
declare const alert: Preparable<PlayOptions & { pitch?: number }, PreparedAlert>;
const preparedAlert = audio.prepare(alert, { pitch: 440 });
assertType<Equal<typeof preparedAlert.voice, PreparedAlert>>();
assertType<Equal<ReturnType<typeof preparedAlert.start>, PreparedAlert>>();
assertType<Equal<ReturnType<typeof alert.createVoice>, Voice>>();
// @ts-expect-error Preparing a source requires its explicit prepared hook.
audio.prepare(playOnly);
// @ts-expect-error A plain Voice has no preparation lifecycle.
audio.prepare({ ...playOnly, createPreparedVoice: playOnly.createVoice });
// @ts-expect-error Only the hook defines additional preparation options.
audio.prepare(alert, { unsupported: 1 });
