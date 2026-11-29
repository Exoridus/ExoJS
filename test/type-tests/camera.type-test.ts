import {
  type CameraBehavior,
  CameraController,
  CameraRig,
  type Cancelable,
  type Completion,
  type SequenceContext,
  type SequenceGenerator,
  Spline2D,
  Vector,
  View,
} from '@codexo/exojs';

const camera = new CameraController(new View(0, 0, 800, 600));
const destination = new CameraRig({ target: { x: 80, y: 50 } });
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
