// Sequencer contracts: result inference through yield* waits, start, all and
// race, the waitFor overloads, and what a sequence may yield.

import {
  type Completion,
  type CompletionOutcome,
  type Seconds,
  type Sequence,
  type SequenceBranch,
  type SequenceBranchResult,
  type SequenceContext,
  type SequenceGenerator,
  SequenceHandle,
  Sequencer,
  Signal,
} from '@codexo/exojs';
import { type AnimationPlayback, type Tween, type TweenRun } from '@codexo/exojs/animation';
import { type CameraTransition } from '@codexo/exojs/rendering';

type Equal<A, B> = (<G>() => G extends A ? 1 : 2) extends <G>() => G extends B ? 1 : 2 ? true : false;
declare function assertType<T extends true>(): T;

// Existing consumers may normalize the original public two-case union.
const normalizeLegacyBranch = (branch: SequenceBranch): Sequence<unknown> => {
  if (branch instanceof SequenceHandle) {
    return context => context.waitFor(branch);
  }

  return branch;
};

// Preserve callers forwarding a generic legacy branch list, not just literals.
const joinLegacy = <B extends readonly SequenceBranch[]>(context: SequenceContext, branches: B) => context.all(branches);
const raceLegacy = <B extends readonly SequenceBranch[]>(context: SequenceContext, branches: B) => context.race(branches);

const pan = function* (context: SequenceContext): SequenceGenerator<number> {
  yield* context.wait(1);

  return 1;
};

const roar: Sequence<string> = function* (context) {
  yield* context.wait(0.5);

  return 'roar';
};

const confirm = new Signal<[button: string, repeat: boolean]>();
declare const completion: Completion<boolean>;
declare const promise: PromiseLike<string>;
declare const camera: CameraTransition;
declare const attack: AnimationPlayback;
declare const fade: TweenRun;
declare const tween: Tween<{ x: number }>;
declare const callablePromise: PromiseLike<string> & (() => boolean);
declare const sequenceOrOperation: Sequence<number> | Completion<string>;
declare const possiblyCallableOperation: Completion<number> | (Completion<string> & (() => void));

const operations = [completion, camera] as const satisfies ReadonlyArray<Completion<unknown>>;
const callable = Object.assign(roar, { outcome: { status: 'completed', value: 7 } as const });
const callableOperation = Object.assign(() => 123, { outcome: { status: 'completed', value: 'ready' } as const });

class Completed {
  public static readonly outcome = { status: 'completed', value: 1 } as const;
}

assertType<Equal<SequenceBranchResult<typeof callable>, string>>();
assertType<Equal<SequenceBranchResult<typeof callableOperation>, never>>();
assertType<Equal<SequenceBranchResult<typeof Completed>, never>>();
assertType<Equal<SequenceBranchResult<Completion<number> | Completion<string>>, number | string>>();

const sequencer = new Sequencer();

const run = sequencer.play(function* (context) {
  const panned = yield* pan(context);
  assertType<Equal<typeof panned, number>>();

  const shake = context.start(roar);
  assertType<Equal<typeof shake, SequenceHandle<string>>>();

  const both = yield* context.all([pan, shake]);
  assertType<Equal<typeof both, [number, string]>>();

  const normalized = normalizeLegacyBranch(shake);
  assertType<Equal<typeof normalized, Sequence<unknown>>>();

  const joinedLegacy = yield* joinLegacy(context, [pan, shake] as const);
  assertType<Equal<typeof joinedLegacy, [number, string]>>();

  const racedLegacy = yield* raceLegacy(context, [pan, shake] as const);
  assertType<Equal<typeof racedLegacy, number | string>>();

  const mixed = yield* context.all([pan, shake, completion, c => c.waitFor(promise), c => c.waitFor(confirm)]);
  assertType<Equal<typeof mixed, [number, string, boolean, string, [button: string, repeat: boolean]]>>();

  const operationResults = yield* context.all(operations);
  assertType<Equal<typeof operationResults, [boolean, void]>>();

  const unionResults = yield* context.all([sequenceOrOperation]);
  assertType<Equal<typeof unionResults, [number | string]>>();

  const operationWinner = yield* context.race([pan, shake, completion, c => c.waitFor(promise)]);
  assertType<Equal<typeof operationWinner, number | string | boolean>>();

  const nativeResults = yield* context.all([camera, attack, fade]);
  assertType<Equal<typeof nativeResults, [void, void, void]>>();

  const callableResult = yield* context.race([callable]);
  assertType<Equal<typeof callableResult, string>>();

  // @ts-expect-error - promises are observed through an explicit waitFor branch.
  yield* context.all([promise]);

  // @ts-expect-error - a plain value is not a sequence or native operation.
  yield* context.all([1]);

  // @ts-expect-error - a function branch must return a sequence generator.
  yield* context.race([() => true]);

  // @ts-expect-error - signals are observed through a waitFor sequence branch.
  yield* context.all([confirm]);

  // @ts-expect-error - callable completions must be adapted; direct functions are sequences.
  yield* context.all([callableOperation]);

  // @ts-expect-error - a callable thenable that returns no generator is not a sequence branch.
  yield* context.race([callablePromise]);

  // @ts-expect-error - a union cannot hide a callable non-sequence operation.
  yield* context.all([possiblyCallableOperation]);

  // @ts-expect-error - a completion-shaped class is construct-only, not a sequence function.
  yield* context.all([Completed]);

  const first = yield* context.race([pan, roar, c => c.waitFor(confirm)]);
  assertType<Equal<typeof first, number | string | [button: string, repeat: boolean]>>();

  const args = yield* context.waitFor(confirm);
  assertType<Equal<typeof args, [button: string, repeat: boolean]>>();

  const value = yield* context.waitFor(Promise.resolve(7));
  assertType<Equal<typeof value, number>>();

  const joined = yield* context.waitFor(shake);
  assertType<Equal<typeof joined, string>>();

  const settled = yield* context.waitFor(completion);
  assertType<Equal<typeof settled, boolean>>();

  yield* context.waitFor(tween.start());
  yield* context.waitFor(tween.start(), { cancelOnExit: true });

  // @ts-expect-error - ownership requires an explicit cancellation capability.
  yield* context.waitFor(completion, { cancelOnExit: true });

  const delta = yield* context.nextFrame();
  assertType<Equal<typeof delta, Seconds>>();

  // @ts-expect-error - a condition returns a boolean.
  yield* context.waitFor(() => 'yes');

  return panned;
});
assertType<Equal<typeof run, SequenceHandle<number>>>();

// @ts-expect-error - waits are delegated with yield*, never yielded as values.
sequencer.play(function* () {
  yield 5;
});

const outcome: Promise<CompletionOutcome<number>> = run.done;

export { outcome, run };
