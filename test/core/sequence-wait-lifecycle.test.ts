import { Sequencer } from '#core/sequence/Sequencer';
import { seconds } from '#core/units';

describe('Sequencer wait lifecycle', () => {
  test('rejects an asynchronous condition instead of treating its promise as a completed condition', async () => {
    const sequencer = new Sequencer();
    const condition = (async () => false) as unknown as () => boolean;
    let continued = false;
    let cleaned = false;
    const run = sequencer.play(function* (context) {
      try {
        yield* context.waitFor(condition);
        continued = true;
      } finally {
        cleaned = true;
      }
    });
    const done = run.done;

    sequencer.update(seconds(0.1));
    sequencer.update(seconds(0.1));

    expect(await done).toEqual({
      status: 'failed',
      error: expect.objectContaining({ message: expect.stringContaining('must be synchronous') }),
    });
    expect(continued).toBe(false);
    expect(cleaned).toBe(true);
  });

  test('detaches a rejected condition promise and lets the sequence recover by awaiting a promise directly', async () => {
    const sequencer = new Sequencer();
    const condition = (async () => {
      throw new Error('condition failed asynchronously');
    }) as unknown as () => boolean;
    let caught: unknown;
    const run = sequencer.play(function* (context) {
      try {
        yield* context.waitFor(condition);
      } catch (error) {
        caught = error;
      }

      return yield* context.waitFor(Promise.resolve('loaded'));
    });

    sequencer.update(seconds(0.1));
    sequencer.update(seconds(0.1));
    await Promise.resolve();

    expect(caught).toEqual(expect.objectContaining({ message: expect.stringContaining('must be synchronous') }));
    expect(run.status).toBe('running');

    sequencer.update(seconds(0.1));
    expect(run.result).toBe('loaded');
  });
});
