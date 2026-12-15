/** Compact, dimension-specific wire layout: 16 scalar columns, 64 bytes per spatial particle. */
export const particleWords3D = 16;
export const particleCommandWords3D = 20;
export const particleHeaderWords3D = 32;

export const hashParticle3D = (value: number): number => {
  let bits = value >>> 0;
  bits = Math.imul(bits ^ (bits >>> 16), 0x7feb352d);
  bits = Math.imul(bits ^ (bits >>> 15), 0x846ca68b);

  return (bits ^ (bits >>> 16)) >>> 0;
};

export const randomParticle3D = (value: number): number => (hashParticle3D(value) >>> 8) / 16777216;

export const packParticleColor3D = (rgb: number, opacity: number): number =>
  ((Math.round(opacity * 255) << 24) | ((rgb & 255) << 16) | (rgb & 0xff00) | ((rgb >>> 16) & 255)) >>> 0;

export const finiteParticle3D = (value: number, name: string, minimum = -1e20, maximum = 1e20): number => {
  if (!Number.isFinite(value) || value < minimum || value > maximum) {
    throw new RangeError(`${name} must be finite and in [${minimum}, ${maximum}].`);
  }

  return value;
};

export const integerParticle3D = (value: number, name: string, minimum: number, maximum: number): number => {
  finiteParticle3D(value, name, minimum, maximum);

  if (!Number.isInteger(value)) {
    throw new RangeError(`${name} must be an integer.`);
  }

  return value;
};
