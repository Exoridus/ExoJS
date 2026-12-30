/** Data-only musical format descriptors for asset imports; safe to load in build tools. */
import type { AssetImportFormat } from '@codexo/exojs/assets/formats';

import {
  audioInstrumentBankFormat,
  audioInstrumentFormat,
  audioTimelineFormat,
  beatMapFormat,
  midiFileFormat,
  musicalSequenceFormat,
  sfzInstrumentFormat,
} from './musicalFormats';

export {
  audioInstrumentBankFormat,
  audioInstrumentFormat,
  audioTimelineFormat,
  beatMapFormat,
  midiFileFormat,
  musicalSequenceFormat,
  sfzInstrumentFormat,
} from './musicalFormats';

export const midiFileImport: AssetImportFormat = {
  ...midiFileFormat,
  runtime: { module: '@codexo/exojs/audio/music', name: 'MidiFile' },
};

export const audioInstrumentImport: AssetImportFormat = {
  ...audioInstrumentFormat,
  runtime: { module: '@codexo/exojs/audio/music', name: 'AudioInstrumentAssetType' },
};

export const audioInstrumentBankImport: AssetImportFormat = {
  ...audioInstrumentBankFormat,
  runtime: { module: '@codexo/exojs/audio/music', name: 'AudioInstrumentBankAssetType' },
};

export const sfzInstrumentImport: AssetImportFormat = {
  ...sfzInstrumentFormat,
  runtime: { module: '@codexo/exojs/audio/music', name: 'SfzAssetType' },
};

export const musicalSequenceImport: AssetImportFormat = {
  ...musicalSequenceFormat,
  runtime: { module: '@codexo/exojs/audio/music', name: 'MusicalSequenceAssetType' },
};

export const audioTimelineImport: AssetImportFormat = {
  ...audioTimelineFormat,
  runtime: { module: '@codexo/exojs/audio/music', name: 'AudioTimelineAssetType' },
};

export const beatMapImport: AssetImportFormat = {
  ...beatMapFormat,
  runtime: { module: '@codexo/exojs/audio/music', name: 'BeatMapAssetType' },
};

/** Optional additions to the same asset-import format list used by all native assets. */
export const musicalAudioImports: readonly AssetImportFormat[] = [
  midiFileImport,
  audioInstrumentImport,
  audioInstrumentBankImport,
  sfzInstrumentImport,
  musicalSequenceImport,
  audioTimelineImport,
  beatMapImport,
];
