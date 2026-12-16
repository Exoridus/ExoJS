import type { AdapterIdentity, Observation } from './types';
import type { Backend } from './workload';

export const identify = (backend: Backend, gl: WebGL2RenderingContext | null, device: GPUDevice | undefined): AdapterIdentity => {
  if (backend === 'webgpu') {
    if (!device) {
      throw new Error('No WebGPU device configured the measured canvas.');
    }

    const info = device.adapterInfo;

    return {
      backend,
      vendor: info.vendor,
      renderer: info.description,
      device: info.device,
      architecture: info.architecture,
      fallback: (info as GPUAdapterInfo & { isFallbackAdapter?: boolean }).isFallbackAdapter ?? null,
    };
  }

  if (!gl) {
    throw new Error('The measured canvas has no WebGL2 context.');
  }

  const debug = gl.getExtension('WEBGL_debug_renderer_info');

  return {
    backend,
    vendor: debug ? String(gl.getParameter(debug.UNMASKED_VENDOR_WEBGL)) : '',
    renderer: debug ? String(gl.getParameter(debug.UNMASKED_RENDERER_WEBGL)) : '',
    device: '',
    architecture: '',
    fallback: null,
  };
};

export const drain = async (gl: WebGL2RenderingContext | null, device: GPUDevice | undefined): Promise<number> => {
  const started = performance.now();

  if (device) {
    await device.queue.onSubmittedWorkDone();
  } else if (gl) {
    const fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);

    if (!fence) {
      throw new Error('WebGL2 completion fence creation failed.');
    }

    try {
      gl.flush();

      while (true) {
        const status = gl.clientWaitSync(fence, 0, 0);

        if (status === gl.ALREADY_SIGNALED || status === gl.CONDITION_SATISFIED) {
          break;
        }

        if (status === gl.WAIT_FAILED || performance.now() - started > 30_000) {
          throw new Error('WebGL2 completion fence failed or timed out.');
        }

        await new Promise<void>(resolve => {
          setTimeout(resolve, 1);
        });
      }
    } finally {
      gl.deleteSync(fence);
    }
  }

  return performance.now() - started;
};

export const observeGpu = (gl: WebGL2RenderingContext, observation: Observation) => {
  const ext = gl.getExtension('EXT_disjoint_timer_query_webgl2');

  if (!ext) {
    return null;
  }

  observation.gpuStatus = 'available';
  const pending: Array<{ query: WebGLQuery; frame: number }> = [];

  return {
    begin: (frame: number) => {
      if (observation.gpuStatus === 'disjoint' || pending.length >= 16) {
        return false;
      }

      const query = gl.createQuery();

      if (!query) {
        return false;
      }

      gl.beginQuery(ext.TIME_ELAPSED_EXT, query);
      pending.push({ query, frame });

      return true;
    },
    end: () => gl.endQuery(ext.TIME_ELAPSED_EXT),
    poll: () => {
      if (gl.getParameter(ext.GPU_DISJOINT_EXT)) {
        observation.gpuStatus = 'disjoint';
        observation.gpuSamples.length = 0;
      }

      while (pending[0] && (observation.gpuStatus === 'disjoint' || gl.getQueryParameter(pending[0].query, gl.QUERY_RESULT_AVAILABLE))) {
        const { query, frame } = pending.shift()!;

        if (observation.gpuStatus === 'available') {
          observation.gpuSamples.push({ frame, ms: Number(gl.getQueryParameter(query, gl.QUERY_RESULT)) / 1e6 });
        }

        gl.deleteQuery(query);
      }
    },
    close: () => {
      for (const { query } of pending) {
        gl.deleteQuery(query);
      }
    },
  };
};

export const observeUploads = (gl: WebGL2RenderingContext) => {
  let bufferBytes = 0;
  let calls = 0;
  let draws = 0;

  for (const method of [
    'bufferData',
    'bufferSubData',
    'drawArrays',
    'drawArraysInstanced',
    'drawElements',
    'drawElementsInstanced',
  ] as const) {
    const original = gl[method];
    Object.defineProperty(gl, method, {
      configurable: true,
      value: (...args: unknown[]) => {
        if (method === 'bufferData' || method === 'bufferSubData') {
          const source = args[method === 'bufferData' ? 1 : 2];

          if (ArrayBuffer.isView(source)) {
            const elementBytes = 'BYTES_PER_ELEMENT' in source ? Number(source.BYTES_PER_ELEMENT) : 1;
            const offset = Number(args[3] ?? 0);
            const length = Number(args[4] ?? 0);
            // bufferData has a usage argument at index 2, so the source range uses the same trailing slots.
            bufferBytes += length > 0 ? length * elementBytes : source.byteLength - offset * elementBytes;
          } else if (source instanceof ArrayBuffer) {
            bufferBytes += source.byteLength;
          }

          calls++;
        } else {
          draws++;
        }

        return Reflect.apply(original, gl, args);
      },
    });
  }

  let textureBytes = 0;
  let textureCalls = 0;
  let uncountedTextureCalls = 0;
  const channels = new Map<number, number>([
    [gl.RED, 1],
    [gl.RG, 2],
    [gl.RGB, 3],
    [gl.RGBA, 4],
    [gl.RED_INTEGER, 1],
    [gl.RG_INTEGER, 2],
    [gl.RGB_INTEGER, 3],
    [gl.RGBA_INTEGER, 4],
  ]);
  const componentBytes = new Map<number, number>([
    [gl.BYTE, 1],
    [gl.UNSIGNED_BYTE, 1],
    [gl.SHORT, 2],
    [gl.UNSIGNED_SHORT, 2],
    [gl.HALF_FLOAT, 2],
    [gl.INT, 4],
    [gl.UNSIGNED_INT, 4],
    [gl.FLOAT, 4],
  ]);

  for (const method of ['texImage2D', 'texSubImage2D'] as const) {
    const original = gl[method];
    Object.defineProperty(gl, method, {
      configurable: true,
      value: (...args: unknown[]) => {
        const image = method === 'texImage2D';
        const explicit = args.length >= 9;
        const compactSourceIndex = image ? 5 : 6;
        const sourceIndex = explicit ? 8 : compactSourceIndex;
        const source = args[sourceIndex] as { width?: number; height?: number } | null;

        if (source != null) {
          textureCalls++;
          const elementBytes = componentBytes.get(Number(args[sourceIndex - 1]));
          const components = channels.get(Number(args[sourceIndex - 2]));
          const width = Number(explicit ? args[image ? 3 : 4] : source?.width);
          const height = Number(explicit ? args[image ? 4 : 5] : source?.height);

          if (elementBytes && components && width > 0 && height > 0) {
            textureBytes += width * height * components * elementBytes;
          } else {
            uncountedTextureCalls++;
          }
        }

        return Reflect.apply(original, gl, args);
      },
    });
  }

  return {
    reset: () => {
      bufferBytes = calls = draws = textureBytes = textureCalls = uncountedTextureCalls = 0;
    },
    sample: (frame: number) => ({ frame, bufferBytes, calls, draws, textureBytes, textureCalls, uncountedTextureCalls }),
  };
};
