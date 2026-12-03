import { startGraphicsLab } from '@examples/graphics-lab';

await startGraphicsLab({
  kind: 'antialiasing',
  title: 'Native antialiasing',
  description: 'The same geometry, target dimensions and view: single-sample left, native multisample right.',
  hint: 'Backend restarts this one application with the same lab settings. Polygon wedges expose sample coverage; analytic fills can already smooth their own edges at 1x.',
  count: 12,
  maxCount: 144,
  complexity: 3,
  motion: true,
  maxZoom: 8,
  experimentLabel: 'Right target',
  experiments: ['4x MSAA', '1x'],
});
