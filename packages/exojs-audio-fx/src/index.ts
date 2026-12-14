// @codexo/exojs-audio-fx - side-effect-free root entry.
// A peer-dependency library on top of @codexo/exojs: effects, DSP, beat
// detection and analysis. Insert effects on a bus or voice via addEffect().

export type { AudioAnalyserOptions, AudioAnalyserSource, SpectrumMappingOptions } from './AudioAnalyser';
export { AudioAnalyser } from './AudioAnalyser';
export { AudioCalibration, type AudioCalibrationPair } from './AudioCalibration';
export { AudioInstrumentAssetType, type AudioInstrumentData, audioInstrumentType, type AudioRegionData } from './AudioInstrumentAssetType';
export { AudioInstrumentBankAssetType, type AudioInstrumentBankData, audioInstrumentBankType } from './AudioInstrumentBankAssetType';
export { AudioRecording, type AudioRecordingOptions, type AudioRecordingSource, type AudioRecordingState } from './AudioRecording';
export { AudioRecordingError, type AudioRecordingFailure } from './AudioRecordingError';
export { AudioTimeline } from './AudioTimeline';
export { AudioTimelineAssetType, type AudioTimelineData, type AudioTimelineTrackData, audioTimelineType } from './AudioTimelineAssetType';
export { AudioTimelineTrack } from './AudioTimelineTrack';
export type {
  AudioTimelineOptions,
  AudioTimelinePlayback,
  AudioTimelinePlayOptions,
  AudioTimelineSource,
  AudioTimelineTrackOptions,
  MusicalMixTransition,
} from './audioTimelineTypes';
export { AudioTimelineVoice } from './AudioTimelineVoice';
export type { BeatAnalysisDiscontinuity } from './BeatAnalysisDiscontinuity';
export type {
  BandEnergy,
  BarInfo,
  BeatDetectorOptions,
  BeatDetectorSource,
  BeatInfo,
  OnsetInfo,
  TempoCandidate,
  TimeSignature,
} from './BeatDetector';
export { BeatDetector } from './BeatDetector';
export {
  BeatMap,
  type BeatMapAnalysis,
  type BeatMapBeat,
  type BeatMapData,
  type BeatMapEvent,
  type BeatMapMeterSegment,
  type BeatMapSource,
  type BeatMapTempoSegment,
} from './BeatMap';
export { BeatMapAssetType, beatMapType } from './BeatMapAssetType';
export type { BeatPrediction, BeatSchedule, UpcomingBeat } from './beatScheduleTypes';
export { PitchEstimator, type PitchEstimatorOptions, type PitchObservation } from './dsp/PitchEstimator';
export { AutoWahEffect, type AutoWahEffectOptions } from './effects/AutoWahEffect';
export { BitCrusherEffect, type BitCrusherEffectOptions } from './effects/BitCrusherEffect';
export { ChorusEffect, type ChorusEffectOptions } from './effects/ChorusEffect';
export { CompressorEffect, type CompressorEffectOptions } from './effects/CompressorEffect';
export { ConvolutionEffect, type ConvolutionEffectOptions } from './effects/ConvolutionEffect';
export { DelayEffect, type DelayEffectOptions } from './effects/DelayEffect';
export { DistortionEffect, type DistortionEffectOptions } from './effects/DistortionEffect';
export { DuckingEffect, type DuckingEffectOptions } from './effects/DuckingEffect';
export { EqualizerEffect, type EqualizerEffectOptions } from './effects/EqualizerEffect';
export { FlangerEffect, type FlangerEffectOptions } from './effects/FlangerEffect';
export { GranularEffect, type GranularEffectOptions } from './effects/GranularEffect';
export { LimiterEffect, type LimiterEffectOptions } from './effects/LimiterEffect';
export { PhaserEffect, type PhaserEffectOptions } from './effects/PhaserEffect';
export { PingPongDelayEffect, type PingPongDelayEffectOptions } from './effects/PingPongDelayEffect';
export { PitchShiftEffect, type PitchShiftEffectOptions } from './effects/PitchShiftEffect';
export { ReverbEffect, type ReverbEffectOptions } from './effects/ReverbEffect';
export { RingModulatorEffect, type RingModulatorEffectOptions, type RingModulatorWaveform } from './effects/RingModulatorEffect';
export { TremoloEffect, type TremoloEffectOptions } from './effects/TremoloEffect';
export { VocoderEffect, type VocoderEffectOptions } from './effects/VocoderEffect';
export { MelodyMatcher, type MelodyMatcherOptions, type MelodyMatchResult, type MelodyObservation } from './MelodyMatcher';
export { type MelodyNote, MelodyReference } from './MelodyReference';
export type { ManualMeter, MeterCandidate, MeterEstimate, MeterEstimateReason, MeterModel } from './meterTypes';
export {
  MidiFile,
  MidiFileAssetType,
  type MidiFileControlEvent,
  type MidiFileOptions,
  midiFileType,
  type MidiInstrumentResolver,
  type MidiTrack,
} from './MidiFile';
export { MidiFileError } from './MidiFileError';
export {
  type MidiClockEvent,
  type MidiControlEvent,
  MidiInstrumentInput,
  type MidiInstrumentInputOptions,
  type MidiPressureEvent,
} from './MidiInstrumentInput';
export { MusicalAssetError } from './MusicalAssetError';
export type { MusicalBoundary, MusicalClock, MusicalClockSnapshot, MusicalQuantization } from './MusicalClock';
export { centsBetween, frequencyToMidi, midiToFrequency, midiToNoteName, noteNameToMidi } from './musicalNotes';
export {
  type MusicalControlChange,
  type MusicalControlValues,
  type MusicalSampleTrigger,
  MusicalSequence,
  type MusicalSequenceData,
  type MusicalSequenceNote,
  type MusicalSequenceOptions,
  type MusicalSequenceTrack,
  type MusicalSustainChange,
} from './MusicalSequence';
export { MusicalSequenceAssetType, musicalSequenceType } from './MusicalSequenceAssetType';
export {
  type MusicalSequenceLoop,
  MusicalSequencePlayer,
  type MusicalSequencePlayerOptions,
  type MusicalSequencePlayerState,
  type MusicalTrackBinding,
} from './MusicalSequencePlayer';
export {
  type BeatAnalysisInput,
  type BeatAnalysisMetrics,
  type BeatAnalysisProgress,
  type BeatAnalysisRequest,
  OfflineBeatAnalyser,
  type OfflineBeatAnalyserOptions,
} from './OfflineBeatAnalyser';
export { PcmCapture, type PcmCaptureBlock, type PcmCaptureOptions, type PcmCaptureSource, type PcmCaptureState } from './PcmCapture';
export { PcmStreamSource, type PcmStreamSourceOptions, type PcmStreamState } from './PcmStreamSource';
export { PitchDetector, type PitchDetectorOptions } from './PitchDetector';
export type { MidiDiagnostic, MidiTextEvent, MidiTimeSignature } from './readMidiFile';
export { loadSfz, parseSfz, type SfzDefinition, SfzFormatError, type SfzRegionDefinition, type SfzSampleLoader } from './sfz';
export { SfzAssetType, sfzType } from './SfzAssetType';
export { type TempoChange, TempoMap } from './TempoMap';
export { type MusicalBarPosition, type MusicalPosition, type TimeSignatureChange, TimeSignatureMap } from './TimeSignatureMap';
