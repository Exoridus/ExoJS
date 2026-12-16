export const scenarios = [
  'sparse100',
  'active500',
  'active1000',
  'stack',
  'dense',
  'mixed',
  'sleep10000',
  'awake200',
  'queries',
  'churn',
  'platform',
  'sync',
] as const;
export type Scenario = (typeof scenarios)[number];
export type Kind = 'dynamic' | 'kinematic' | 'static';
export type Shape = 'ball' | 'box' | 'capsule' | 'floor';
export interface Body {
  /** World center, vertical half extent, linear speed and sleeping state. Read outside timing. */
  read(): { x: number; y: number; z: number; extent: number; speed: number; sleeping: boolean };
  target(x: number): void;
  remove(): void;
}
export interface Simulation {
  add(type: Kind, shape: Shape, x: number, y: number, z: number, vx: number, sleep: boolean): Body;
  step(): void;
  ray(x: number, z: number): number;
  sync?(): void;
  syncError?(): number;
  phases?(): Record<string, number>;
  destroy(): void;
}
export type Factory = (gravity: number, profile: boolean) => Promise<Simulation>;
export const dt = 1 / 60;

/** Box support on world Y, or projected capsule segment plus radius. */
export const extent = (shape: Shape, x: number, y: number, z: number, w: number): number => {
  const yy = Math.abs(1 - 2 * (x * x + z * z));

  if (shape === 'capsule') {
    return 0.25 * (1 + yy);
  }

  if (shape === 'ball') {
    return 0.5;
  }

  return 0.5 * (Math.abs(2 * (x * y + z * w)) + yy + Math.abs(2 * (y * z - x * w)));
};
