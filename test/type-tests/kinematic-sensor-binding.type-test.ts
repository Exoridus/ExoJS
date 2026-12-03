import { type Destroyable, type PointLike, type Vector } from '@codexo/exojs';
import {
  KinematicSensorBinding,
  type KinematicSensorBindingOptions,
  type PhysicsBody,
  type SensorSegmentSource,
} from '@codexo/exojs/physics';

declare const body: PhysicsBody;

const source: SensorSegmentSource = {
  sample(start, end): void {
    start.set(10, 20);
    end.set(40, 20);
  },
};

const options: KinematicSensorBindingOptions = { body, source };
const binding = new KinematicSensorBinding(options);
const owned: Destroyable = binding;
const sampled: boolean = binding.sync({ advanceHistory: true });
binding.sync({ advanceHistory: false });
binding.resetHistory();

const endpoints: ReadonlyArray<Readonly<PointLike>> = [
  binding.previousStart,
  binding.previousEnd,
  binding.currentStart,
  binding.currentEnd,
];

// @ts-expect-error Endpoint views are readonly.
binding.previousStart.x = 4;
// @ts-expect-error Endpoint views are readonly.
binding.currentEnd.y = 4;
// @ts-expect-error Mutable Vector methods are not exposed on borrowed views.
binding.currentStart.set(0, 0);
// @ts-expect-error The history phase is a required choice.
binding.sync();
// @ts-expect-error The history phase cannot be omitted from the options.
binding.sync({});
// @ts-expect-error A truthy label is not a history choice.
binding.sync({ advanceHistory: 'pre-physics' });
// @ts-expect-error The borrowed body cannot be replaced through construction options.
options.body = body;

const asyncSource: SensorSegmentSource = {
  // @ts-expect-error Pose sampling must complete before physics, not after an await.
  async sample(start, end) {
    start.set(0, 0);
    end.set(1, 0);
  },
};

const promiseSource: SensorSegmentSource = {
  // @ts-expect-error Returning a Promise without the async keyword is also rejected.
  sample() {
    return Promise.resolve();
  },
};

const fluentSource: SensorSegmentSource = {
  sample(start: Vector, end: Vector): Vector {
    start.set(0, 0);

    return end.set(1, 0);
  },
};

export { asyncSource, binding, endpoints, fluentSource, owned, promiseSource, sampled };
