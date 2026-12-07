import { startGraphicsLab } from '@examples/graphics-lab';

await startGraphicsLab({
  kind: 'static',
  title: 'Static drawing costs',
  description: 'A still field of small graphics compares automatic draws, observable legacy arrays and a raster cache.',
  hint: 'Let each mode settle. A stable cache can reuse one texture; Motion deliberately invalidates it and exposes the extra capture work.',
  count: 400,
  maxCount: 2400,
  complexity: 3,
  motion: false,
  experimentLabel: 'Composition',
  experiments: ['Tiles', 'Rings', 'Contours'],
});
