// #region guide:landmark-reveal
import { type CameraController, CameraRig, type CameraTransition, type PointLike, Spline2D } from '@codexo/exojs';

export const revealLandmark = (camera: CameraController, end: Readonly<PointLike>): CameraTransition => {
  const { x, y } = camera.baseState;
  const control = { x: (x + end.x) / 2, y: Math.min(y, end.y) - 160 };
  const path = Spline2D.quadratic({ x, y }, control, end);
  const shot = new CameraRig({ state: { x: end.x, y: end.y } });

  return camera.setRig(shot, { duration: 1.5, path });
};
// #endregion guide:landmark-reveal
