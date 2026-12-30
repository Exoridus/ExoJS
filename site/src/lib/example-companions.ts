const withExtension = (path: string): string => (/\.[a-z]+$/.test(path) ? path : `${path}.ts`);

/** Direct imports to copy into the editable project and its export. */
export const findExampleCompanions = (source: string, entryPath: string): string[] => {
  const slash = entryPath.lastIndexOf('/');
  const directory = slash === -1 ? '' : entryPath.slice(0, slash + 1);
  const companions = new Set<string>();

  for (const match of source.matchAll(/\bfrom\s+['"]([^'"]+)['"]/g)) {
    const specifier = match[1].replace(/\?.*$/, '');

    if (specifier.startsWith('./')) {
      // A TypeScript source names its sibling by the emitted .js; the file behind it is the .ts.
      const sibling = /\.tsx?$/.test(entryPath) ? specifier.slice(2).replace(/\.js$/, '.ts') : specifier.slice(2);
      companions.add(directory + withExtension(sibling));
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
