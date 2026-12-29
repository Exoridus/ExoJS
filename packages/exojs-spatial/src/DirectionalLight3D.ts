import { Vector3 } from '@codexo/exojs/math';

/** Direction points from a shaded surface toward the light. Colors are linear RGB. */
export class DirectionalLight3D {
  public readonly direction = new Vector3(0.55, 0.82, 0.45);
  public color: [number, number, number] = [1, 0.94, 0.84];
  public intensity = 1;
  public shadows = false;
  public shadowBias = 0.002;
  public shadowExtent = 16;
  /** Light-view clipping distances; lateral coverage is controlled separately by shadowExtent. */
  public shadowNear = 1;
  public shadowFar = 68;
  /** Distance from shadowTarget toward the light. The shadow volume does not follow a camera. */
  public shadowDistance = 28;
  public readonly shadowTarget = new Vector3();
}
