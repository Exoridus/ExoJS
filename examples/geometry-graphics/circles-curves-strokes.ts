import { startGraphicsLab } from '@examples/graphics-lab';

await startGraphicsLab({
  kind: 'curves',
  title: 'Circles, curves & strokes',
  description: 'Inspect arcs, cubic S-curves and joined quadratic loops at fractional scales.',
  hint: 'Complexity adds parallel contours. Thin strokes expose small-scale coverage; zoom reveals how automatic curve geometry adapts.',
  count: 6,
  maxCount: 72,
  complexity: 3,
  motion: false,
  maxZoom: 12,
  experimentLabel: 'Stroke weight',
  experiments: ['Thin', 'Medium', 'Heavy'],
});
