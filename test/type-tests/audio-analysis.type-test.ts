import { type Seconds, Time } from '@codexo/exojs';
import {
  AudioInput,
  type AudioInputOptions,
  type AudioInputState,
  type AudioInputStreamOptions,
  type AudioSystem,
  type InputRecordingOptions,
  type InputVoice,
  type Sound,
} from '@codexo/exojs/audio';
import {
  AudioCalibration,
  type AudioCalibrationPair,
  PcmCapture,
  type PcmCaptureBlock,
  type PcmCaptureOptions,
  type PcmCaptureSource,
  type PcmCaptureState,
  PitchDetector,
  type PitchDetectorOptions,
  PitchEstimator,
  type PitchEstimatorOptions,
  type PitchObservation,
} from '@codexo/exojs/audio/dsp';
import {
  centsBetween,
  frequencyToMidi,
  MelodyMatcher,
  type MelodyMatcherOptions,
  type MelodyMatchResult,
  type MelodyNote,
  MelodyReference,
  midiToFrequency,
  midiToNoteName,
  noteNameToMidi,
  type TempoChange,
  TempoMap,
} from '@codexo/exojs/audio/music';

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
const assertType = <T extends true>(): T => true as T;

declare const audio: AudioSystem;
declare const stream: MediaStream;
declare const node: AudioNode;
declare const signal: AbortSignal;

// Acquisition constraints and stream ownership are separate public contracts.
const inputOptions: AudioInputOptions = {
  deviceId: { ideal: 'microphone' },
  sampleRate: { ideal: 48000 },
  channelCount: { exact: 1 },
  echoCancellation: false,
  noiseSuppression: { ideal: false },
  autoGainControl: false,
  signal,
};
const acquired = AudioInput.open(inputOptions);
const ownership: AudioInputStreamOptions = { ownsTracks: false };
const input = new AudioInput(stream, ownership);
assertType<Equal<typeof acquired, Promise<AudioInput>>>();
assertType<Equal<ReturnType<typeof AudioInput.enumerateDevices>, Promise<MediaDeviceInfo[]>>>();
assertType<Equal<ReturnType<typeof input.getSettings>, MediaTrackSettings[]>>();
assertType<Equal<ReturnType<typeof input.getCapabilities>, Array<MediaTrackCapabilities | null>>>();
input.onStateChange.add(state => {
  assertType<Equal<typeof state, AudioInputState>>();
});
input.enabled = true;
// @ts-expect-error Capture rates use numeric Media Capture constraints.
void AudioInput.open({ sampleRate: '48000' });
// @ts-expect-error Track ownership is fixed when the input is constructed.
input.ownsTracks = true;

// Opening a voice preserves recording and explicit monitoring capabilities.
const voice = audio.open(input);
assertType<Equal<typeof voice, InputVoice>>();
voice.routeTo(audio.sound).routeTo(null);
voice.bus = audio.music;
assertType<Equal<typeof voice.monitoring, boolean>>();
const recordingOptions: InputRecordingOptions = { signal, mimeType: 'audio/webm', audioBitsPerSecond: 64000 };
const recording = voice.record(Time.seconds(0.25), recordingOptions);
assertType<Equal<typeof recording, Promise<Sound>>>();
// @ts-expect-error Recording durations require Seconds, not unlabelled numbers.
void voice.record(1);
// @ts-expect-error Milliseconds cannot be used as recording seconds.
void voice.record(Time.milliseconds(250));
// @ts-expect-error A recording bitrate is numeric.
void voice.record(Time.seconds(1), { audioBitsPerSecond: '64000' });
// @ts-expect-error Monitoring accepts an AudioBus or null.
voice.routeTo(false);

// Every supported graph source can feed the same bounded capture interface.
const sources: PcmCaptureSource[] = [voice, audio.sound, stream, node, null];
const captureOptions: PcmCaptureOptions = { source: voice, channels: 2, blockFrames: 1024, poolSize: 3 };
const capture = new PcmCapture(captureOptions);
assertType<Equal<typeof capture.ready, Promise<void>>>();
assertType<Equal<typeof capture.state, PcmCaptureState>>();
assertType<Equal<ReturnType<typeof capture.start>, boolean>>();

for (const source of sources) {
  capture.source = source;
}

// @ts-expect-error Capture supports one or two channels.
new PcmCapture({ channels: 3 });
// @ts-expect-error A URL is not an audio graph source.
new PcmCapture({ source: 'microphone' });

const estimatorOptions: PitchEstimatorOptions = { minHz: 65, maxHz: 1600, referenceHz: 442, hopSize: 576 };
const estimator = new PitchEstimator(48000, estimatorOptions);
const snapshots: PitchObservation[] = [];
capture.onData.add(block => {
  assertType<Equal<typeof block, PcmCaptureBlock>>();
  assertType<Equal<typeof block.contextTime, Seconds>>();
  assertType<Equal<typeof block.channels, readonly Float32Array[]>>();
  const first = block.channels[0];

  if (first !== undefined) {
    estimator.push(first, frame => snapshots.push({ ...frame }), block.startFrame);
  }

  // @ts-expect-error The borrowed channel collection cannot be resized.
  block.channels.push(new Float32Array(1024));
});
// @ts-expect-error The estimator consumes Float32 PCM.
estimator.push(new Float64Array(2048), () => {});

const detectorOptions: PitchDetectorOptions = { source: voice, ...estimatorOptions, maxAgeSeconds: 0.1 };
const detector = new PitchDetector(detectorOptions);
assertType<Equal<typeof detector.ready, Promise<void>>>();
assertType<Equal<typeof detector.latest, PitchObservation | null>>();

// Authored time, calibration offsets and matcher results share Core's Seconds.
const changes: TempoChange[] = [
  { beat: 0, bpm: 120 },
  { beat: 4, bpm: 90 },
];
const tempo = new TempoMap(changes);
const note: MelodyNote = { start: tempo.beatToTime(0), end: tempo.beatToTime(4), midi: noteNameToMidi('A4'), phraseId: 'opening' };
const reference = new MelodyReference([note]);
const pairs: AudioCalibrationPair[] = [
  { referenceTime: 0, observedTime: 0.04 },
  { referenceTime: 1, observedTime: 1.04 },
];
const calibration = AudioCalibration.estimate(pairs, 'graph clock to authored chart');
assertType<Equal<typeof calibration.offsetSeconds, Seconds>>();
assertType<Equal<ReturnType<typeof calibration.toReferenceTime>, Seconds>>();
assertType<Equal<ReturnType<typeof tempo.beatToTime>, Seconds>>();
const beat = tempo.timeToBeat(calibration.toReferenceTime(0.5));
assertType<Equal<typeof beat, number>>();
const matcherOptions: MelodyMatcherOptions = {
  referenceStartAudioTime: 0,
  offsetSeconds: calibration.offsetSeconds,
  maxGapSeconds: Time.seconds(0.1),
  toleranceCents: 25,
  octaveTolerant: false,
  transposeSemitones: 0,
  timingWindowSeconds: Time.seconds(0.15),
};
const matcher = new MelodyMatcher(reference, matcherOptions);
detector.onObservation.add(frame => {
  assertType<Equal<typeof frame, PitchObservation>>();
  assertType<Equal<typeof frame.frequencyHz, number | null>>();
  matcher.observe(frame);

  if (frame.frequencyHz !== null) {
    const midi = frequencyToMidi(frame.frequencyHz, 442);
    const name = midiToNoteName(midi);
    const cents = centsBetween(frame.frequencyHz, midiToFrequency(Math.round(midi), 442));
    assertType<Equal<typeof midi, number>>();
    assertType<Equal<typeof name, string>>();
    assertType<Equal<typeof cents, number>>();
  }

  // @ts-expect-error Pitch observations are read-only.
  frame.epoch = 2;
});
const result = matcher.result(0);
assertType<Equal<typeof result, MelodyMatchResult>>();
assertType<Equal<typeof result.correctSeconds, Seconds>>();
// @ts-expect-error Authored intervals require labelled seconds.
new MelodyReference([{ start: 0, end: 1, midi: 69 }]);
// @ts-expect-error An authored note is immutable.
note.midi = 70;
// @ts-expect-error A reference's note collection is read-only.
reference.notes.push(note);
// @ts-expect-error Observation gap limits require labelled seconds.
new MelodyMatcher(reference, { maxGapSeconds: 0.1 });
// @ts-expect-error Tempo conversion takes seconds, not milliseconds.
tempo.timeToBeat(Time.milliseconds(500));
// @ts-expect-error Match result snapshots cannot be modified.
result.correctSeconds = Time.seconds(1);
// @ts-expect-error Calibration offsets are immutable.
calibration.offsetSeconds = Time.seconds(0);
// @ts-expect-error Scientific note notation is a string.
noteNameToMidi(69);

capture.stop();
capture.reset();
capture.destroy();
detector.source = null;
detector.reset();
detector.destroy();
estimator.reset();
matcher.reset();
voice.stop();
input.destroy();
