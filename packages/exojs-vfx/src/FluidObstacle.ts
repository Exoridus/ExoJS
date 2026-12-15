/** An analytic obstacle, specified in the same coordinates as the fluid domain. */
export interface FluidObstacleOptions {
  readonly kind?: 'circle' | 'box';
  readonly x?: number;
  readonly y?: number;
  readonly radius?: number;
  readonly width?: number;
  readonly height?: number;
  readonly velocityX?: number;
  readonly velocityY?: number;
  readonly enabled?: boolean;
}

/** A bounded analytic solid. Positions are centers; wall velocities are domain units per second. */
export class FluidObstacle {
  public kind: 'circle' | 'box';
  public x: number;
  public y: number;
  public radius: number;
  public width: number;
  public height: number;
  public velocityX: number;
  public velocityY: number;
  public enabled: boolean;

  public constructor(options: FluidObstacleOptions = {}) {
    this.kind = options.kind ?? 'circle';
    this.x = options.x ?? 0;
    this.y = options.y ?? 0;
    this.radius = options.radius ?? 20;
    this.width = options.width ?? 40;
    this.height = options.height ?? 40;
    this.velocityX = options.velocityX ?? 0;
    this.velocityY = options.velocityY ?? 0;
    this.enabled = options.enabled ?? true;
  }
}
