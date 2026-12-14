/** Partial DataTexture source-layout regressions; real pixels are qualified in both browser lanes. */

import { runInNewContext } from 'node:vm';

import type { Application } from '#core/Application';
import { DataTexture } from '#rendering/texture/DataTexture';
import type { Texture } from '#rendering/texture/Texture';
import { TextureFormat } from '#rendering/types';
import { WebGl2Backend } from '#rendering/webgl2/WebGl2Backend';

import { createFakeCanvas, createFakeWebGl2Context, GlRecorder, installFakeWebGl2Globals } from '../perf/rendering/fakeWebGl2';

/** `_syncTexture` is the backend-internal upload entry point exercised here. */
const syncTexture = (backend: WebGl2Backend, texture: Texture): void => {
  (backend as unknown as { _syncTexture(target: Texture): unknown })._syncTexture(texture);
};

interface UploadHarness {
  readonly backend: WebGl2Backend;
  /** Every `texSubImage2D` argument list recorded since construction. */
  readonly calls: readonly unknown[][];
  destroy(): void;
}

const createUploadHarness = (): UploadHarness => {
  installFakeWebGl2Globals();

  const context = createFakeWebGl2Context(new GlRecorder());
  const calls: unknown[][] = [];
  const original = context.texSubImage2D.bind(context) as (...args: unknown[]) => void;

  // The fake context is a Proxy with no `set` trap, so this lands on its target
  // and every backend call goes through the spy.
  (context as unknown as Record<string, unknown>)['texSubImage2D'] = (...args: unknown[]): void => {
    calls.push(args);
    original(...args);
  };

  const app = {
    canvas: createFakeCanvas(64, 64, context),
    options: { canvas: { width: 64, height: 64 }, rendering: { debug: false } },
  } as unknown as Application;

  const backend = new WebGl2Backend(app);

  return {
    backend,
    calls,
    destroy(): void {
      backend.destroy();
    },
  };
};

const readRows = (call: readonly unknown[], width: number, channels: number): number[] => {
  const source = call[8] as Float32Array | Uint8Array;
  const offset = call[9] as number;
  const regionWidth = call[4] as number;
  const regionHeight = call[5] as number;
  const result: number[] = [];

  for (let y = 0; y < regionHeight; y++) {
    for (let x = 0; x < regionWidth * channels; x++) {
      result.push(source[offset + y * width * channels + x]!);
    }
  }

  return result;
};

describe('WebGL2 partial DataTexture upload: full-width fast path', () => {
  let harness: UploadHarness;

  beforeEach(() => {
    harness = createUploadHarness();
  });

  afterEach(() => {
    harness.destroy();
  });

  test.each([TextureFormat.R32F, TextureFormat.Rgba32F] as const)(
    'reads foreign-realm %s samples without conversion or packing',
    format => {
      const channels = format === TextureFormat.R32F ? 1 : 4;
      const data = runInNewContext('new Float32Array(40 * 4 * CHANNELS + 4).subarray(4)', { CHANNELS: channels }) as Float32Array;

      for (let index = 0; index < data.length; index++) {
        data[index] = index / 4 - 20;
      }

      expect(data).not.toBeInstanceOf(Float32Array);

      const texture = new DataTexture({ width: 40, height: 4, format, data });

      syncTexture(harness.backend, texture);

      texture.commitRect(1, 1, 20, 2);
      syncTexture(harness.backend, texture);

      const packed = harness.calls[0]![8] as Float32Array;
      const expected = [...data.subarray(41 * channels, 61 * channels), ...data.subarray(81 * channels, 101 * channels)];

      expect(packed).toBe(data);
      expect(readRows(harness.calls[0]!, 40, channels)).toEqual(expected);

      texture.commitRect(1, 1, 2, 2);
      syncTexture(harness.backend, texture);
      texture.commitRect(1, 1, 2, 2);
      syncTexture(harness.backend, texture);

      const first = harness.calls[1]![8] as Float32Array;
      const second = harness.calls[2]![8] as Float32Array;

      expect(first.buffer).toBe(packed.buffer);
      expect(second).toBe(first);
      expect(readRows(harness.calls[1]!, 40, channels)).toEqual([
        ...data.subarray(41 * channels, 43 * channels),
        ...data.subarray(81 * channels, 83 * channels),
      ]);
      texture.destroy();
    },
  );

  test('a full-width band is uploaded straight from the texture buffer, without packing', () => {
    const texture = new DataTexture({ width: 8, height: 8, format: TextureFormat.R32F });

    // First sync uploads the whole buffer via texImage2D (nothing packed yet).
    syncTexture(harness.backend, texture);
    expect(harness.calls).toHaveLength(0);

    texture.commitRect(0, 3, 8, 2);
    syncTexture(harness.backend, texture);

    const [band] = harness.calls;

    expect(band).toBeDefined();
    // (target, level, xoffset, yoffset, width, height, format, type, srcData, srcOffset)
    expect(band).toHaveLength(10);
    expect(band![8]).toBe(texture.buffer);
    expect(band![9]).toBe(3 * 8);

    texture.destroy();
  });

  test('a moving band changes only the element offset, never the source view', () => {
    const texture = new DataTexture({ width: 4, height: 8, format: TextureFormat.Rgba32F });

    syncTexture(harness.backend, texture);

    texture.commitRect(0, 1, 4, 1);
    syncTexture(harness.backend, texture);
    texture.commitRect(0, 5, 4, 1);
    syncTexture(harness.backend, texture);

    const [first, second] = harness.calls;

    expect(first![8]).toBe(texture.buffer);
    expect(second![8]).toBe(texture.buffer);
    expect(first![9]).toBe(1 * 4 * 4);
    expect(second![9]).toBe(5 * 4 * 4);

    texture.destroy();
  });

  test('a region narrower than the texture reads the original source with a stride', () => {
    const texture = new DataTexture({ width: 8, height: 8, format: TextureFormat.R32F });

    syncTexture(harness.backend, texture);

    // Full-height but one column short - the rows are no longer contiguous.
    texture.commitRect(0, 0, 7, 8);
    syncTexture(harness.backend, texture);

    const [packed] = harness.calls;

    expect(packed).toBeDefined();
    expect(packed).toHaveLength(10);
    expect(packed![8]).toBe(texture.buffer);
    expect(packed![9]).toBe(0);

    texture.destroy();
  });

  test('the strided rows carry exactly the sub-region contents', () => {
    const texture = new DataTexture({ width: 4, height: 4, format: TextureFormat.R8 });

    for (let index = 0; index < texture.buffer.length; index++) {
      texture.buffer[index] = index;
    }

    syncTexture(harness.backend, texture);

    // Rows 1..2, columns 1..2 → source indices 5, 6, 9, 10.
    texture.commitRect(1, 1, 2, 2);
    syncTexture(harness.backend, texture);

    const [packed] = harness.calls;

    expect(readRows(packed!, 4, 1)).toEqual([5, 6, 9, 10]);
    expect(packed![9]).toBe(5);

    texture.destroy();
  });
});
