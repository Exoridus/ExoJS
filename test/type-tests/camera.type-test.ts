import { type Cancelable, type Completion, type SequenceContext, type SequenceGenerator, Time } from '@codexo/exojs';
import { Spline2D, Vector } from '@codexo/exojs/math';
import {
  CameraAutoFrame,
  type CameraBehavior,
  CameraBounds,
  CameraController,
  CameraDamping,
  CameraRig,
  View,
} from '@codexo/exojs/rendering';

const camera = new CameraController(new View(0, 0, 800, 600));
const destination = new CameraRig({
  target: { x: 80, y: 50 },
  behaviors: [new CameraAutoFrame(), new CameraDamping(Time.seconds(0.2)), new CameraBounds({ x: 0, y: 0, width: 800, height: 600 })],
});
const path = Spline2D.linear([camera.baseState, { x: 80, y: 50 }]);
const transition: Completion & Cancelable = camera.setRig(destination, { duration: 1, path });

const sample: Vector = path.positionAtDistance(20, new Vector());

const sequence = function* (context: SequenceContext): SequenceGenerator {
  yield* context.waitFor(transition, { cancelOnExit: true });
};

const invalidBehavior: CameraBehavior = {
  phase: 'motion',
  // @ts-expect-error - a camera behavior cannot keep mutating a frame in a continuation.
  create: () => async () => {},
};

export { invalidBehavior, sample, sequence };
