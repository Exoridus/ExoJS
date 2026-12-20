export const minimumPbrRoughness = 0.045;
export type PbrVector = readonly [number, number, number];

export const srgbToLinear = (value: number): number => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);

export const ggxDistribution = (normalHalf: number, alpha: number): number => {
  const alphaSquared = alpha * alpha;
  const denominator = normalHalf * normalHalf * (alphaSquared - 1) + 1;

  return alphaSquared / (Math.PI * denominator * denominator);
};

export const smithVisibility = (normalView: number, normalLight: number, alpha: number): number => {
  const alphaSquared = alpha * alpha;
  const viewMask = normalLight * Math.sqrt(normalView * normalView * (1 - alphaSquared) + alphaSquared);
  const lightMask = normalView * Math.sqrt(normalLight * normalLight * (1 - alphaSquared) + alphaSquared);

  return 0.5 / Math.max(viewMask + lightMask, 1e-12);
};

/** Polynomial fit of the single-scattering GGX directional albedo; within 5% of {@link integratePbrBrdf}. */
const albedoCoefficients = [
  0.9925359, -0.8138384, 2.917484, -2.737124, 0.7632344, 0.1555343, -0.6032058, -2.893775, 2.059524, 0.003201073, 2.0254, -1.542725,
  -0.1981641, 0.2042054, -0.03472134,
] as const;

/** Directional albedo of the single-scattering specular lobe for a white conductor. */
export const pbrSpecularAlbedo = (normalView: number, roughness: number): number => {
  const c = albedoCoefficients;
  const t = Math.sqrt(Math.min(Math.max(normalView, 0.05), 1));
  const r = Math.min(Math.max(roughness, minimumPbrRoughness), 1);
  const p0 = c[0] + r * (c[1] + r * (c[2] + r * (c[3] + r * c[4])));
  const p1 = c[5] + r * (c[6] + r * (c[7] + r * c[8]));
  const p2 = c[9] + r * (c[10] + r * c[11]);
  const p3 = c[12] + r * c[13];

  return Math.min(Math.max(p0 + t * (p1 + t * (p2 + t * (p3 + t * c[14]))), 0), 1);
};

/** Cosine-weighted hemispherical average of {@link pbrSpecularAlbedo}, integrated from the same polynomial. */
export const pbrSpecularAlbedoAverage = (roughness: number): number => {
  const c = albedoCoefficients;
  const r = Math.min(Math.max(roughness, minimumPbrRoughness), 1);

  return (
    c[0] +
    r * (c[1] + r * (c[2] + r * (c[3] + r * c[4]))) +
    0.8 * (c[5] + r * (c[6] + r * (c[7] + r * c[8]))) +
    (2 / 3) * (c[9] + r * (c[10] + r * c[11])) +
    (4 / 7) * (c[12] + r * c[13]) +
    0.5 * c[14]
  );
};

/**
 * Reciprocal multiple-scattering specular lobe (Kulla and Conty) restoring the energy the single-scattering
 * microfacet lobe loses at high roughness. Returns the BRDF value per unit Fresnel-weighted reflectance.
 */
const multipleScattering = (normalView: number, normalLight: number, roughness: number, reflectance: number): number => {
  const average = pbrSpecularAlbedoAverage(roughness);
  const averageFresnel = reflectance + (1 - reflectance) / 21;
  const fresnel = (averageFresnel * averageFresnel * average) / (1 - averageFresnel * (1 - average));
  const lobe =
    ((1 - pbrSpecularAlbedo(normalView, roughness)) * (1 - pbrSpecularAlbedo(normalLight, roughness))) /
    (Math.PI * Math.max(1 - average, 1e-3));

  return lobe * fresnel;
};

/** The unweighted BRDF; callers multiply by incident radiance and max(N dot L, 0). */
export const evaluatePbrBrdf = (
  baseColor: PbrVector,
  metallic: number,
  roughness: number,
  normal: PbrVector,
  view: PbrVector,
  light: PbrVector,
): [number, number, number] => {
  const normalView = dot(normal, view);
  const normalLight = dot(normal, light);

  if (normalView <= 0 || normalLight <= 0) {
    return [0, 0, 0];
  }

  const hx = view[0] + light[0];
  const hy = view[1] + light[1];
  const hz = view[2] + light[2];
  const length = Math.hypot(hx, hy, hz);

  if (length === 0) {
    return [0, 0, 0];
  }

  const normalHalf = Math.max(0, (normal[0] * hx + normal[1] * hy + normal[2] * hz) / length);
  const viewHalf = Math.max(0, Math.min(1, (view[0] * hx + view[1] * hy + view[2] * hz) / length));
  const alpha = Math.max(minimumPbrRoughness, roughness) ** 2;
  const visibility = smithVisibility(normalView, normalLight, alpha);
  const distribution = ggxDistribution(normalHalf, alpha);
  const grazing = (1 - viewHalf) ** 5;

  return baseColor.map(component => {
    const reflectance = 0.04 * (1 - metallic) + component * metallic;
    const fresnel = reflectance + (1 - reflectance) * grazing;

    const viewTransmission = (1 - reflectance) * (1 - (1 - normalView) ** 5);
    const lightTransmission = (1 - reflectance) * (1 - (1 - normalLight) ** 5);

    return (
      (viewTransmission * lightTransmission * (1 - metallic) * component) / Math.PI +
      fresnel * visibility * distribution +
      multipleScattering(normalView, normalLight, roughness, reflectance)
    );
  }) as [number, number, number];
};

/** Deterministic base-two radical inverse used by the environment convolution. */
export const radicalInverse = (index: number): number => {
  let value = index;
  let inverse = 0;
  let fraction = 0.5;

  while (value > 0) {
    inverse += (value & 1) * fraction;
    value = Math.floor(value / 2);
    fraction *= 0.5;
  }

  return inverse;
};

/** Split-sum coefficients for the same correlated Smith/GGX response used by both shaders. */
export const integratePbrBrdf = (normalView: number, roughness: number, sampleCount: number): [number, number] => {
  const nv = Math.max(normalView, 1e-4);
  const vx = Math.sqrt(Math.max(0, 1 - nv * nv));
  const alpha = Math.max(minimumPbrRoughness, roughness) ** 2;
  const alphaSquared = alpha * alpha;
  let scale = 0;
  let bias = 0;

  for (let index = 0; index < sampleCount; index++) {
    const phi = (2 * Math.PI * index) / sampleCount;
    const xi = radicalInverse(index);
    const hz = Math.sqrt((1 - xi) / (1 + (alphaSquared - 1) * xi));
    const sine = Math.sqrt(Math.max(0, 1 - hz * hz));
    const hx = Math.cos(phi) * sine;
    const viewHalf = Math.max(0, vx * hx + nv * hz);
    const normalLight = 2 * viewHalf * hz - nv;

    if (normalLight > 0) {
      const visibility = smithVisibility(nv, normalLight, alpha);
      const weight = (4 * visibility * normalLight * viewHalf) / Math.max(hz, 1e-8);
      const fresnel = (1 - viewHalf) ** 5;
      scale += weight * (1 - fresnel);
      bias += weight * fresnel;
    }
  }

  return [scale / sampleCount, bias / sampleCount];
};

const dot = (left: PbrVector, right: PbrVector): number => left[0] * right[0] + left[1] * right[1] + left[2] * right[2];
