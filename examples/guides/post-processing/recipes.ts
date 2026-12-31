import { Color } from '@codexo/exojs';
import {
  BloomFilter,
  type Container,
  FilterPass,
  type LutFilter,
  RenderNodePass,
  RenderPipeline,
  RenderTexture,
  TextureFormat,
} from '@codexo/exojs/rendering';

// #region guide:create-pipeline
export const createPipeline = (world: Container, grade: LutFilter) => {
  const sceneRt = new RenderTexture(800, 600, { format: TextureFormat.Rgba8Srgb });
  const bloom = new BloomFilter({ threshold: 0.7 });

  const pipeline = new RenderPipeline()
    .addPass(new RenderNodePass(world, { target: sceneRt, clear: Color.black }))
    .addPass(new FilterPass(sceneRt, [bloom, grade]));

  return pipeline;
};
// #endregion guide:create-pipeline
