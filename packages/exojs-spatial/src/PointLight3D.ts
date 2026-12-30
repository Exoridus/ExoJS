import { Vector3, type Vector3Like } from '@codexo/exojs/math';

/** Finite-radius point light. Colors are linear RGB; falloff is quadratic to zero at radius. */
export class PointLight3D {
  public readonly position = new Vector3();
  public color: [number, number, number];
  public radius: number;
  public intensity: number;

  public constructor(options: { position?: Vector3Like; color?: [number, number, number]; radius?: number; intensity?: number } = {}) {
    this.position.copy(options.position ?? { x: 0, y: 0, z: 0 });
    this.color = options.color ?? [1, 1, 1];
    this.radius = options.radius ?? 5;
    this.intensity = options.intensity ?? 1;
  }
}
