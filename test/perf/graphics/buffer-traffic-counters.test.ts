import { graphicsBufferSourceBytes, graphicsBufferTrafficDelta, observeGraphicsBufferTraffic } from './bufferTrafficCounters';

const glFixture = () => ({
  createBuffer: vi.fn(function (this: unknown) {
    return this;
  }),
  bufferData: vi.fn(function (this: unknown, _target: unknown, _source: unknown, _usage: unknown, _offset?: unknown, _length?: unknown) {
    return this;
  }),
  bufferSubData: vi.fn(function (
    this: unknown,
    _target: unknown,
    _destination: unknown,
    _source: unknown,
    _offset?: unknown,
    _length?: unknown,
  ) {
    return this;
  }),
});

describe('Graphics API buffer traffic byte ranges', () => {
  test('uses the supplied subview and typed-array element units', () => {
    const source = new Uint16Array(new ArrayBuffer(64), 8, 12);

    expect(graphicsBufferSourceBytes(source)).toBe(24);
    expect(graphicsBufferSourceBytes(source, 3)).toBe(18);
    expect(graphicsBufferSourceBytes(source, 3, 5)).toBe(10);
    expect(graphicsBufferSourceBytes(source, 12)).toBe(0);
    expect(graphicsBufferSourceBytes(new Float64Array(8), 2, 3)).toBe(24);
    expect(graphicsBufferSourceBytes(new BigUint64Array(8), 2, 3)).toBe(24);
  });

  test('uses bytes for ArrayBuffer, SharedArrayBuffer and DataView', () => {
    expect(graphicsBufferSourceBytes(new ArrayBuffer(32), 4, 8)).toBe(8);
    expect(graphicsBufferSourceBytes(new SharedArrayBuffer(32), 4)).toBe(28);
    expect(graphicsBufferSourceBytes(new DataView(new ArrayBuffer(64), 16, 20), 4)).toBe(16);
  });

  test('distinguishes explicit zero GPU size from zero GL length', () => {
    const source = new Uint32Array(10);

    expect(graphicsBufferSourceBytes(source, 3, 0)).toBe(0);
    expect(graphicsBufferSourceBytes(source, 3, 0, true)).toBe(28);
    expect(graphicsBufferSourceBytes(source, 3, undefined, true)).toBe(28);
  });

  test.each([-1, 0.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1, '1', null, false])(
    'does not coerce an unsupported offset %s',
    offset => {
      expect(graphicsBufferSourceBytes(new Uint32Array(8), offset)).toBeNull();
    },
  );

  test('rejects invalid ranges without clamping or invoking user conversions/getters', () => {
    const valueOf = vi.fn(() => 1);
    const byteLength = vi.fn(() => 16);
    const opaque = {
      valueOf,
      get byteLength() {
        return byteLength();
      },
    };

    expect(graphicsBufferSourceBytes(new Uint32Array(8), opaque)).toBeNull();
    expect(graphicsBufferSourceBytes(opaque)).toBeNull();
    expect(graphicsBufferSourceBytes(null)).toBeNull();
    expect(graphicsBufferSourceBytes(new Uint16Array(8), 9)).toBeNull();
    expect(graphicsBufferSourceBytes(new Uint16Array(8), 7, 2)).toBeNull();
    expect(valueOf).not.toHaveBeenCalled();
    expect(byteLength).not.toHaveBeenCalled();
  });

  test('ignores shadowed typed-array metadata that the native APIs do not read', () => {
    const source = new Uint16Array(8);
    const getter = vi.fn(() => 1000);
    Object.defineProperty(source, 'byteLength', { get: getter });
    Object.defineProperty(source, 'BYTES_PER_ELEMENT', { get: getter });

    expect(graphicsBufferSourceBytes(source, 2, 3)).toBe(6);
    expect(getter).not.toHaveBeenCalled();
  });
});

describe('Graphics API buffer traffic observers', () => {
  test('counts GL source payload separately from storage requests and object calls', () => {
    const gl = glFixture();
    const observer = observeGraphicsBufferTraffic({ backend: 'webgl2', context: gl });

    try {
      gl.createBuffer();
      gl.bufferData(1, 1024, 2);
      gl.bufferData(1, new Uint16Array(8), 2);
      gl.bufferData(1, new Uint32Array(10), 2, 2, 3);
      gl.bufferSubData(1, 4, new Uint16Array(8), 2, 0);

      expect(observer.read()).toEqual({
        sourceWriteCalls: 3,
        sourceWriteBytes: 40,
        objectCreateCalls: 1,
        storageRequestCalls: 3,
        storageRequestedBytes: 1052,
        mappedAtCreationCalls: null,
        mappedAtCreationRequestedBytes: null,
      });
      expect(observer.availability().mappedAtCreation).toBe('not available in WebGL2');
    } finally {
      observer.restore();
    }
  });

  test('preserves GL 3/4/5-argument overload arity, arguments, receivers, and return values', () => {
    const gl = glFixture();
    const data = gl.bufferData;
    const subData = gl.bufferSubData;
    const observer = observeGraphicsBufferTraffic({ backend: 'webgl2', context: gl });
    const source = new Uint16Array(10);
    const receiver = {};

    try {
      expect(gl.bufferData.call(receiver, 1, source, 2)).toBe(receiver);
      gl.bufferData(1, source, 2, 3);
      gl.bufferData(1, source, 2, 3, 0);
      gl.bufferSubData(1, 0, source);
      gl.bufferSubData(1, 0, source, 3);
      gl.bufferSubData(1, 0, source, 3, 0);

      expect(data.mock.calls).toEqual([
        [1, source, 2],
        [1, source, 2, 3],
        [1, source, 2, 3, 0],
      ]);
      expect(subData.mock.calls).toEqual([
        [1, 0, source],
        [1, 0, source, 3],
        [1, 0, source, 3, 0],
      ]);
      expect(data.mock.contexts[0]).toBe(receiver);
    } finally {
      observer.restore();
    }
  });

  test('counts GPU writeBuffer in elements and mapped capacity separately from writes', () => {
    const queue = { writeBuffer: vi.fn() };
    const writeBuffer = queue.writeBuffer;
    const device = {
      createBuffer: vi.fn((descriptor: { size: number; mappedAtCreation?: boolean; usage: number }) => ({
        size: descriptor.size,
        mapState: descriptor.mappedAtCreation === true ? 'mapped' : 'unmapped',
      })),
    };
    const observer = observeGraphicsBufferTraffic({ backend: 'webgpu', device, queue });
    const buffer = {};
    const source = new Uint32Array(new ArrayBuffer(128), 16, 12);

    try {
      queue.writeBuffer(buffer, 0, source, 2, 3);
      queue.writeBuffer(buffer, 0, source, 2, 0);
      queue.writeBuffer(buffer, 0, new DataView(new ArrayBuffer(32), 4, 16), 4);
      device.createBuffer({ size: 1024, usage: 1, mappedAtCreation: true });
      device.createBuffer({ size: 128, usage: 1 });

      expect(observer.read()).toEqual({
        sourceWriteCalls: 3,
        sourceWriteBytes: 24,
        objectCreateCalls: 2,
        storageRequestCalls: 2,
        storageRequestedBytes: 1152,
        mappedAtCreationCalls: 1,
        mappedAtCreationRequestedBytes: 1024,
      });
      expect(writeBuffer.mock.calls.map(call => call.length)).toEqual([5, 5, 4]);
    } finally {
      observer.restore();
    }
  });

  test('preserves own descriptors and removes shadows of inherited methods', () => {
    const prototype = glFixture();
    const gl = Object.create(prototype) as ReturnType<typeof glFixture>;
    Object.defineProperty(gl, 'bufferData', { value: prototype.bufferData, configurable: true, writable: false, enumerable: false });
    const descriptor = Object.getOwnPropertyDescriptor(gl, 'bufferData');
    const observer = observeGraphicsBufferTraffic({ backend: 'webgl2', context: gl });

    expect(Object.hasOwn(gl, 'createBuffer')).toBe(true);
    observer.restore();
    observer.restore();

    expect(Object.getOwnPropertyDescriptor(gl, 'bufferData')).toEqual(descriptor);
    expect(Object.hasOwn(gl, 'createBuffer')).toBe(false);
    expect(Object.hasOwn(gl, 'bufferSubData')).toBe(false);
  });

  test('rolls back earlier patches when a later installation fails', () => {
    const target = glFixture();
    const original = target.createBuffer;
    const context = new Proxy(target, {
      defineProperty(object, name, descriptor) {
        if (name === 'bufferSubData') {
          throw new Error('injected install failure');
        }

        return Reflect.defineProperty(object, name, descriptor);
      },
    });
    const observer = observeGraphicsBufferTraffic({ backend: 'webgl2', context });

    expect(target.createBuffer).toBe(original);
    expect(Object.values(observer.read()).every(value => value === null)).toBe(true);
    expect(observer.availability().sourceWrites).toContain('unavailable');
    observer.restore();
  });

  test('does not clobber a later method replacement while restoring its other patches', () => {
    const gl = glFixture();
    const data = gl.bufferData;
    const subData = gl.bufferSubData;
    const observer = observeGraphicsBufferTraffic({ backend: 'webgl2', context: gl });
    const later = vi.fn();
    gl.createBuffer = later;
    observer.restore();

    expect(gl.createBuffer).toBe(later);
    expect(gl.bufferData).toBe(data);
    expect(gl.bufferSubData).toBe(subData);
  });

  test('restores every method after the original API throws', () => {
    const gl = glFixture();
    gl.bufferData.mockImplementation(() => {
      throw new Error('native failure');
    });
    const original = { ...gl };
    const observer = observeGraphicsBufferTraffic({ backend: 'webgl2', context: gl });

    try {
      expect(() => gl.bufferData(1, new Uint8Array(4), 2)).toThrow('native failure');
    } finally {
      observer.restore();
    }

    expect(gl).toEqual(original);
  });

  test.each(['gl-create', 'gl-data', 'gl-subdata', 'gpu-create', 'gpu-write'])(
    'does not count or change availability when %s throws synchronously',
    name => {
      const failure = new Error('original exception identity');
      const fail = vi.fn(() => {
        throw failure;
      });
      const gl = glFixture();
      const device = { createBuffer: fail };
      const queue = { writeBuffer: fail };
      const method = name === 'gl-create' ? 'createBuffer' : name === 'gl-data' ? 'bufferData' : 'bufferSubData';

      if (name.startsWith('gl-')) {
        gl[method].mockImplementation(fail);
      }

      const observer = observeGraphicsBufferTraffic(
        name.startsWith('gl-') ? { backend: 'webgl2', context: gl } : { backend: 'webgpu', device, queue },
      );
      const before = observer.read();
      const availability = observer.availability();
      let caught: unknown;

      try {
        try {
          if (name.startsWith('gl-')) {
            Reflect.apply(gl[method], gl, name === 'gl-create' ? [] : [1, null, null]);
          } else if (name === 'gpu-create') {
            Reflect.apply(device.createBuffer, device, [{ size: 32 }]);
          } else {
            Reflect.apply(queue.writeBuffer, queue, [{}, 0, null]);
          }
        } catch (error) {
          caught = error;
        }

        expect(caught).toBe(failure);
        expect(observer.read()).toEqual(before);
        expect(observer.availability()).toEqual(availability);
      } finally {
        observer.restore();
      }
    },
  );

  test('keeps unsupported, invalid, and coercion-sensitive metrics null instead of guessing', () => {
    const gl = glFixture();
    const original = gl.bufferData;
    const observer = observeGraphicsBufferTraffic({ backend: 'webgl2', context: gl });
    const valueOf = vi.fn(() => 8);
    const size = { valueOf };

    try {
      gl.bufferData(1, size, 2);
      gl.bufferSubData(1, 0, null);
      expect(original.mock.calls[0]).toEqual([1, size, 2]);
      expect(valueOf).not.toHaveBeenCalled();
      expect(observer.read().sourceWriteBytes).toBeNull();
      expect(observer.read().storageRequestedBytes).toBeNull();
      expect(observer.availability().sourceWrites).not.toBeNull();
      expect(observer.read().objectCreateCalls).toBe(0);
    } finally {
      observer.restore();
    }
  });

  test('does not read coercion-sensitive GPU descriptor getters twice', () => {
    const size = vi.fn(() => 32);
    const device = { createBuffer: vi.fn((descriptor: { size: number }) => ({ size: descriptor.size, mapState: 'unmapped' })) };
    const queue = { writeBuffer: vi.fn() };
    const observer = observeGraphicsBufferTraffic({ backend: 'webgpu', device, queue });

    try {
      expect(
        device.createBuffer({
          get size() {
            return size();
          },
        }),
      ).toEqual({ size: 32, mapState: 'unmapped' });
      expect(size).toHaveBeenCalledTimes(1);
      expect(observer.read().storageRequestedBytes).toBe(32);
      expect(observer.read().objectCreateCalls).toBe(1);
    } finally {
      observer.restore();
    }
  });

  test('leaves descriptor value conversion to the original API', () => {
    const valueOf = vi.fn(() => 32);
    const descriptor = { size: { valueOf }, mappedAtCreation: true };
    const device = { createBuffer: vi.fn((value: typeof descriptor) => ({ size: Number(value.size), mapState: 'mapped' })) };
    const queue = { writeBuffer: vi.fn() };
    const observer = observeGraphicsBufferTraffic({ backend: 'webgpu', device, queue });

    try {
      expect(device.createBuffer(descriptor)).toEqual({ size: 32, mapState: 'mapped' });
      expect(valueOf).toHaveBeenCalledTimes(1);
      expect(observer.read().sourceWriteBytes).toBe(0);
      expect(observer.read().objectCreateCalls).toBe(1);
      expect(observer.read().storageRequestedBytes).toBe(32);
      expect(observer.read().mappedAtCreationRequestedBytes).toBe(32);
    } finally {
      observer.restore();
    }
  });

  test('does not pre-read a Proxy descriptor or change what the native call receives', () => {
    let sizeReads = 0;
    const descriptor = new Proxy(
      { size: 32 },
      {
        get(target, name, receiver) {
          return name === 'size' ? (++sizeReads === 1 ? 32 : 64) : Reflect.get(target, name, receiver);
        },
      },
    );
    const device = { createBuffer: vi.fn((value: typeof descriptor) => ({ size: value.size, mapState: 'unmapped' })) };
    const queue = { writeBuffer: vi.fn() };
    const observer = observeGraphicsBufferTraffic({ backend: 'webgpu', device, queue });

    try {
      expect(device.createBuffer(descriptor).size).toBe(32);
      expect(sizeReads).toBe(1);
      expect(observer.read().storageRequestedBytes).toBe(32);
    } finally {
      observer.restore();
    }
  });

  test('preserves zero/extra creation arguments and the original receiver', () => {
    const gl = glFixture();
    const glCreate = gl.createBuffer;
    const device = {
      createBuffer: vi.fn(function (this: unknown, _descriptor?: unknown) {
        return { size: 0, mapState: 'unmapped', receiver: this };
      }),
    };
    const gpuCreate = device.createBuffer;
    const queue = { writeBuffer: vi.fn() };
    const glObserver = observeGraphicsBufferTraffic({ backend: 'webgl2', context: gl });
    const gpuObserver = observeGraphicsBufferTraffic({ backend: 'webgpu', device, queue });
    const receiver = {};
    const descriptor = { size: 0 };

    try {
      expect(Reflect.apply(gl.createBuffer, receiver, ['extra'])).toBe(receiver);
      expect(Reflect.apply(device.createBuffer, receiver, []).receiver).toBe(receiver);
      Reflect.apply(device.createBuffer, receiver, [descriptor, 'extra']);
      expect(glCreate.mock.calls).toEqual([['extra']]);
      expect(gpuCreate.mock.calls).toEqual([[], [descriptor, 'extra']]);
      expect(gpuCreate.mock.contexts).toEqual([receiver, receiver]);
    } finally {
      glObserver.restore();
      gpuObserver.restore();
    }
  });

  test('invalidates only capacity groups when returned buffer metadata is unavailable', () => {
    const device = { createBuffer: vi.fn((_descriptor: unknown) => ({})) };
    const queue = { writeBuffer: vi.fn() };
    const observer = observeGraphicsBufferTraffic({ backend: 'webgpu', device, queue });

    try {
      device.createBuffer({ size: 32 });
      expect(observer.read().objectCreateCalls).toBe(1);
      expect(observer.read().sourceWriteBytes).toBe(0);
      expect(observer.read().storageRequestedBytes).toBeNull();
      expect(observer.read().mappedAtCreationRequestedBytes).toBeNull();
    } finally {
      observer.restore();
    }
  });

  test('does not treat a null GL bufferData source as a zero-byte valid upload', () => {
    const gl = glFixture();
    const original = gl.bufferData;
    const observer = observeGraphicsBufferTraffic({ backend: 'webgl2', context: gl });

    try {
      gl.bufferData(1, null, 2);
      expect(original.mock.calls).toEqual([[1, null, 2]]);
      expect(observer.read().sourceWriteBytes).toBeNull();
      expect(observer.read().storageRequestedBytes).toBeNull();
    } finally {
      observer.restore();
    }
  });

  test('leaves APIs untouched during sampled allocation and preserves nullable deltas', () => {
    const gl = glFixture();
    const original = { ...gl };
    const observer = observeGraphicsBufferTraffic({ backend: 'webgl2', context: gl }, false);

    expect(gl).toEqual(original);
    expect(Object.values(observer.read()).every(value => value === null)).toBe(true);
    expect(observer.availability().sourceWrites).toBe('disabled during sampled allocation to preserve existing attribution');
    expect(graphicsBufferTrafficDelta(observer.read(), observer.read())).toEqual(observer.read());
    observer.restore();
  });

  test('reports missing APIs as unavailable rather than a zero count', () => {
    const observer = observeGraphicsBufferTraffic({ backend: 'webgpu', device: {}, queue: {} });

    expect(Object.values(observer.read()).every(value => value === null)).toBe(true);
    expect(observer.availability().sourceWrites).toContain('unavailable');
    observer.restore();
  });
});
