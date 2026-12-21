/**
 * Benchmark-only reference arm for clustered point lights: the built-in lit shader evaluating every packed light
 * record per fragment, without cluster lists. It reads the same assignment texture as the clustered path, so CPU
 * build and upload costs are identical and only fragment shading differs.
 */
export interface SpatialShaderSourceSet {
  readonly vertex: string;
  readonly fragment: string;
  readonly gpu: string;
}

/** Shipped shader text has whitespace collapsed, so the patterns tolerate any spacing. */
const replaceOnce = (source: string, pattern: RegExp, replacement: string): string => {
  if (!pattern.test(source)) {
    throw new Error(`The native spatial shader no longer contains the clustered point-light loop: ${String(pattern)}`);
  }

  return source.replace(pattern, replacement);
};

/** Rewrite `createSpatialShaderSources()` output into the fixed-list reference. */
export const createFixedListShaderSources = (sources: SpatialShaderSourceSet): SpatialShaderSourceSet => {
  // The light records end where the index list begins: texel 4096 + 2 * count.
  let fragment = replaceOnce(
    sources.fragment,
    /uvec2\s+lightCluster\s*=\s*spatialLightCluster\([^;]*;/,
    'uint lightCount = (spatialLightTexel(1u).w - 4096u) / 2u;',
  );
  fragment = replaceOnce(
    fragment,
    /for\s*\(\s*uint\s+entry\s*=\s*0u\s*;\s*entry\s*<\s*lightCluster\.y\s*;\s*entry\+\+\s*\)\s*\{\s*uint\s+lightIndex\s*=\s*spatialLightIndex\(\s*lightCluster\.x\s*\+\s*entry\s*\)\s*;/,
    'for (uint lightIndex = 0u; lightIndex < lightCount; lightIndex++) {',
  );
  let gpu = replaceOnce(
    sources.gpu,
    /let\s+lightCluster\s*=\s*spatialLightCluster\([^;]*;/,
    'let lightCount = (spatialLightTexel(1u).w - 4096u) / 2u;',
  );
  gpu = replaceOnce(
    gpu,
    /for\s*\(\s*var\s+entry\s*=\s*0u\s*;\s*entry\s*<\s*lightCluster\.y\s*;\s*entry\s*=\s*entry\s*\+\s*1u\s*\)\s*\{\s*let\s+lightIndex\s*=\s*spatialLightIndex\(\s*lightCluster\.x\s*\+\s*entry\s*\)\s*;/,
    'for (var lightIndex = 0u; lightIndex < lightCount; lightIndex = lightIndex + 1u) {',
  );

  return { vertex: sources.vertex, fragment, gpu };
};
