/** World-space pose of a camera. */
export interface CameraState {
  /** Horizontal center in world units. */
  x: number;
  /** Vertical center in world units. */
  y: number;
  /** Camera angle in degrees, matching {@link View.rotation}. */
  rotation: number;
  /** Positive magnification. A value of `2` halves the visible area. */
  zoom: number;
}
