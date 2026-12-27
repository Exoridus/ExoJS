import type { AssetDescriptorEntry } from './analyzeAsset.js';
import { type ImportSet, propertyKey, quote } from './schemaText.js';

/** The fields of the descriptor's plain object type, one `readonly name: type` per entry. */
export const descriptorFields = (entry: AssetDescriptorEntry): string[] => [
  `readonly type: typeof ${entry.format.runtime.name}`,
  `readonly source: ${quote(entry.source)}`,
  ...Object.entries(entry.options).map(([key, value]) => `readonly ${propertyKey(key)}: ${quote(value)}`),
];

/** The descriptor's static type, narrowed to the analyzed resource when there is a schema. */
export const descriptorType = (entry: AssetDescriptorEntry, schemaName: string | undefined, imports: ImportSet): string => {
  const { format } = entry;
  const fields = descriptorFields(entry);
  const plain = `{ ${fields.join('; ')} }`;

  if (schemaName === undefined || format.resource === undefined) {
    return plain;
  }

  imports.add({ module: '@codexo/exojs/assets', name: 'TypedAssetDescriptor' }, true);

  for (const entryImport of format.resource.imports) {
    imports.add(entryImport, true);
  }

  return `TypedAssetDescriptor<${plain}, ${format.resource.type(schemaName)}>`;
};

/** The descriptor's value, naming the runtime type by `runtimeName`. */
export const descriptorValue = (entry: AssetDescriptorEntry, runtimeName: string): string =>
  `{ ${[`type: ${runtimeName}`, `source: ${quote(entry.source)}`, ...Object.entries(entry.options).map(([key, value]) => `${propertyKey(key)}: ${quote(value)}`)].join(', ')} }`;
