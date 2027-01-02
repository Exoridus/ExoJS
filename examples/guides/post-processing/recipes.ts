import { Color, type Scene } from '@codexo/exojs';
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
export const createPipeline = (scene: Scene, world: Container, grade: LutFilter) => {
  const sceneRt = scene.track(new RenderTexture(800, 600, { format: TextureFormat.Rgba8Srgb }));
  const bloom = scene.track(new BloomFilter({ threshold: 0.7 }));
  const pipeline = scene.track(new RenderPipeline());

  pipeline.addPass(new RenderNodePass(world, { target: sceneRt, clear: Color.black }));
  pipeline.addPass(new FilterPass(sceneRt, [bloom, grade]));

  return pipeline;
};
// #endregion guide:create-pipeline
