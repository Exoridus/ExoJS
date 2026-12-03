import { startGraphicsLab } from '@examples/graphics-lab';

await startGraphicsLab({
  kind: 'zoom',
  title: 'Vector zoom & target density',
  description: 'Keep the displayed size fixed while changing target pixels, then zoom into the same vector drawings.',
  hint: 'Target density changes this RenderTexture, not browser DPR. Native automatic curves follow the projected pixel scale; legacy arrays retain their authored geometry.',
  count: 4,
  maxCount: 48,
  complexity: 2,
  motion: false,
  maxZoom: 16,
  experimentLabel: 'Target pixels / CSS px',
  experiments: ['Match display', '1 px/unit', '2 px/unit', '3 px/unit'],
});
