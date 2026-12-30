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
  // The light records end where the index list begins: texel 4096 + 2 * count. Forcing the list branch lets the
  // compiler drop the cluster loop, leaving a shader with a single loop over every record.
  let fragment = replaceOnce(
    sources.fragment,
    /uvec2\s+lightCluster\s*=\s*spatialLightCluster\([^;]*;/,
    'uvec2 lightCluster = uvec2(SPATIAL_LIGHT_LIST_MODE, (spatialLightTexel(1u).w - 4096u) / 2u);',
  );
  fragment = replaceOnce(fragment, /if\s*\(\s*lightCluster\.x\s*==\s*SPATIAL_LIGHT_LIST_MODE\s*\)/, 'if (true)');
  let gpu = replaceOnce(
    sources.gpu,
    /let\s+lightCluster\s*=\s*spatialLightCluster\([^;]*;/,
    'let lightCluster = vec2<u32>(spatialLightListMode, (spatialLightTexel(1u).w - 4096u) / 2u);',
  );
  gpu = replaceOnce(gpu, /if\s*\(\s*lightCluster\.x\s*==\s*spatialLightListMode\s*\)/, 'if (true)');

  return { vertex: sources.vertex, fragment, gpu };
};
