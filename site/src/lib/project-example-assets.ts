const FONTS = [
  ['spaceRegular', 'space-grotesk-latin-400-normal.woff2'],
  ['spaceSemibold', 'space-grotesk-latin-600-normal.woff2'],
  ['monoRegular', 'jetbrains-mono-latin-400-normal.woff2'],
] as const;

/** Copy resources that otherwise depend on the site's import map or directory layout. */
export const prepareExampleAssets = (path: string, source: string): { source: string; assets: readonly string[] } => {
  // The standalone sensor lesson loads these two CC0 textures by URL, without a catalog import.
  if (path === 'guide-fixtures/enemy-sensors.ts') {
    const assets = ['wood', 'metal'].map(material => `vendor/exojs-assets/media/images/physics-${material}-ball.png`);

    return { source, assets: assets.filter(asset => source.includes(asset)) };
  }

  const manifest = "import.meta.resolve('@codexo/exojs-assets/manifest.json')";

  if (path === 'debug-layer/asset-browser.ts' && source.includes(manifest)) {
    const asset = 'vendor/exojs-assets/manifest.json';

    return { source: source.replace(manifest, `new URL('/${asset}', import.meta.url).href`), assets: [asset] };
  }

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
