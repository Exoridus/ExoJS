export const scenarios = [
  'sparse100',
  'active500',
  'active1000',
  'stack',
  'dense',
  'mixed',
  'convex',
  'compound',
  'sleep10000',
  'awake200',
  'queries',
  'mesh',
  'heightfield',
  'sweeps',
  'ccd',
  'chain',
  'churn',
  'platform',
  'sync',
] as const;
export type Scenario = (typeof scenarios)[number];
export type Kind = 'dynamic' | 'kinematic' | 'static';
export type Shape = 'ball' | 'box' | 'capsule' | 'floor' | 'convex' | 'compound' | 'shot' | 'slab' | 'link';
export interface Body {
  /** World center, vertical half extent, linear speed and sleeping state. Read outside timing. */
  read(): {
    x: number;
    y: number;
    z: number;
    extent: number;
    speed: number;
    sleeping: boolean;
    arm?: { x: number; y: number; z: number } | undefined;
  };
  launch?(): void;
  target(x: number): void;
  remove(): void;
}
export interface Simulation {
  add(type: Kind, shape: Shape, x: number, y: number, z: number, vx: number, sleep: boolean): Body;
  step(): void;
  ray(x: number, z: number): number;
  mesh?(vertices: Float32Array, indices: Uint32Array): void;
  heightfield?(size: number, heights: Float32Array): void;
  createSweep?(): (x: number, z: number) => number;
  sync?(): void;
  syncError?(): number;
  phases?(): Record<string, number>;
  destroy(): void;
}
export type Factory = (gravity: number, profile: boolean) => Promise<Simulation>;
export const launchSpeed = 90;
export const armLength = 0.7;
// Rotated local vector (0, armLength, 0), used only during inspection.
export const upperArm = (shape: Shape, x: number, y: number, z: number, w: number) =>
  shape === 'link'
    ? {
        x: armLength * 2 * (x * y - w * z),
        y: armLength * (1 - 2 * (x * x + z * z)),
        z: armLength * 2 * (y * z + w * x),
      }
    : undefined;
export const dt = 1 / 60;

// Regular pentagonal prism, height 1 m and circumradius 0.5 m.
// Keep vertex ordering and dimensions identical for all four builders.
const footprint = Array.from({ length: 5 }, (_, i) => ({
  x: 0.5 * Math.cos((i * 2 * Math.PI) / 5),
  z: 0.5 * Math.sin((i * 2 * Math.PI) / 5),
}));
export const prismPoints = () => [-0.5, 0.5].flatMap(y => footprint.map(({ x, z }) => ({ x, y, z })));
export const footHalfWidth = 0.175;
export const footOffset = 0.5 - footHalfWidth;

/** Vertical support. Two equal side boxes share the outer support of their bounding cube. */
export const extent = (shape: Shape, x: number, y: number, z: number, w: number): number => {
  const yy = Math.abs(1 - 2 * (x * x + z * z));

  if (shape === 'capsule') {
    return 0.25 * (1 + yy);
  }

  if (shape === 'shot') {
    return 0.1;
  }

  if (shape === 'ball' || shape === 'link') {
    return 0.5;
  }

  const yx = 2 * (x * y + z * w);
  const yz = 2 * (y * z - x * w);

  if (shape === 'convex') {
    // The pentagonal cross-section is not centrally symmetric. Project the
    // lower support directly in the direction of gravity.
    let lower = 0;

    for (const point of footprint) {
      lower = Math.max(lower, -(yx * point.x + yz * point.z));
    }

    return 0.5 * yy + lower;
  }

  return 0.5 * (Math.abs(yx) + yy + Math.abs(yz));
};
