/** @jsxImportSource @codexo/exojs */
import { Observable } from '#core/Observable';
import { jsxFunctionProps } from '#jsx/jsxFunctionProps';
import { Container } from '#rendering/Container';
import { Button } from '#ui/Button';
import { Label } from '#ui/Label';
import { TextInput } from '#ui/TextInput';

import { useMockGlyphAtlas } from '../support/mock-glyph-atlas';

useMockGlyphAtlas();

describe('native JSX reader bindings', () => {
  test('keeps primitives as snapshots and makes an explicit reader live', () => {
    const health = new Observable(100);
    const snapshot = (<Label text={String(health.value)} />) as Label;
    const reader = vi.fn(() => `HP: ${health.value}`);
    const live = (<Label text={reader} />) as Label;

    expect(reader).toHaveBeenCalledTimes(1);
    health.value = 90;
    health.value = 80;
    health.value = 70;
    expect(reader).toHaveBeenCalledTimes(1);
    expect(live.text).toBe('HP: 70');
    expect(reader).toHaveBeenCalledTimes(2);
    expect(live.text).toBe('HP: 70');
    expect(reader).toHaveBeenCalledTimes(2);
    expect(snapshot.text).toBe('100');
    snapshot.destroy();
    live.destroy();
    expect(health.subscriberCount).toBe(0);
  });

  test('retains the initial reader and source edges across constructor changes', () => {
    const value = new Observable('before');
    const read = vi.fn(() => value.value);
    const writes: string[] = [];

    class Caption extends Container {
      private _caption: string;

      public constructor(options: { readonly caption: string }) {
        super();
        this._caption = options.caption;
        value.value = 'after';
      }

      public get caption(): string {
        return this._caption;
      }

      public set caption(next: string) {
        writes.push(next);
        this._caption = next;
      }
    }

    const caption = (<Caption caption={read} />) as Caption;

    expect(caption.caption).toBe('after');
    expect(read).toHaveBeenCalledTimes(2);
    expect(writes).toEqual(['after']);
    caption.destroy();
    expect(value.subscriberCount).toBe(0);
  });

  test('does not execute event handlers or constructor factories as value readers', () => {
    const clicked = vi.fn();
    const factory = vi.fn(() => new Container());

    class Custom extends Container {
      public readonly factory: () => Container;

      public constructor(options: { readonly factory: () => Container }) {
        super();
        this.factory = options.factory;
      }
    }

    const custom = (<Custom factory={factory} />) as Custom;
    const button = (<Button label="Run" onClick={clicked} />) as Button;

    expect(factory).not.toHaveBeenCalled();
    expect(custom.factory).toBe(factory);
    expect(clicked).not.toHaveBeenCalled();
    custom.destroy();
    button.destroy();
  });

  test('accepts function-valued data through an explicit observable', () => {
    const first = vi.fn(() => 1);
    const second = vi.fn(() => 2);
    const source = new Observable<() => number>(first);

    class Custom extends Container {
      private _callback: () => number;

      public constructor(options: { readonly callback: () => number }) {
        super();
        this._callback = options.callback;
      }

      public get callback(): () => number {
        return this._callback;
      }

      public set callback(value: () => number) {
        this._callback = value;
      }
    }

    // The explicit handle is the unambiguous representation of function data.
    const custom = (<Custom callback={source} />) as Custom;
    expect(custom.callback).toBe(first);
    expect(source.value).toBe(first);
    source.value = second;
    expect(custom.callback).toBe(second);
    expect(first).not.toHaveBeenCalled();
    expect(second).not.toHaveBeenCalled();
    custom.destroy();
  });

  test('preserves declared function-data callbacks, including native text filters and inheritance', () => {
    const filter = vi.fn((candidate: string) => candidate.length < 10);
    const input = (<TextInput value="safe" filter={filter} />) as TextInput;

    expect(input.filter).toBe(filter);
    expect(filter).not.toHaveBeenCalled();

    class Custom extends Container {
      public static readonly [jsxFunctionProps] = ['callback'] as const;
      private _callback: () => number;

      public constructor(options: { readonly callback: () => number }) {
        super();
        this._callback = options.callback;
      }

      public get callback(): () => number {
        return this._callback;
      }

      public set callback(value: () => number) {
        this._callback = value;
      }
    }

    class Derived extends Custom {}
    const callback = vi.fn(() => 4);
    const derived = (<Derived callback={callback} />) as Derived;

    expect(derived.callback).toBe(callback);
    expect(callback).not.toHaveBeenCalled();
    derived.destroy();
    input.destroy();
  });

  test('preserves declared function data on a writable constructor field', () => {
    class FactoryNode extends Container {
      public static readonly [jsxFunctionProps] = ['factory'] as const;
      public factory: () => Container;

      public constructor(options: { readonly factory: () => Container }) {
        super();
        this.factory = options.factory;
      }
    }

    const factory = vi.fn(() => new Container());
    const node = (<FactoryNode factory={factory} />) as FactoryNode;
    expect(node.factory).toBe(factory);
    expect(factory).not.toHaveBeenCalled();
    node.destroy();
  });

  test('cleans prepared observations if construction or another reader throws', () => {
    const source = new Observable('value');

    class Failure extends Container {
      public constructor(_options: { readonly caption: string }) {
        super();

        throw new Error('constructor failed');
      }

      public get caption(): string {
        return '';
      }

      public set caption(_value: string) {}
    }

    expect(() => <Failure caption={() => source.value} />).toThrow('constructor failed');
    expect(source.subscriberCount).toBe(0);
    expect(() => <Label text={(() => Promise.resolve('bad')) as unknown as () => string} />).toThrow(/synchronous/);
  });

  test('tracks synchronous branches, ordinary getters, and helper calls', () => {
    const branch = new Observable(true);
    const left = new Observable(1);
    const right = new Observable(10);
    const model = {
      get title(): string {
        return `value ${this.read()}`;
      },
      read(): number {
        return branch.value ? left.value : right.value;
      },
    };
    const reader = vi.fn(() => model.title);
    const label = (<Label text={reader} />) as Label;

    expect(label.text).toBe('value 1');
    branch.value = false;
    expect(label.text).toBe('value 10');
    const count = reader.mock.calls.length;

    left.value = 99;
    expect(label.text).toBe('value 10');
    expect(reader).toHaveBeenCalledTimes(count);
    right.value = 20;
    expect(label.text).toBe('value 20');
    label.destroy();
  });
});
