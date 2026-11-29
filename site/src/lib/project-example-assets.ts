const FONTS = [
  ['spaceRegular', 'space-grotesk-latin-400-normal.woff2'],
  ['spaceSemibold', 'space-grotesk-latin-600-normal.woff2'],
  ['monoRegular', 'jetbrains-mono-latin-400-normal.woff2'],
] as const;

/** Normalize the site's shared demo bar resources when copying the helper into a standalone project. */
export const prepareExampleAssets = (path: string, source: string): { source: string; assets: readonly string[] } => {
  const declaration = "const fontRoot = new URL('../../vendor/fonts/', import.meta.url);";

  if (path !== 'shared/runtime.ts' || !source.includes(declaration)) {
    return { source, assets: [] };
  }

  let portable = source.replace(
    declaration,
    FONTS.map(([name, filename]) => `const ${name} = new URL('/vendor/fonts/${filename}', import.meta.url);`).join('\n  '),
  );

  for (const [name, filename] of FONTS) {
    portable = portable.replaceAll(`\${fontRoot}${filename}`, `\${${name}}`);
  }

  return {
    source: portable,
    assets: [
      ...FONTS.map(([, filename]) => `vendor/fonts/${filename}`),
      'vendor/fonts/space-grotesk-LICENSE.txt',
      'vendor/fonts/jetbrains-mono-LICENSE.txt',
    ],
  };
};
