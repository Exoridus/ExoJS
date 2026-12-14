import type { Application } from '#core/Application';
import { DataTexture } from '#rendering/texture/DataTexture';
import { TextureFormat } from '#rendering/types';
import { WebGl2Backend } from '#rendering/webgl2/WebGl2Backend';

import { createFakeCanvas, createFakeWebGl2Context, GlRecorder, installFakeWebGl2Globals } from '../perf/rendering/fakeWebGl2';
import { createMockBackend, createMockWebGpuEnvironment } from './webgpuMockEnvironment';

const sync = (backend: object, texture: DataTexture): void => {
  (backend as { _syncTexture(value: DataTexture): unknown })._syncTexture(texture);
};

describe('partial texture uploads read the original strided source', () => {
  test('WebGPU changes only the offset for moving rectangles and releases no staging capacity', async () => {
    const environment = createMockWebGpuEnvironment();
    const backend = await createMockBackend(environment);
    const data = new Uint8Array(13 * 9 * 4 + 16).subarray(16);
    const texture = new DataTexture({ width: 13, height: 9, format: TextureFormat.Rgba8, data });
    const writes = vi.spyOn(backend.device.queue, 'writeTexture');

    try {
      sync(backend, texture);
      writes.mockClear();

      for (let y = 1; y < 5; y++) {
        texture.commitRect(3, y, 5, 3);
        sync(backend, texture);
      }

      expect(writes).toHaveBeenCalledTimes(4);

      for (let index = 0; index < writes.mock.calls.length; index++) {
        const [destination, source, layout, size] = writes.mock.calls[index]!;

        expect(source).toBe(data);
        expect(destination.origin).toEqual({ x: 3, y: index + 1 });
        expect(layout.offset).toBe(((index + 1) * 13 + 3) * 4);
        expect(layout.bytesPerRow).toBe(13 * 4);
        expect(size).toEqual({ width: 5, height: 3 });
      }
    } finally {
      texture.destroy();
      backend.destroy();
      environment.restore();
    }
  });

  test('WebGL2 sets and restores row stride around a rectangular upload, including a failed call', () => {
    installFakeWebGl2Globals();
    const gl = createFakeWebGl2Context(new GlRecorder());
    const app = {
      canvas: createFakeCanvas(64, 64, gl),
      options: { canvas: { width: 64, height: 64 }, rendering: { debug: false } },
    } as unknown as Application;
    const backend = new WebGl2Backend(app);
    const texture = new DataTexture({ width: 13, height: 9, format: TextureFormat.R8 });
    gl.pixelStorei = vi.fn(gl.pixelStorei.bind(gl));
    gl.texSubImage2D = vi.fn(gl.texSubImage2D.bind(gl));
    gl.texImage2D = vi.fn(gl.texImage2D.bind(gl));
    const stores = vi.mocked(gl.pixelStorei);
    const writes = vi.mocked(gl.texSubImage2D);
    const fullWrites = vi.mocked(gl.texImage2D);

    try {
      sync(backend, texture);
      stores.mockClear();
      texture.commitRect(3, 2, 5, 3);
      sync(backend, texture);

      expect(writes.mock.calls[0]![8]).toBe(texture.buffer);
      expect(writes.mock.calls[0]![9]).toBe(2 * 13 + 3);
      expect(stores.mock.calls).toContainEqual([gl.UNPACK_ROW_LENGTH, 13]);
      expect(stores.mock.calls).toContainEqual([gl.UNPACK_ROW_LENGTH, 0]);
      expect(stores.mock.calls.at(-1)).toEqual([gl.UNPACK_ALIGNMENT, 4]);

      stores.mockClear();
      writes.mockImplementationOnce(() => {
        throw new Error('injected upload failure');
      });
      texture.commitRect(2, 3, 4, 2);

      expect(() => sync(backend, texture)).toThrow('injected upload failure');
      expect(stores.mock.calls).toContainEqual([gl.UNPACK_ROW_LENGTH, 0]);
      expect(stores.mock.calls.at(-1)).toEqual([gl.UNPACK_ALIGNMENT, 4]);

      // The failed upload never stamped the version, so retry still uploads.
      writes.mockClear();
      fullWrites.mockClear();
      sync(backend, texture);
      expect(writes).not.toHaveBeenCalled();
      expect(fullWrites).toHaveBeenCalledTimes(1);
      expect(fullWrites.mock.calls[0]![8]).toBe(texture.buffer);
      // Consumed dirty metadata conservatively retries the complete texture.
    } finally {
      texture.destroy();
      backend.destroy();
    }
  });
});
