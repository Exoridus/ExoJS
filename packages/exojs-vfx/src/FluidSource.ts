/** Localized injection into a {@link FluidField}. All coordinates use the field's domain. */
export interface FluidSourceOptions {
  readonly x?: number;
  readonly y?: number;
  readonly radius?: number;
  /** Density added per second for a persistent source, or once for an impulse. */
  readonly density?: number;
  /** Temperature added per second for a persistent source, or once for an impulse. */
  readonly temperature?: number;
  /** Velocity change per second for a persistent source, or once for an impulse. */
  readonly velocityX?: number;
  readonly velocityY?: number;
  readonly radialVelocity?: number;
  /** Tangential velocity change; positive values circulate clockwise in the y-down domain. */
  readonly spin?: number;
  /** Linear RGB dye carried with the injected density. */
  readonly color?: readonly [number, number, number];
  readonly enabled?: boolean;
}

/** A mutable circular source shared by a field's density, heat, dye and velocity passes. */
export class FluidSource {
  public x: number;
  public y: number;
  public radius: number;
  public density: number;
  public temperature: number;
  public velocityX: number;
  public velocityY: number;
  public radialVelocity: number;
  public spin: number;
  public color: readonly [number, number, number];
  public enabled: boolean;

  public constructor(options: FluidSourceOptions = {}) {
    this.x = options.x ?? 0;
    this.y = options.y ?? 0;
    this.radius = options.radius ?? 20;
    this.density = options.density ?? 1;
    this.temperature = options.temperature ?? 0;
    this.velocityX = options.velocityX ?? 0;
    this.velocityY = options.velocityY ?? 0;
    this.radialVelocity = options.radialVelocity ?? 0;
    this.spin = options.spin ?? 0;
    this.color = options.color ?? [1, 1, 1];
    this.enabled = options.enabled ?? true;
  }
}
