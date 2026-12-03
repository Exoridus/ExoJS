import { startGraphicsLab } from '@examples/graphics-lab';

await startGraphicsLab({
  kind: 'reuse',
  title: 'One path, many drawings',
  description: 'Hundreds of rosettes borrow one live GraphicsPath. Change Complexity to edit the shared source.',
  hint: 'Shared source updates every borrower without addShape again. Copied paths redraw snapshots on change. Source sharing and GPU draw batching are separate costs.',
  count: 700,
  maxCount: 4000,
  complexity: 4,
  motion: false,
  experimentLabel: 'Path ownership',
  experiments: ['Shared source', 'Copied paths'],
});
