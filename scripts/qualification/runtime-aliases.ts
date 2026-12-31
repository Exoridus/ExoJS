import { resolve } from 'node:path';

import { runtimeAliases } from '../lib/runtime-entries.ts';

/** Adapt the named workloads only for comparisons with pre-v0.23 checkouts. */
export const qualificationAliases = (directory: string, source = false): Record<string, string> => {
  const entries = runtimeAliases(directory, source);
  const pkg = '@codexo/exojs';

  if (entries[`${pkg}/rendering`]) {
    if (entries[`${pkg}/spatial`] && !entries[`${pkg}/rendering/3d`]) {
      return {
        ...entries,
        '#historical-spatial': entries[`${pkg}/spatial`]!,
        '#historical-gpu': entries[`${pkg}/spatial`]!,
        '#historical-lighting': entries[`${pkg}/lighting/3d`]!,
        '#historical-clustered-lights': entries[`${pkg}/lighting/3d`]!,
        [`${pkg}/rendering/3d`]: resolve(import.meta.dirname, 'spatial/historical-spatial.ts'),
      };
    }

    return entries;
  }

  const aliases = { ...entries };

  for (const name of ['rendering', 'platform', 'animation', 'assets', 'audio', 'ui', 'input']) {
    aliases[`${pkg}/${name}`] = entries[pkg]!;
  }

  for (const [name, previous] of Object.entries({
    'physics/2d': 'physics',
    'lighting/2d': 'lighting',
    navigation: 'pathfinding',
    'assets/formats': 'formats',
    'assets/streaming': 'streaming',
    'audio/music': 'audio-fx',
    'audio/dsp': 'audio-fx',

    gltf: 'spatial/gltf',
    math: 'spatial',
  })) {
    if (entries[`${pkg}/${previous}`]) {
      aliases[`${pkg}/${name}`] = entries[`${pkg}/${previous}`]!;
    }
  }

  if (entries[`${pkg}/spatial`]) {
    aliases['#historical-spatial'] = entries[`${pkg}/spatial`]!;
    aliases['#historical-gpu'] = entries[`${pkg}/spatial/gpu`] ?? resolve(import.meta.dirname, 'spatial/gpu-unavailable.ts');
    aliases[`${pkg}/rendering/3d`] = resolve(import.meta.dirname, 'spatial/historical-spatial.ts');
    aliases[`${pkg}/lighting/3d`] = resolve(import.meta.dirname, 'lighting/historical-lighting.ts');

    for (const name of ['lighting', 'clustered-lights']) {
      aliases[`#historical-${name}`] = entries[`${pkg}/spatial/${name}`] ?? entries[`${pkg}/spatial`]!;
    }
  }

  return aliases;
};
