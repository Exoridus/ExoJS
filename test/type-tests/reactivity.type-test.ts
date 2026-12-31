import { batch, bound, computed, createState, ReactiveEffect, observable, type ReadonlyObservable } from '@codexo/exojs';

class Model {
  @observable accessor count = 1;

  @computed
  public get doubled(): number {
    return this.count * 2;
  }

  @bound
  @batch
  public increment(by: number): number {
    this.count += by;

    return this.count;
  }
}

const model = new Model();
export const numericProperty: number = model.count;
export const numericGetter: number = model.doubled;
export const memo: ReadonlyObservable<number> = computed(() => model.count);
export const result: number = model.increment(2);
// @ts-expect-error ordinary numeric state has no public wrapper
void model.count.value;
// @ts-expect-error computed getters stay read-only
model.doubled = 3;
// @ts-expect-error computed readers are synchronous
computed(async () => model.count);

const [callback, setCallback] = createState((input: number) => input + 1);
export const callbackResult: number = callback()(2);
setCallback(() => (input: number) => input * 2);
// @ts-expect-error a function argument to the setter must be an updater returning the new function
setCallback((input: number) => input * 2);
const [count, setCount] = createState(1);
setCount(2);
setCount(previous => previous + 1);
export const countValue: number = count();
// @ts-expect-error updater result must match the cell
setCount(() => 'wrong');
// @ts-expect-error effects cannot be async
new ReactiveEffect(async () => {
  void model.count;
});
// @ts-expect-error effect cleanups cannot be async either
new ReactiveEffect(() => async () => {});

class InvalidDecorators {
  // @ts-expect-error fields are not auto-accessors
  @observable count = 1;

  // @ts-expect-error static state is outside the instance decorator contract
  @observable static accessor shared = 1;

  // @ts-expect-error computed decorates getters, not methods with arguments
  @computed
  public calculate(value: number): number {
    return value;
  }

  // @ts-expect-error static methods cannot be instance-bound
  @bound
  public static method(): void {}

  // @ts-expect-error a batch method must remain synchronous
  @batch
  public async update(): Promise<void> {}
}

export const invalidTypeFixture = InvalidDecorators;
