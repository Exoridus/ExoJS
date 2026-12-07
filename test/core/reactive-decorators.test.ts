import { batch } from '#core/batch';
import { bound } from '#core/bound';
import { computed } from '#core/computed';
import { Observable } from '#core/Observable';
import { observable } from '#core/observableDecorator';

describe('standard reactive decorators', () => {
  test('supports inherited and private accessors without sharing instance caches', () => {
    class Base {
      @observable accessor count = 1;

      @computed
      public get doubled(): number {
        return this.count * 2;
      }
    }

    class Child extends Base {
      @observable accessor #extra = 3;

      @computed
      public get total(): number {
        return this.doubled + this.#extra;
      }

      public add(): void {
        this.#extra++;
      }
    }

    const first = new Child();
    const second = new Child();
    expect([first.total, second.total]).toEqual([5, 5]);
    first.add();
    first.count = 2;
    expect([first.total, second.total]).toEqual([8, 5]);
  });

  test('rejects invalid runtime targets even when called without static typing', () => {
    expect(() => Reflect.apply(observable, undefined, [undefined, { kind: 'field', name: 'value' }])).toThrow(TypeError);
    expect(() => Reflect.apply(computed, undefined, [() => 1, { kind: 'method', name: 'method' }])).toThrow(TypeError);
    expect(() => Reflect.apply(bound, undefined, [() => 1, { kind: 'method', name: 'method', static: true }])).toThrow(TypeError);
    expect(() => Reflect.apply(batch, undefined, [() => 1, { kind: 'getter', name: 'value' }])).toThrow(TypeError);
  });

  test('batch decorators retain writes and receiver when a method fails', () => {
    const source = new Observable(0);
    const seen: number[] = [];
    source.subscribe(value => seen.push(value));

    class Model {
      public amount = 2;

      @batch
      public update(): void {
        source.value += this.amount;
        source.value += this.amount;

        throw new Error('method');
      }
    }

    expect(() => new Model().update()).toThrow('method');
    expect(source.value).toBe(4);
    expect(seen).toEqual([4]);
  });

  test('tracks accessor properties per instance and through ordinary getters', () => {
    class Player {
      @observable accessor health = 100;
      @observable accessor maximum = 100;
      public calls = 0;

      @computed
      public get ratio(): number {
        this.calls++;

        return this.maximum > 0 ? this.health / this.maximum : 0;
      }

      public get ordinary(): number {
        return this.health * 2;
      }
    }

    const first = new Player();
    const second = new Player();
    const ordinary = computed(() => first.ordinary);

    expect([first.ratio, first.ratio, second.ratio]).toEqual([1, 1, 1]);
    expect([first.calls, second.calls]).toEqual([1, 1]);
    first.health -= 25;
    expect([first.health, first.ratio, ordinary.value, second.ratio]).toEqual([75, 0.75, 150, 1]);
    expect(Object.keys(first)).not.toContain('health');
    expect({ ...first }).not.toHaveProperty('health');
  });

  test('binds most-derived overrides once and composes batches in both decorator orders', () => {
    const source = new Observable(0);
    const seen: number[] = [];
    source.subscribe(value => seen.push(value));

    class Base {
      public amount = 2;

      @bound
      @batch
      public change(delta: number): number {
        source.value += this.amount;
        source.value += delta;

        return source.value;
      }
    }

    class Child extends Base {
      @batch
      @bound
      public override change(delta: number): number {
        source.value += this.amount * 2;
        source.value += delta;

        return source.value;
      }
    }

    const base = new Base();
    const child = new Child();
    const callback = child.change;
    expect(callback).toBe(child.change);
    expect(base.change).not.toBe(child.change);
    expect(callback(3)).toBe(7);
    expect(seen).toEqual([7]);
    const plain = base.change;
    expect(plain(1)).toBe(10);
    expect(seen).toEqual([7, 10]);
  });
});
