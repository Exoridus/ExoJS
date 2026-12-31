export const channel = 'exo.inspect.1';
export const ceiling = 4096;
export const profiles = {
  clean: { latency: 0, jitter: 0, loss: 0, duplicate: 0, reorder: 0, rate: 0 },
  mobile: { latency: 85, jitter: 45, loss: 8, duplicate: 4, reorder: 8, rate: 16000 },
  burst: { latency: 155, jitter: 95, loss: 20, duplicate: 12, reorder: 18, rate: 6500 },
};
export type Profile = keyof typeof profiles;
export const commands = [
  'poll',
  'capture',
  'pick',
  'stop',
  'clean',
  'mobile',
  'burst',
  'disconnect',
  'reconnect',
  'predict',
  'interpolate',
  'snap',
  'boost',
] as const;
export type Command = (typeof commands)[number] | `node:${number}`;

export const validCommand = (data: unknown): data is Command =>
  typeof data === 'string' && data.length <= 16 && (commands.some(c => c === data) || /^node:[1-9]\d{0,7}$/.test(data));

export type Row = [id: number, parent: number, name: string, geometry: number, peer: number, triangles: number, material: number];
export type Resource = [id: number, label: string, bytes: number];
export type Pass = [label: string, cpu: number, draws: number, opaque: number, shadow: number, transparent: number, upload: number];
export interface LinkStats {
  id: number;
  tick: number;
  ack: number;
  input: number;
  pending: number;
  replay: number;
  rtt: number | null;
  queued: number;
  bytes: number;
  retries: number;
  stalls: number;
  corrections: number;
  last: [tick: number, ack: number, replayed: number, distance: number, boostSequence: number] | null;
}
export interface NetworkStats {
  profile: Profile;
  seed: number;
  mode: 'predict' | 'snap' | 'interpolate';
  connected: boolean;
  peers: LinkStats[];
  probes: [dropped: number, duplicates: number, late: number];
}
export interface Sample {
  frame: number;
  backend: 'webgl2' | 'webgpu';
  elapsed: number;
  cpu: number;
  gpu: number | null;
  gpuFrame: number | null;
  scope: string | null;
  memory: number;
  spatial: number;
  uploads: number;
  encoder: number | null;
  passes: Pass[];
  selected: number;
  position: number[];
  visible: boolean;
  picking: boolean;
  targets: Array<[name: string, width: number, height: number, active: boolean]>;
  network: NetworkStats | null;
  overhead: number;
  capture: boolean;
}
export interface Trace {
  sample: Sample;
  tree?: Row[];
  resources?: Resource[];
  truncated?: boolean;
}

/** Reserve space for the sample, including 16 passes and targets with fully escaped labels. */
export class TreeBudget {
  private remaining = 568000;

  public accept(row: Row, resource?: Resource) {
    const cost = JSON.stringify(row).length + 1 + (resource ? JSON.stringify(resource).length + 1 : 0);

    if (cost > this.remaining) {
      return false;
    }

    this.remaining -= cost;

    return true;
  }
}
