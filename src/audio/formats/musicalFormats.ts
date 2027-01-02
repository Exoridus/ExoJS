/** Stable format identities shared by native loading and data-only build tooling. */
export const midiFileFormat = { id: 'midi', extensions: ['mid', 'midi'] } as const;
/** Identifies instrument.json files for loading a single sample instrument. */
export const audioInstrumentFormat = { id: 'audioInstrument', extensions: ['instrument.json'] } as const;
/** Recognizes instrument-bank.json assets as banks of separately addressable instrument programs. */
export const audioInstrumentBankFormat = { id: 'audioInstrumentBank', extensions: ['instrument-bank.json'] } as const;
/** Associates the sfz extension with the loader for sample instrument definitions. */
export const sfzInstrumentFormat = { id: 'sfz', extensions: ['sfz'] } as const;
/** Identifies sequence.json files that describe a musical sequence independently of its playback instruments. */
export const musicalSequenceFormat = { id: 'musicalSequence', extensions: ['sequence.json'] } as const;
/** Identifies audio-timeline.json files containing an authored sequence and its tracks. */
export const audioTimelineFormat = { id: 'audioTimeline', extensions: ['audio-timeline.json'] } as const;
/** Identifies beat-map.json files containing time-aligned musical metadata for a recording. */
export const beatMapFormat = { id: 'beatMap', extensions: ['beat-map.json'] } as const;
