import type { Application, Destroyable } from '@codexo/exojs';
import type { Container, RenderingContext } from '@codexo/exojs/rendering';

import { LocalLayerCapture } from '../../examples/guides/render-targets/local-layer-capture';

declare const app: Application;
declare const source: Container;
declare const context: RenderingContext;

const options = {
  bounds: { x: -8, y: 0, width: 512, height: 96 },
  tileWidth: 256,
  maxTextureBytes: 256 * 1024,
  sourceOwnership: 'borrowed',
} as const;
const capture = new LocalLayerCapture(app, source, options);
const tracked: Destroyable = capture;
const output: Container = capture.node;
const ready: boolean = capture.prepare(context);
const bytes: number = capture.textureBytes;
const tileCount: number = capture.tileCount;

// @ts-expect-error - source lifetime is explicit, not an omitted default
new LocalLayerCapture(app, source, { bounds: options.bounds, tileWidth: 256, maxTextureBytes: 1024 });
// @ts-expect-error - ownership has a finite set of supported policies
new LocalLayerCapture(app, source, { ...options, sourceOwnership: 'automatic' });
// @ts-expect-error - capture accepts a render context, not a raw backend
capture.prepare(app.backend);
// @ts-expect-error - measured resources are read-only
capture.textureBytes = 0;
// @ts-expect-error - replacing the output would disconnect ownership
capture.node = source;
// @ts-expect-error - readiness is controlled by capture success
capture.ready = true;

void [tracked, output, ready, bytes, tileCount];
