/**
 * Lifecycle state of an {@link Application}, in the same vocabulary
 * {@link SceneState} uses for a scene.
 *
 * | State | Meaning |
 * |---|---|
 * | `Stopped` | Constructed, or halted again - no frame loop, still reusable |
 * | `Loading` | {@link Application.start} is running: backend, scene navigation |
 * | `Running` | Frame loop live |
 * | `Halting` | {@link Application.stop} or {@link Application.destroy} is taking the loop down |
 * | `Destroying` | {@link Application.destroy}'s asynchronous teardown is in flight |
 * | `Destroyed` | Teardown finished - the instance is permanently unusable |
 *
 * `Destroying` and `Destroyed` are distinct because teardown is asynchronous:
 * `destroy()` returns a Promise, and everything between that call and its
 * fulfilment is `Destroying`. Both are terminal in the sense that
 * {@link Application.start} rejects from either.
 */
export enum ApplicationState {
  Loading = 'loading',
  Running = 'running',
  Halting = 'halting',
  Stopped = 'stopped',
  Destroying = 'destroying',
  Destroyed = 'destroyed',
}
