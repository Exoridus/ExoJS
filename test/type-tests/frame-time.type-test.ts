import type { Application, FrameTime, Seconds } from '@codexo/exojs';

declare const app: Application;

const timing: FrameTime = app.frameTime;
const raw: Seconds = timing.rawDelta;
const capped: Seconds = timing.delta;
const fixed: Seconds = timing.fixedDelta;

// @ts-expect-error - the application owns its stable timing view
timing.fixedSteps = 5;
// @ts-expect-error - frame-time fields are readonly
timing.rawDelta = raw;
// @ts-expect-error - frame time is published by the application, not replaced by a consumer
app.frameTime = timing;

void [raw, capped, fixed];
