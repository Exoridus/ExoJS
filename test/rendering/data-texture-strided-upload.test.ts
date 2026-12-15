import type { Application } from '#core/Application';
import { DataTexture } from '#rendering/texture/DataTexture';
import { TextureFormat } from '#rendering/types';
import { WebGl2Backend } from '#rendering/webgl2/WebGl2Backend';

import { createFakeCanvas, createFakeWebGl2Context, GlRecorder, installFakeWebGl2Globals } from '../perf/rendering/fakeWebGl2';

const sync = (backend: object, texture: DataTexture): void => {
  (backend as { _syncTexture(value: DataTexture): unknown })._syncTexture(texture);
};

describe('partial texture uploads read the original strided source', () => {
  test('WebGL2 sets and restores row stride around a rectangular upload, including a failed call', () => {
    installFakeWebGl2Globals();
    const gl = createFakeWebGl2Context(new GlRecorder());
    const app = {
      canvas: createFakeCanvas(64, 64, gl),
      options: { canvas: { width: 64, height: 64 }, rendering: { debug: false } },
    } as unknown as Application;
    const backend = new WebGl2Backend(app);
    const texture = new DataTexture({ width: 13, height: 9, format: TextureFormat.R8 });
    const stores = vi.fn(gl.pixelStorei.bind(gl));
    const writes = vi.fn(gl.texSubImage2D.bind(gl));
    const fullWrites = vi.fn(gl.texImage2D.bind(gl));

    // Install callable mocks without narrowing the context's overloaded GL interface.
    Object.defineProperties(gl, {
      pixelStorei: { configurable: true, value: stores },
      texSubImage2D: { configurable: true, value: writes },
      texImage2D: { configurable: true, value: fullWrites },
    });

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

      // The failed upload left this backend's journal cursor unchanged.
      writes.mockClear();
      fullWrites.mockClear();
      sync(backend, texture);
      expect(writes).toHaveBeenCalledTimes(1);
      expect(writes.mock.calls[0]!.slice(2, 6)).toEqual([2, 3, 4, 2]);
      expect(writes.mock.calls[0]![8]).toBe(texture.buffer);
      expect(writes.mock.calls[0]![9]).toBe(3 * 13 + 2);
      expect(fullWrites).not.toHaveBeenCalled();
    } finally {
      texture.destroy();
      backend.destroy();
    }
  });
});
