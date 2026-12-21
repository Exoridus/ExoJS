/** Stable format identities shared by native loading and data-only build tooling. */
export const midiFileFormat = { id: 'midi', extensions: ['mid', 'midi'] } as const;
export const audioInstrumentFormat = { id: 'audioInstrument', extensions: ['instrument.json'] } as const;
export const audioInstrumentBankFormat = { id: 'audioInstrumentBank', extensions: ['instrument-bank.json'] } as const;
export const sfzInstrumentFormat = { id: 'sfz', extensions: ['sfz'] } as const;
export const musicalSequenceFormat = { id: 'musicalSequence', extensions: ['sequence.json'] } as const;
export const audioTimelineFormat = { id: 'audioTimeline', extensions: ['audio-timeline.json'] } as const;
export const beatMapFormat = { id: 'beatMap', extensions: ['beat-map.json'] } as const;
