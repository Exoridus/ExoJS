export type Vec3 = [number, number, number];
export type Quat = [number, number, number, number];

export interface Ground {
  y: number;
  normal: Vec3;
  distance: number;
}

export type Probe = (point: Vec3) => Ground | null;

export interface Clip {
  name: string;
  seconds: number;
  extras: {
    loop?: boolean;
    speed?: number;
    heading?: number;
    contact?: [number, number];
    rootTrack?: number[][];
  };
}
