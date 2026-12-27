// The qualification harness resolves these against the selected baseline build.
declare module '#historical-spatial' {
  export * from '@codexo/exojs/spatial';
}
declare module '#historical-gpu' {
  export { gpuSpatialVisibility } from '@codexo/exojs/spatial';
}
declare module '#historical-lighting' {
  export { ScreenSpaceLighting } from '@codexo/exojs/lighting/3d';
}
declare module '#historical-clustered-lights' {
  export { enableClusteredLights } from '@codexo/exojs/lighting/3d';
}
