import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { page, userEvent } from 'vitest/browser';

import { createReactiveUiVisual, destroyReactiveUiVisual, exerciseReactiveUiVisual, publishReactiveUiSnapshots } from './_reactiveUiVisual';

const previousViewport = { width: window.innerWidth, height: window.innerHeight };

beforeAll(async () => {
  await page.viewport(960, 640);
});

afterAll(async () => {
  await page.viewport(previousViewport.width, previousViewport.height);
});

describe('reactive native UI visual evidence on WebGPU', { concurrent: false }, () => {
  test('captures accepted and rejected native control requests with stable keyed rows', async () => {
    const fixture = await createReactiveUiVisual('webgpu');

    try {
      const snapshots = await exerciseReactiveUiVisual(fixture);

      await publishReactiveUiSnapshots(snapshots, 'webgpu');
      expect(fixture.errors).toEqual([]);
    } finally {
      try {
        await userEvent.cleanup();
      } finally {
        await destroyReactiveUiVisual(fixture);
      }
    }
  }, 30_000);
});
