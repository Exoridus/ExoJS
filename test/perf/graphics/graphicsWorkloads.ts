export interface GraphicsWorkload {
  readonly name: string;
  readonly count: number;
  readonly shape: 'rectangle' | 'circle' | 'varied-rounded-rectangle' | 'mixed';
  readonly mode: 'static' | 'transform' | 'redraw' | 'append' | 'cache';
}

export const graphicsWorkloads: readonly GraphicsWorkload[] = [
  { name: 'small-ui', count: 64, shape: 'mixed', mode: 'static' },
  { name: 'game-motion', count: 512, shape: 'mixed', mode: 'transform' },
  { name: 'static-rectangles', count: 2048, shape: 'rectangle', mode: 'static' },
  { name: 'dynamic-redraw', count: 512, shape: 'rectangle', mode: 'redraw' },
  { name: 'dynamic-circles', count: 512, shape: 'circle', mode: 'redraw' },
  { name: 'varied-rounded-rectangles', count: 1000, shape: 'varied-rounded-rectangle', mode: 'static' },
  { name: 'incremental-append', count: 9000, shape: 'rectangle', mode: 'append' },
  { name: 'large-rectangles', count: 18000, shape: 'rectangle', mode: 'static' },
  { name: 'raster-cache', count: 2048, shape: 'rectangle', mode: 'cache' },
];
