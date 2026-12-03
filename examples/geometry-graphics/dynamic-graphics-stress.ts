import { startGraphicsLab } from '@examples/graphics-lab';

await startGraphicsLab({
  kind: 'dynamic',
  title: 'Dynamic graphics stress',
  description: 'Compare moving existing drawings with rebuilding their shape commands every frame.',
  hint: 'Last example edit measures this example’s drawing calls, not renderer tessellation. CPU frame includes submission; GPU timing is asynchronous when available.',
  count: 180,
  maxCount: 1600,
  complexity: 3,
  motion: true,
  experimentLabel: 'Per-frame work',
  experiments: ['Rebuild drawing', 'Transform only'],
});
