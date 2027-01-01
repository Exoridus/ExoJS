import type { Point } from './relevance.ts';
import type { Pilot } from './world.ts';

export const routes = [
  [
    { x: 255, y: 198 },
    { x: 710, y: 345 },
  ],
  [
    { x: 790, y: 182 },
    { x: 375, y: 365 },
  ],
  [
    { x: 465, y: 220 },
    { x: 565, y: 315 },
  ],
] as const;

export const radius = 44;

/** The same 20 Hz speed limit drives target prediction and the authority. */
export function sail(p: Point, target: Point, steps = 1): Point {
  const x = Math.max(60, Math.min(940, target.x)) - p.x;
  const y = Math.max(80, Math.min(445, target.y)) - p.y;
  const distance = Math.hypot(x, y);
  const fraction = distance ? Math.min(1, (steps * 8) / distance) : 0;
  return { x: p.x + x * fraction, y: p.y + y * fraction };
}

export interface Mission {
  stage: number;
  lead: string;
  hold: number;
  lit: boolean[];
}

export class Rescue {
  stage = 0;
  private hold = 0;
  private pair = '';

  restart(key: string, crew: Pilot[]) {
    if (this.stage !== routes.length || key !== crew[0]?.key) return false;
    this.stage = this.hold = 0;
    this.pair = '';
    return true;
  }

  advance(crew: Pilot[]): Mission {
    const lead = crew[0]?.key ?? '';
    const route = routes[this.stage];
    const inside = (p: Pilot, point: Point) => Math.hypot(p.x - point.x, p.y - point.y) <= radius;
    const a = route && crew[0] && inside(crew[0], route[0]);
    const b = route && crew.find(p => p.key !== lead && inside(p, route[1]));
    const pair = a && b ? lead + b.key : '';
    this.hold = pair ? (pair === this.pair ? this.hold + 1 : 1) : 0;
    this.pair = pair;
    if (this.hold === 40) {
      this.stage++;
      this.hold = 0;
      return { stage: this.stage, hold: 0, lead, lit: [false, false] };
    }
    return { stage: this.stage, hold: this.hold, lead, lit: [!!a, !!b] };
  }
}
