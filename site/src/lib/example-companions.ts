const withExtension = (path: string): string => (/\.[a-z]+$/.test(path) ? path : `${path}.ts`);

const relativeCompanion = (specifier: string, entryPath: string): string | undefined => {
  const segments = entryPath.split('/').slice(0, -1);

  for (const segment of specifier.split('/')) {
    if (!segment || segment === '.') {
      continue;
    }

    if (segment === '..') {
      if (segments.length === 0) {
        return undefined; // Never fetch a file outside the shipped examples.
      }

      segments.pop();
    } else {
      segments.push(segment);
    }
  }

  const relative = segments.join('/');

  // A TypeScript source names its companion by the emitted .js; load the corresponding .ts.
  return withExtension(/\.tsx?$/.test(entryPath) ? relative.replace(/\.js$/, '.ts') : relative);
};

/** Direct imports to copy into the editable project and its export. */
export const findExampleCompanions = (source: string, entryPath: string): string[] => {
  const companions = new Set<string>();

  for (const match of source.matchAll(/\bfrom\s+['"]([^'"]+)['"]/g)) {
    const specifier = match[1].replace(/\?.*$/, '');

    // URL parsers also treat encoded dot segments and backslashes as traversal.
    if (/[\\%#]/.test(specifier)) {
      continue;
    }

    if (specifier.startsWith('./') || specifier.startsWith('../')) {
      const companion = relativeCompanion(specifier, entryPath);

      if (companion) {
        companions.add(companion);
      }
    } else if (specifier.startsWith('@examples/')) {
      companions.add(`shared/${withExtension(specifier.slice('@examples/'.length))}`);
    }
  }

  return [...companions];
};

const showcaseModules = new Set([
  'shared/vfx-scene.ts',
  'shared/advanced-lighting.ts',
  'shared/graphics-lab.ts',
  'shared/radiance-showcase.ts',
]);

/** Open the implementation beside a thin launcher. Execution still starts at the entry. */
export const exampleSourceTabs = (entryPath: string, source: string): string[] => {
  const companions = findExampleCompanions(source, entryPath).filter(path => path !== 'shared/runtime.ts' && path !== entryPath);
  const implementation = companions.find(path => showcaseModules.has(path));

  return implementation ? [implementation, entryPath, ...companions.filter(path => path !== implementation)] : [entryPath, ...companions];
};
