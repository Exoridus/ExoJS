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

/** Default split-sum lookup dimensions, shared by environments and materials without one. */
export const defaultPbrBrdfSize = 64;
export const defaultPbrBrdfSamples = 256;

let defaultLookup: Float32Array | null = null;

/**
 * Split-sum lookup over `(NdotV, roughness)` texel centers: red and green are the scale and bias of
 * {@link integratePbrBrdf}, blue is the cosine-weighted average of the single-scattering energy a white
 * conductor misses at that roughness, integrated over the same interpolation the shaders sample.
 */
export const createPbrBrdfLookup = (size: number, sampleCount: number): Float32Array => {
  const data = new Float32Array(size * size * 4);

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const [scale, bias] = integratePbrBrdf((x + 0.5) / size, (y + 0.5) / size, sampleCount);
      const offset = (y * size + x) * 4;
      data[offset] = scale;
      data[offset + 1] = bias;
      data[offset + 3] = 1;
    }

    const steps = size * 16;
    let missing = 0;

    for (let step = 0; step < steps; step++) {
      const normalView = (step + 0.5) / steps;
      const [scale, bias] = lookupRow(data, size, y, normalView);
      missing += (2 * normalView * (1 - scale - bias)) / steps;
    }

    for (let x = 0; x < size; x++) {
      data[(y * size + x) * 4 + 2] = missing;
    }
  }

  return data;
};

/** Bilinear lookup with edge clamping, matching the shaders' `pbrBilinear` without wrapping. */
export const samplePbrBrdfLookup = (data: Float32Array, size: number, normalView: number, roughness: number): [number, number, number] => {
  const y = Math.min(Math.max(roughness, 0), 1) * size - 0.5;
  const y0 = Math.floor(y);
  const weight = y - y0;
  const a = lookupRow(data, size, Math.min(Math.max(y0, 0), size - 1), normalView);
  const b = lookupRow(data, size, Math.min(Math.max(y0 + 1, 0), size - 1), normalView);

  return [a[0] + (b[0] - a[0]) * weight, a[1] + (b[1] - a[1]) * weight, a[2] + (b[2] - a[2]) * weight];
};

const lookupRow = (data: Float32Array, size: number, row: number, normalView: number): [number, number, number] => {
  const x = Math.min(Math.max(normalView, 0), 1) * size - 0.5;
  const x0 = Math.floor(x);
  const weight = x - x0;
  const a = (row * size + Math.min(Math.max(x0, 0), size - 1)) * 4;
  const b = (row * size + Math.min(Math.max(x0 + 1, 0), size - 1)) * 4;

  const mix = (channel: number): number => {
    const first = data[a + channel] ?? 0;

    return first + ((data[b + channel] ?? 0) - first) * weight;
  };

  return [mix(0), mix(1), mix(2)];
};

/** Single-scattering directional albedo of a white conductor, read from the default lookup. */
export const pbrSpecularAlbedo = (normalView: number, roughness: number): number => {
  defaultLookup ??= createPbrBrdfLookup(defaultPbrBrdfSize, defaultPbrBrdfSamples);
  const [scale, bias] = samplePbrBrdfLookup(defaultLookup, defaultPbrBrdfSize, normalView, Math.max(roughness, minimumPbrRoughness));

  return scale + bias;
};

/**
 * Reciprocal multiple-scattering specular lobe (Kulla and Conty) restoring the energy the single-scattering
 * microfacet lobe loses at high roughness. Returns the BRDF value per unit Fresnel-weighted reflectance.
 */
const multipleScattering = (normalView: number, normalLight: number, roughness: number, reflectance: number): number => {
  defaultLookup ??= createPbrBrdfLookup(defaultPbrBrdfSize, defaultPbrBrdfSamples);
  const r = Math.max(roughness, minimumPbrRoughness);
  const missing = Math.max(samplePbrBrdfLookup(defaultLookup, defaultPbrBrdfSize, normalView, r)[2], 1e-4);
  const averageFresnel = reflectance + (1 - reflectance) / 21;
  const fresnel = (averageFresnel * averageFresnel * (1 - missing)) / (1 - averageFresnel * missing);
  const lobe =
    (Math.max(1 - pbrSpecularAlbedo(normalView, r), 0) * Math.max(1 - pbrSpecularAlbedo(normalLight, r), 0)) / (Math.PI * missing);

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
