import {
  type BackendRenderPass,
  DataTexture,
  type RenderBatch,
  type RenderingContext,
  type RenderPipeline,
  type RenderTarget,
  type TextureFormat,
} from '@codexo/exojs/rendering';
import type { RenderBackend } from '@codexo/exojs/rendering/sdk';

/** Execute the registered pass and inspect what would reach the renderer, without a GPU. */
export const captureLightingPass = (pipeline: RenderPipeline, label: 'accumulate' | 'composite' | 'normals') => {
  const pass = [...pipeline].find(entry => entry.label === `lighting:${label}`);

  if (!pass) {
    throw new Error(`Missing lighting pass: ${label}`);
  }

  const batches: RenderBatch[] = [];
  const output: { target: RenderTarget | null; batches: RenderBatch[] } = { target: null, batches };
  const backend = {
    execute(child: BackendRenderPass): void {
      child.execute(backend as unknown as RenderBackend);
    },
    passCoordinator: {
      withChildPass({ target }: { target: RenderTarget | null }, draw: () => void): void {
        output.target = target;
        draw();
      },
    },
  };

  if (pass.enabled) {
    pass.execute({
      backend,
      drawBatch(batch: RenderBatch): void {
        batches.push(batch);
      },
    } as unknown as RenderingContext);
  }

  return output;
};

/** Read the CPU atlas actually bound to the local or directional light shader. */
export const shadowAtlas = <F extends TextureFormat.Rgba32F | TextureFormat.R32F>(pipeline: RenderPipeline, format: F): DataTexture<F> => {
  for (const batch of captureLightingPass(pipeline, 'accumulate').batches) {
    const texture = batch.material?.textures['u_shadow'];

    if (texture instanceof DataTexture && texture.format === format) {
      return texture as DataTexture<F>;
    }
  }

  throw new Error(`No CPU shadow atlas bound for format ${format}`);
};
