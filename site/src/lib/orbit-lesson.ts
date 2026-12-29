export interface OrbitSettings {
  radius: number;
  speed: number;
}

/** Describes the live orbit. The radius stays visible at rest, where the exercise compares both modes. */
export const describeOrbit = ({ radius, speed }: OrbitSettings): string =>
  `${radius ? 'Orbit' : 'Spin'} · radius ${radius} · ${speed ? `${360 / speed} s per turn` : 'paused at 0°/s'}`;
