/**
 * Optional Node-safe typed-import analyzer. It reads authored names as data,
 * without importing the runtime, renderer, animation scheduler, or image decoder.
 * @module
 */
import type { AssetImportFormat } from '@codexo/exojs/formats';

import { readGltfContainer } from './gltfContainer';
import { array, GLTF_LIMITS, type GltfRecord, name, record, requireGltfValue } from './gltfData';
import { readGltfTables } from './gltfDocument';
import { gltfFormat } from './gltfFormat';

export { gltfFormat } from './gltfFormat';

const uniqueNames = (entries: readonly GltfRecord[], path: string): string[] => {
  const counts = new Map<string, number>();

  for (const [index, entry] of entries.entries()) {
    const value = name(entry.name, `${path}[${index}].name`);

    if (value !== '') {
      counts.set(value, (counts.get(value) ?? 0) + 1);
    }
  }

  return [...counts]
    .filter(([, count]) => count === 1)
    .map(([entryName]) => entryName)
    .sort();
};

/** glTF/GLB descriptors narrow model and instance helpers to authored, unambiguous names. */
export const gltfImport: AssetImportFormat = {
  ...gltfFormat,
  runtime: { module: '@codexo/exojs/spatial/gltf', name: 'GltfAssetType' },
  resource: {
    imports: [{ module: '@codexo/exojs/spatial/gltf', name: 'GltfModel' }],
    type: schema => `GltfModel<${schema}>`,
  },
  analyze(context) {
    try {
      const binary = requireGltfValue(context.path.toLowerCase().split(/[?#]/u, 1)[0]).endsWith('.glb');
      const container = readGltfContainer(binary ? Uint8Array.from(context.bytes()).buffer : { json: context.json() });
      const tables = readGltfTables(container.json);
      const morphTargets = new Set<string>();

      for (const [index, mesh] of tables.meshes.entries()) {
        if (typeof mesh.extras !== 'object' || mesh.extras === null || Array.isArray(mesh.extras)) {
          continue;
        }

        const extras = record(mesh.extras, `meshes[${index}].extras`);
        const targets = array(extras.targetNames, 'mesh targetNames', GLTF_LIMITS.morphTargets, true);
        const names = targets.map((value, target) => ({ name: name(value, `mesh targetNames[${target}]`) }));

        for (const value of uniqueNames(names, 'mesh targetNames')) {
          morphTargets.add(value);
        }
      }

      return {
        schema: {
          members: [
            { name: 'nodes', type: { literals: uniqueNames(tables.nodes, 'nodes') } },
            { name: 'meshes', type: { literals: uniqueNames(tables.meshes, 'meshes') } },
            { name: 'materials', type: { literals: uniqueNames(tables.materials, 'materials') } },
            { name: 'animations', type: { literals: uniqueNames(tables.animations, 'animations') } },
            { name: 'scenes', type: { literals: uniqueNames(tables.scenes, 'scenes') } },
            { name: 'morphTargets', type: { literals: [...morphTargets].sort() } },
          ],
        },
      };
    } catch (error) {
      return context.fail(error instanceof Error ? error.message : 'Invalid glTF metadata.');
    }
  },
};
