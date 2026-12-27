export type Vec3 = [number, number, number];
export type Quat = [number, number, number, number];

export const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));
export const mix = (a: number, b: number, t: number) => a + (b - a) * t;

export const smooth = (low: number, high: number, value: number) => {
  const t = clamp((value - low) / (high - low), 0, 1);

  return t * t * (3 - 2 * t);
};

/** Frame rate independent approach. `rate` is the share of the gap closed per second, as an exponent. */
export const ease = (a: number, b: number, rate: number, seconds: number) => a + (b - a) * (1 - Math.exp(-rate * seconds));
export const wrap = (angle: number) => angle - Math.PI * 2 * Math.round(angle / (Math.PI * 2));

export const V = {
  add: (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]],
  sub: (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]],
  mul: (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s],
  dot: (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2],
  cross: (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]],
  len: (a: Vec3) => Math.hypot(a[0], a[1], a[2]),
  unit: (a: Vec3): Vec3 => {
    const length = Math.hypot(a[0], a[1], a[2]) || 1;

    return [a[0] / length, a[1] / length, a[2] / length];
  },
  mix: (a: Vec3, b: Vec3, t: number): Vec3 => [mix(a[0], b[0], t), mix(a[1], b[1], t), mix(a[2], b[2], t)],
};

export const Q = {
  mul: (a: Quat, b: Quat): Quat => [
    a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
    a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
    a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
    a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
  ],
  inv: (a: Quat): Quat => [-a[0], -a[1], -a[2], a[3]],
  axis: (v: Vec3, angle: number): Quat => {
    const s = Math.sin(angle / 2);

    return [v[0] * s, v[1] * s, v[2] * s, Math.cos(angle / 2)];
  },
  unit: (q: Quat): Quat => {
    const length = Math.hypot(...q) || 1;

    return [q[0] / length, q[1] / length, q[2] / length, q[3] / length];
  },
  /** Shortest turn between two unit vectors. */
  between: (a: Vec3, b: Vec3): Quat => {
    const c = V.cross(a, b);
    const w = 1 + V.dot(a, b);

    if (w < 1e-6) {
      return Q.axis(V.unit(V.cross(a, Math.abs(a[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0])), Math.PI);
    }

    return Q.unit([c[0], c[1], c[2], w]);
  },
  mix: (a: Quat, b: Quat, t: number): Quat => {
    const side = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3] < 0 ? -1 : 1;

    return Q.unit([mix(a[0], b[0] * side, t), mix(a[1], b[1] * side, t), mix(a[2], b[2] * side, t), mix(a[3], b[3] * side, t)]);
  },
};

/** One channel from sRGB to linear light. */
const channel = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const encode = (v: number) => (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055);
export const toLinear = (hex: string): Vec3 => [
  channel(parseInt(hex.slice(1, 3), 16) / 255),
  channel(parseInt(hex.slice(3, 5), 16) / 255),
  channel(parseInt(hex.slice(5, 7), 16) / 255),
];
export const toHex = (rgb: Vec3) =>
  `#${rgb
    .map(v =>
      Math.round(encode(clamp(v, 0, 1)) * 255)
        .toString(16)
        .padStart(2, '0'),
    )
    .join('')}`;
