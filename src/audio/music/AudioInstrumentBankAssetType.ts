import type { AssetFactory } from '#assets/AssetFactory';
import { jsonSourceCodec } from '#assets/AssetSourceCodec';
import { AssetType } from '#assets/AssetType';
import type { AudioInstrument } from '#audio/AudioInstrument';
import { AudioInstrumentBank, type InstrumentProgram } from '#audio/AudioInstrumentBank';
import { audioInstrumentBankFormat } from '#audio/formats/musicalFormats';

import { audioInstrumentType } from './AudioInstrumentAssetType';
import { awaitMusicalDependency } from './awaitMusicalDependency';
import { musicalArray, musicalDocument, musicalKeys, musicalPath, musicalRecord, resolveMusicalPath } from './musicalAssetData';
import { MusicalAssetError } from './MusicalAssetError';
import { sfzType } from './SfzAssetType';

/** Stores the programs of a versioned instrument bank. Select a program to address an instrument in the bank. */
export interface AudioInstrumentBankData {
  readonly format: 'exojs.instrument-bank';
  readonly version: 1;
  readonly programs: ReadonlyArray<{
    readonly program: InstrumentProgram;
    readonly source: string;
    readonly type?: 'instrument' | 'sfz';
  }>;
}

/** A declarative collection of shared instruments. Program aliases never own their samples. */
export class AudioInstrumentBankAssetType extends AssetType<unknown, AudioInstrumentBank, undefined, string> {
  public readonly id = audioInstrumentBankFormat.id;
  public override readonly extensions = audioInstrumentBankFormat.extensions;
  public override readonly _token = AudioInstrumentBank;
  public override readonly codec = jsonSourceCodec;

  public createFactory(): AssetFactory<unknown, AudioInstrumentBank> {
    return {
      async create(value, context) {
        const document = musicalDocument(value, context.source, 'exojs.instrument-bank');
        musicalKeys(document, ['format', 'version', 'programs'], context.source, 'bank');
        const programs = musicalArray(document.programs, context.source, 'programs').map(item => {
          const entry = musicalRecord(item, context.source, 'program');
          musicalKeys(entry, ['program', 'source', 'type'], context.source, 'program');
          const program = entry.program;

          if (
            typeof program === 'number'
              ? !Number.isSafeInteger(program) || program < 0
              : typeof program !== 'string' || program.trim().length === 0
          ) {
            throw new MusicalAssetError(context.source, 'program must be a nonnegative integer or nonempty string.');
          }

          if (entry.type !== undefined && entry.type !== 'instrument' && entry.type !== 'sfz') {
            throw new MusicalAssetError(context.source, 'program type must be instrument or sfz.');
          }

          return {
            program: program as InstrumentProgram,
            source: resolveMusicalPath(musicalPath(entry.source, context.source), context.source),
            type: entry.type,
          };
        });

        if (new Set(programs.map(entry => entry.program)).size !== programs.length) {
          throw new MusicalAssetError(context.source, 'program aliases must be unique.');
        }

        const entries: Array<readonly [InstrumentProgram, AudioInstrument]> = [];

        for (let first = 0; first < programs.length; first += 8) {
          context.signal?.throwIfAborted();
          const group = await awaitMusicalDependency(
            Promise.all(
              programs.slice(first, first + 8).map(async entry => {
                const instrument = await context.dependencies.load({
                  type: entry.type === 'sfz' ? sfzType : audioInstrumentType,
                  source: entry.source,
                });

                return [entry.program, instrument] as const;
              }),
            ),
            context.signal,
          );
          entries.push(...group);
        }

        context.signal?.throwIfAborted();

        return new AudioInstrumentBank(entries);
      },
      dispose: bank => bank.destroy(),
    };
  }
}

export const audioInstrumentBankType = new AudioInstrumentBankAssetType();
