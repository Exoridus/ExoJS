import type { WebGl2Backend } from '#rendering/webgl2/WebGl2Backend';
import { WebGpuBackend } from '#rendering/webgpu/WebGpuBackend';

export interface GraphicsCompilationCounts {
  readonly shaders: number;
  readonly programsOrPipelines: number;
}

/** Count native creation calls without retaining descriptors or allocating call logs. */
export const observeGraphicsCompilations = (backend: WebGl2Backend | WebGpuBackend) => {
  let shaders = 0;
  let programsOrPipelines = 0;
  let restore: () => void;

  if (backend instanceof WebGpuBackend) {
    const { device } = backend;
    const createShaderModule = device.createShaderModule;
    const createRenderPipeline = device.createRenderPipeline;
    const createRenderPipelineAsync = device.createRenderPipelineAsync;

    device.createShaderModule = descriptor => {
      shaders++;

      return createShaderModule.call(device, descriptor);
    };

    device.createRenderPipeline = descriptor => {
      programsOrPipelines++;

      return createRenderPipeline.call(device, descriptor);
    };

    device.createRenderPipelineAsync = descriptor => {
      programsOrPipelines++;

      return createRenderPipelineAsync.call(device, descriptor);
    };

    restore = () => {
      device.createShaderModule = createShaderModule;
      device.createRenderPipeline = createRenderPipeline;
      device.createRenderPipelineAsync = createRenderPipelineAsync;
    };
  } else {
    const gl = backend.context;
    const createShader = gl.createShader;
    const createProgram = gl.createProgram;

    gl.createShader = type => {
      shaders++;

      return createShader.call(gl, type);
    };

    gl.createProgram = () => {
      programsOrPipelines++;

      return createProgram.call(gl);
    };

    restore = () => {
      gl.createShader = createShader;
      gl.createProgram = createProgram;
    };
  }

  return {
    read: (): GraphicsCompilationCounts => ({ shaders, programsOrPipelines }),
    restore,
  };
};
