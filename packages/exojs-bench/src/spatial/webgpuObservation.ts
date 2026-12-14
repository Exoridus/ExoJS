import type { Observation } from './types';

export const requestTimestampFeature = (): (() => void) => {
  const request = GPUAdapter.prototype.requestDevice;

  GPUAdapter.prototype.requestDevice = function (descriptor = {}) {
    const features = new Set(descriptor.requiredFeatures);

    if (this.features.has('timestamp-query')) {
      features.add('timestamp-query');
    }

    return request.call(this, { ...descriptor, requiredFeatures: [...features] });
  };

  return () => {
    GPUAdapter.prototype.requestDevice = request;
  };
};

export const observeWebGpu = (device: GPUDevice, observation: Observation, fail: (error: unknown) => void) => {
  if (!device.features.has('timestamp-query')) {
    return null;
  }

  const queryCount = 64;
  const bytes = queryCount * 8;
  const slots = Array.from({ length: 8 }, () => ({
    queries: device.createQuerySet({ type: 'timestamp', count: queryCount }),
    resolve: device.createBuffer({ size: bytes, usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC }),
    read: device.createBuffer({ size: bytes, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ }),
    pending: null as Promise<void> | null,
  }));
  type Slot = (typeof slots)[number];
  let active: { slot: Slot; frame: number; kinds: Array<'render' | 'compute'>; overflow: boolean } | null = null;

  const timestamps = (kind: 'render' | 'compute') => {
    if (!active) {
      return;
    }

    const offset = active.kinds.length * 2;

    if (offset >= queryCount) {
      active.overflow = true;

      return;
    }

    active.kinds.push(kind);

    return { querySet: active.slot.queries, beginningOfPassWriteIndex: offset, endOfPassWriteIndex: offset + 1 };
  };

  const renderPass = GPUCommandEncoder.prototype.beginRenderPass;
  const computePass = GPUCommandEncoder.prototype.beginComputePass;

  GPUCommandEncoder.prototype.beginRenderPass = function (descriptor) {
    const writes = descriptor.timestampWrites === undefined ? timestamps('render') : undefined;

    if (active && descriptor.timestampWrites !== undefined) {
      active.overflow = true;
    }

    return renderPass.call(this, writes ? { ...descriptor, timestampWrites: writes } : descriptor);
  };

  GPUCommandEncoder.prototype.beginComputePass = function (descriptor = {}) {
    const writes = descriptor.timestampWrites === undefined ? timestamps('compute') : undefined;

    if (active && descriptor.timestampWrites !== undefined) {
      active.overflow = true;
    }

    return computePass.call(this, writes ? { ...descriptor, timestampWrites: writes } : descriptor);
  };

  observation.gpuStatus = 'available';

  return {
    begin: (frame: number): boolean => {
      const slot = slots.find(entry => entry.pending === null);
      active = slot ? { slot, frame, kinds: [], overflow: false } : null;

      return active !== null;
    },
    end: (): void => {
      const current = active;
      active = null;

      if (!current || current.overflow || current.kinds.length === 0) {
        return;
      }

      const { slot, frame, kinds } = current;
      const used = kinds.length * 2;
      const encoder = device.createCommandEncoder();
      encoder.resolveQuerySet(slot.queries, 0, used, slot.resolve, 0);
      encoder.copyBufferToBuffer(slot.resolve, 0, slot.read, 0, used * 8);
      device.queue.submit([encoder.finish()]);
      slot.pending = slot.read
        .mapAsync(GPUMapMode.READ)
        .then(() => {
          let renderMs = 0;
          let computeMs = 0;
          const values = new BigUint64Array(slot.read.getMappedRange());

          try {
            for (const [index, kind] of kinds.entries()) {
              const start = values[index * 2]!;
              const end = values[index * 2 + 1]!;

              if (start === 0n || end < start) {
                return;
              }

              const ms = Number(end - start) / 1e6;

              if (kind === 'render') {
                renderMs += ms;
              } else {
                computeMs += ms;
              }
            }

            observation.gpuSamples.push({ frame, ms: renderMs + computeMs, renderMs, computeMs });
          } finally {
            slot.read.unmap();
          }
        }, fail)
        .finally(() => {
          slot.pending = null;
        });
    },
    poll: () => undefined,
    close: async (): Promise<void> => {
      GPUCommandEncoder.prototype.beginRenderPass = renderPass;
      GPUCommandEncoder.prototype.beginComputePass = computePass;
      await Promise.all(slots.map(slot => slot.pending));
      observation.gpuSamples.sort((a, b) => a.frame - b.frame);

      for (const slot of slots) {
        slot.queries.destroy();
        slot.resolve.destroy();
        slot.read.destroy();
      }
    },
  };
};

export const observeWebGpuUploads = (device: GPUDevice) => {
  let bufferBytes = 0;
  let calls = 0;
  let draws = 0;
  let dispatches = 0;
  const queue = device.queue;
  const writeBuffer = queue.writeBuffer;

  queue.writeBuffer = function (buffer, destinationOffset, data, sourceOffset, size) {
    const elementBytes = 'BYTES_PER_ELEMENT' in data ? Number(data.BYTES_PER_ELEMENT) : 1;
    bufferBytes += size === undefined ? data.byteLength - (sourceOffset ?? 0) * elementBytes : size * elementBytes;
    calls++;
    Reflect.apply(writeBuffer, this, [buffer, destinationOffset, data, sourceOffset, size]);
  };

  let textureBytes = 0;
  let textureCalls = 0;
  let uncountedTextureCalls = 0;

  const countTexture = (texture: GPUTexture, size: GPUExtent3DDict | Iterable<number>): void => {
    textureCalls++;

    if (!/^(?:rgba|bgra)8unorm(?:-srgb)?$/.test(texture.format)) {
      uncountedTextureCalls++;

      return;
    }

    if ('width' in size) {
      const { width, height = 1, depthOrArrayLayers = 1 } = size;
      textureBytes += width * height * depthOrArrayLayers * 4;
    } else {
      const [width = 1, height = 1, depth = 1] = size;
      textureBytes += width * height * depth * 4;
    }
  };

  const writeTexture = queue.writeTexture;

  queue.writeTexture = function (destination, data, layout, size) {
    countTexture(destination.texture, size);
    Reflect.apply(writeTexture, this, [destination, data, layout, size]);
  };

  const copyExternal = queue.copyExternalImageToTexture;

  queue.copyExternalImageToTexture = function (source, destination, size) {
    countTexture(destination.texture, size);
    copyExternal.call(this, source, destination, size);
  };

  for (const method of ['draw', 'drawIndexed', 'drawIndirect', 'drawIndexedIndirect'] as const) {
    const original = GPURenderPassEncoder.prototype[method];
    Object.defineProperty(GPURenderPassEncoder.prototype, method, {
      configurable: true,
      writable: true,
      value(this: GPURenderPassEncoder, ...args: unknown[]) {
        draws++;

        return Reflect.apply(original, this, args);
      },
    });
  }

  for (const method of ['dispatchWorkgroups', 'dispatchWorkgroupsIndirect'] as const) {
    const original = GPUComputePassEncoder.prototype[method];
    Object.defineProperty(GPUComputePassEncoder.prototype, method, {
      configurable: true,
      writable: true,
      value(this: GPUComputePassEncoder, ...args: unknown[]) {
        dispatches++;

        return Reflect.apply(original, this, args);
      },
    });
  }

  return {
    reset: () => {
      bufferBytes = calls = draws = dispatches = textureBytes = textureCalls = uncountedTextureCalls = 0;
    },
    sample: (frame: number) => ({ frame, bufferBytes, calls, draws, dispatches, textureBytes, textureCalls, uncountedTextureCalls }),
  };
};
