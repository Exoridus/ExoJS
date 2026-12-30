import type { Seconds } from '@codexo/exojs';
import { type ContactSolvedEvent, PhysicsWorld, type SolvedContactPoint } from '@codexo/exojs/physics/2d';

const world = new PhysicsWorld();
const subscription = world.onContactSolved.subscribe(event => {
  const snapshot: ContactSolvedEvent = event;
  const step: Seconds = event.step;
  const part: number | null = event.partA;
  const point: SolvedContactPoint | undefined = event.points[0];

  // @ts-expect-error - observed snapshots are readonly
  event.began = false;
  // @ts-expect-error - points cannot be appended to an observed snapshot
  event.points.push({});
  // @ts-expect-error - the normal is readonly
  event.normal.x = 5;

  if (point) {
    const velocity: number = point.incomingNormalVelocity;
    const impulse: number = point.accumulatedNormalImpulse;
    // @ts-expect-error - point fields are readonly
    point.accumulatedTangentImpulse = 0;
    void [velocity, impulse];
  }

  void [snapshot, step, part];
});

subscription.destroy();
world.destroy();
