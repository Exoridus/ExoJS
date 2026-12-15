/** Names discovered by the optional build analyzer. Numeric source indices remain available for unnamed or duplicate entries. */
export interface GltfSchema {
  readonly nodes: string;
  readonly meshes: string;
  readonly materials: string;
  readonly animations: string;
  readonly scenes: string;
  readonly morphTargets: string;
}
