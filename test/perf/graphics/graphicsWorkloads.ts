export interface GraphicsWorkload {
  readonly name: string;
  readonly count: number;
  readonly shape: 'rectangle' | 'circle' | 'varied-rounded-rectangle' | 'mixed' | 'textured-quad';
  readonly mode: 'static' | 'transform' | 'redraw' | 'append' | 'cache' | 'texture';
  readonly textureRegion?: number;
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
  { name: 'texture-region-32', count: 1, shape: 'textured-quad', mode: 'texture', textureRegion: 32 },
  { name: 'texture-region-256', count: 1, shape: 'textured-quad', mode: 'texture', textureRegion: 256 },
];
