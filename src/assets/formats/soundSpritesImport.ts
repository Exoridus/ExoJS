import type { AssetImportFormat } from '#assets/formats/contract';

import { isJsonRecord } from './analysis';
import { soundFormat } from './soundFormat';

/**
 * Sound sprite sheets: `<name>.sprites.json`, a JSON object mapping sprite names
 * to `{ start, end, loop? }` clips in seconds, beside the audio file
 * `<name>.<audio suffix>` it describes.
 *
 * A descriptor loads the audio file as a {@link Sound} whose sprites are the
 * sheet's names. The audio file is the first one found in the order the
 * `sound` format lists its suffixes (`ogg`, `mp3`, `wav`, `m4a`, `aac`); a
 * sheet without one is rejected.
 */
export const soundSpritesImport: AssetImportFormat = {
  id: 'soundSprites',
  extensions: ['sprites.json'],
  runtime: { module: '@codexo/exojs/audio', name: 'Sound' },
  resource: { imports: [{ module: '@codexo/exojs/audio', name: 'Sound' }], type: schema => `Sound<${schema}>` },
  analyze(context) {
    const stem = context.path.slice(0, -'.sprites.json'.length);
    const audio = soundFormat.extensions.map(extension => `${stem}.${extension}`).find(candidate => context.exists(candidate));

    if (audio === undefined) {
      return context.fail(`no audio file ${stem}.{${soundFormat.extensions.join(',')}} beside the sprite sheet`);
    }

    const data = context.json();

    if (!isJsonRecord(data)) {
      return context.fail('expected an object mapping sprite names to clips');
    }

    for (const [name, clip] of Object.entries(data)) {
      if (!isJsonRecord(clip)) {
        context.fail(`the entry "${name}" is not a clip object`);
      }

      const { start, end, loop } = clip as Record<string, unknown>;

      if (typeof start !== 'number' || !Number.isFinite(start) || typeof end !== 'number' || !Number.isFinite(end)) {
        context.fail(`the entry "${name}" needs finite "start" and "end" times in seconds`);
      }

      if (loop !== undefined && typeof loop !== 'boolean') {
        context.fail(`the entry "${name}" has a non-boolean "loop"`);
      }
    }

    return { schema: { literals: Object.keys(data) }, source: audio, options: { sprites: context.path } };
  },
};
