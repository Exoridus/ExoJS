import type { PbrEnvironmentOptions, PbrEnvironmentSource } from './PbrEnvironment';
import { minimumPbrRoughness, radicalInverse } from './pbrMath';

type Vector = [number, number, number];

export interface BakedPbrEnvironment {
  readonly irradiance: Float32Array;
  readonly specular: Float32Array;
  readonly irradianceSize: number;
  readonly specularSize: number;
  readonly levels: number;
  readonly sampleCount: number;
  readonly brdfSize: number;
}

export const bakePbrEnvironment = (source: PbrEnvironmentSource, options: PbrEnvironmentOptions): BakedPbrEnvironment => {
  validateSource(source);
  const irradianceSize = sizeOption(options.irradianceSize ?? 16, 'irradianceSize', 128);
  const specularSize = sizeOption(options.specularSize ?? 64, 'specularSize', 1024);
  const brdfSize = sizeOption(options.brdfSize ?? 64, 'brdfSize', 256);
  const sampleCount = options.sampleCount ?? 256;

  if (!Number.isInteger(sampleCount) || sampleCount < 1 || sampleCount > 16384) {
    throw new RangeError('Environment sampleCount must be an integer in [1, 16384].');
  }

  const levels = Math.log2(specularSize) + 1;
  const irradiance = new Float32Array(irradianceSize * irradianceSize * 8);
  const specular = new Float32Array(specularSize * 2 * (specularSize * 2 - 1) * 4);
  const sample: Vector = [0, 0, 0];
  const normal: Vector = [0, 0, 0];
  const tangent: Vector = [0, 0, 0];
  const bitangent: Vector = [0, 0, 0];
  const direction: Vector = [0, 0, 0];

  const convolve = (target: Float32Array, height: number, rowOffset: number, rowWidth: number, roughness: number | null): void => {
    const width = height * 2;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        equirectangularDirection((x + 0.5) / width, (y + 0.5) / height, normal);
        makeBasis(normal, tangent, bitangent);
        const offset = ((y + rowOffset) * rowWidth + x) * 4;

        if (roughness === 0) {
          sampleEnvironment(source, normal, sample);
          target[offset] = sample[0];
          target[offset + 1] = sample[1];
          target[offset + 2] = sample[2];
          target[offset + 3] = 1;

          continue;
        }

        const alphaSquared = Math.max(minimumPbrRoughness, roughness ?? 1) ** 4;
        let red = 0;
        let green = 0;
        let blue = 0;
        let totalWeight = 0;

        for (let index = 0; index < sampleCount; index++) {
          const phi = (2 * Math.PI * index) / sampleCount;
          const xi = radicalInverse(index);
          const cosine = roughness === null ? Math.sqrt(1 - xi) : Math.sqrt((1 - xi) / (1 + (alphaSquared - 1) * xi));
          const sine = Math.sqrt(Math.max(0, 1 - cosine * cosine));
          let localX = Math.cos(phi) * sine;
          let localY = Math.sin(phi) * sine;
          let localZ = cosine;

          if (roughness !== null) {
            // Reflect V=N about a GGX-distributed microfacet half vector.
            localX *= 2 * cosine;
            localY *= 2 * cosine;
            localZ = 2 * cosine * cosine - 1;
          }

          if (localZ <= 0) {
            continue;
          }

          direction[0] = tangent[0] * localX + bitangent[0] * localY + normal[0] * localZ;
          direction[1] = tangent[1] * localX + bitangent[1] * localY + normal[1] * localZ;
          direction[2] = tangent[2] * localX + bitangent[2] * localY + normal[2] * localZ;

          sampleEnvironment(source, direction, sample);
          const weight = roughness === null ? 1 : localZ;
          red += sample[0] * weight;
          green += sample[1] * weight;
          blue += sample[2] * weight;
          totalWeight += weight;
        }

        const normalization = (roughness === null ? Math.PI : 1) / Math.max(totalWeight, 1e-12);
        target[offset] = red * normalization;
        target[offset + 1] = green * normalization;
        target[offset + 2] = blue * normalization;
        target[offset + 3] = 1;
      }
    }
  };

  convolve(irradiance, irradianceSize, 0, irradianceSize * 2, null);

  for (let level = 0; level < levels; level++) {
    const height = specularSize >> level;
    const roughness = levels === 1 ? 0 : level / (levels - 1);
    convolve(specular, height, 2 * (specularSize - height), specularSize * 2, roughness);
  }

  if (!irradiance.every(Number.isFinite) || !specular.every(Number.isFinite)) {
    throw new RangeError('Environment convolution exceeds finite GPU floats.');
  }

  return { irradiance, specular, irradianceSize, specularSize, levels, sampleCount, brdfSize };
};

export const equirectangularDirection = (u: number, v: number, out: Vector): void => {
  const longitude = (u - 0.5) * 2 * Math.PI;
  const latitude = v * Math.PI;
  const sine = Math.sin(latitude);
  out[0] = Math.cos(longitude) * sine;
  out[1] = Math.cos(latitude);
  out[2] = Math.sin(longitude) * sine;
};

export const sampleEnvironment = (source: PbrEnvironmentSource, direction: readonly [number, number, number], out: Vector): void => {
  const u = Math.atan2(direction[2], direction[0]) / (2 * Math.PI) + 0.5;
  const v = Math.acos(Math.max(-1, Math.min(1, direction[1]))) / Math.PI;
  const x = u * source.width - 0.5;
  const y = v * source.height - 0.5;
  const firstX = Math.floor(x);
  const firstY = Math.floor(y);
  const fx = x - firstX;
  const fy = y - firstY;
  const x0 = (firstX + source.width) % source.width;
  const x1 = (x0 + 1) % source.width;
  const y0 = Math.max(0, Math.min(source.height - 1, firstY));
  const y1 = Math.max(0, Math.min(source.height - 1, firstY + 1));
  const channels = source.channels ?? 3;

  for (let component = 0; component < 3; component++) {
    const top =
      (source.data[(y0 * source.width + x0) * channels + component] ?? 0) * (1 - fx) +
      (source.data[(y0 * source.width + x1) * channels + component] ?? 0) * fx;
    const bottom =
      (source.data[(y1 * source.width + x0) * channels + component] ?? 0) * (1 - fx) +
      (source.data[(y1 * source.width + x1) * channels + component] ?? 0) * fx;
    out[component] = top * (1 - fy) + bottom * fy;
  }
};

const makeBasis = (normal: Vector, tangent: Vector, bitangent: Vector): void => {
  if (Math.abs(normal[2]) < 0.999) {
    const inverse = 1 / Math.hypot(normal[0], normal[1]);
    tangent[0] = -normal[1] * inverse;
    tangent[1] = normal[0] * inverse;
    tangent[2] = 0;
  } else {
    const inverse = 1 / Math.hypot(normal[1], normal[2]);
    tangent[0] = 0;
    tangent[1] = -normal[2] * inverse;
    tangent[2] = normal[1] * inverse;
  }

  bitangent[0] = normal[1] * tangent[2] - normal[2] * tangent[1];
  bitangent[1] = normal[2] * tangent[0] - normal[0] * tangent[2];
  bitangent[2] = normal[0] * tangent[1] - normal[1] * tangent[0];
};

const sizeOption = (size: number, label: string, maximum: number): number => {
  if (!Number.isInteger(size) || size < 1 || size > maximum || (size & (size - 1)) !== 0) {
    throw new RangeError(`Environment ${label} must be a power of two in [1, ${maximum}].`);
  }

  return size;
};

const validateSource = (source: PbrEnvironmentSource): void => {
  const channels = source.channels ?? 3;

  if (
    !Number.isInteger(source.width) ||
    source.width < 1 ||
    !Number.isInteger(source.height) ||
    source.height < 1 ||
    ![3, 4].includes(channels) ||
    !(source.data instanceof Float32Array) ||
    source.data.length !== source.width * source.height * channels
  ) {
    throw new RangeError(
      'An environment requires an equirectangular Float32Array with matching positive dimensions and three or four channels.',
    );
  }

  for (let index = 0; index < source.data.length; index += channels) {
    for (let component = 0; component < 3; component++) {
      const value = source.data[index + component] ?? Number.NaN;

      if (!Number.isFinite(value) || value < 0) {
        throw new RangeError('Environment RGB radiance must be finite, nonnegative linear values.');
      }
    }
  }
};
