const MOTION_FRAME_COUNT = 24;

// Consecutive samples bracket the camera cut and the light flash transitions.
const MOTION_SAMPLES = [0, 11, 12, 15, 16, 18, 19, 23] as const;

export const lightingMotionFrames = (fullMotion: boolean): readonly number[] =>
  fullMotion ? Array.from({ length: MOTION_FRAME_COUNT }, (_, index) => index) : MOTION_SAMPLES;
