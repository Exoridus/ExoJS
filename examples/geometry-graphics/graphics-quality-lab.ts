import { startGraphicsLab } from '@examples/graphics-lab';

// The editable companion contains the native Scene and measured-stat display.
await startGraphicsLab({
  kind: 'quality',
  title: 'Graphics quality lab',
  description: 'Magnify mixed silhouettes, fine strokes and curved paths. The same drawings stay live as you zoom.',
  hint: 'Compare Automatic, Legacy arrays and Texture cache. Counters include the native controls; GPU timers cover different work on each backend.',
  count: 48,
  maxCount: 900,
  complexity: 3,
  motion: false,
  experimentLabel: 'Drawing family',
  experiments: ['Mixed', 'Fills', 'Curves'],
});
