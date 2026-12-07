import { bindingGeneration, bindProperty, isBindingCommit, reapplyProperty, unbindProperty } from '#core/bindProperty';
import { computed } from '#core/computed';
import { Observable } from '#core/Observable';
import { SceneNode } from '#core/SceneNode';
import { ObservableVector } from '#math/ObservableVector';
import { Container } from '#rendering/Container';
import { Sprite } from '#rendering/sprite/Sprite';
import { Label } from '#ui/Label';

import { useMockGlyphAtlas } from '../support/mock-glyph-atlas';

useMockGlyphAtlas();

class NumberNode extends SceneNode {
  public writes = 0;
  public maximum = Number.POSITIVE_INFINITY;
  public fail = false;
  public readonly commits: boolean[] = [];
  private _amount = 0;

  public get amount(): number {
    return this._amount;
  }

  public set amount(value: number) {
    this.writes++;

    if (this.fail) {
      throw new Error('Rejected native commit');
    }

    // Constraint synchronization may request a reapply from inside this setter.
    reapplyProperty(this, 'amount');
    this.commits.push(isBindingCommit(this, 'amount'));
    this._amount = Math.min(value, this.maximum);
  }
}

class PointNode extends SceneNode {
  public writes = 0;
  private _point: { x: number; y: number } = { x: 0, y: 0 };

  public get point(): { x: number; y: number } {
    return this._point;
  }

  public set point(value: { x: number; y: number }) {
    this.writes++;
    this._point = value;
  }
}

describe('tracked native binding dependencies', () => {
  test('reuses inherited binding accessors while keeping each receiver independent', () => {
    const first = new NumberNode();
    const second = new NumberNode();
    const left = new Observable(1);
    const right = new Observable(2);
    const stop = bindProperty(first, 'amount', left);
    bindProperty(second, 'amount', right);

    const firstDescriptor = Object.getOwnPropertyDescriptor(first, 'amount');
    const secondDescriptor = Object.getOwnPropertyDescriptor(second, 'amount');
    expect(firstDescriptor?.get).toBe(secondDescriptor?.get);
    expect(firstDescriptor?.set).toBe(secondDescriptor?.set);

    left.value = 3;
    second.amount = 7;
    expect([first.amount, second.amount]).toEqual([3, 7]);
    right.value = 4;
    expect(second.amount).toBe(4);
    stop();
    left.value = 5;
    expect(Object.hasOwn(first, 'amount')).toBe(false);
    expect(first.amount).toBe(3);
    first.destroy();
    second.destroy();
  });

  test('a sealed node retains a usable accessor after unbinding', () => {
    const node = new NumberNode();
    const source = new Observable(3);
    const stop = bindProperty(node, 'amount', source);
    Object.seal(node);

    stop();
    source.value = 4;
    expect(node.amount).toBe(3);
    node.amount = 7;
    expect(node.amount).toBe(7);
    node.destroy();
  });

  test('consumer-only demand synchronizes a source node in another root without eager writes', () => {
    const source = new Observable(1);
    const upstream = new NumberNode();
    const consumer = new NumberNode();
    const read = vi.fn(() => upstream.amount * 2);
    bindProperty(upstream, 'amount', source);
    bindProperty(consumer, 'amount', read);

    source.value = 2;
    source.value = 3;
    expect([upstream.writes, consumer.writes, read.mock.calls.length]).toEqual([1, 1, 1]);
    expect(consumer.amount).toBe(6);
    expect([upstream.writes, consumer.writes, read.mock.calls.length]).toEqual([2, 2, 2]);
    expect(consumer.amount).toBe(6);
    expect(read).toHaveBeenCalledTimes(2);

    consumer.destroy();
    upstream.destroy();
    expect(source.subscriberCount).toBe(0);
  });

  test('a consumer-root demand follows a bound native vector without demanding its root first', () => {
    const source = new Observable(1);
    const sprite = new Sprite(null);
    const sourceRoot = new Container();
    const consumerRoot = new Container();
    const label = new Label('');
    sourceRoot.addChild(sprite);
    consumerRoot.addChild(label);
    bindProperty(sprite, 'x', source);
    bindProperty(label, 'text', () => String(sprite.x));

    source.value = 25;
    consumerRoot.getBounds();
    expect(label.text).toBe('25');

    consumerRoot.destroy();
    sourceRoot.destroy();
    expect(source.subscriberCount).toBe(0);
  });

  test('a stable slot follows equal-valued replacement sources and releases obsolete source subscriptions', () => {
    const first = new Observable(1);
    const second = new Observable(1);
    const upstream = new NumberNode();
    const consumer = new NumberNode();
    bindProperty(upstream, 'amount', first);
    bindProperty(consumer, 'amount', () => upstream.amount);
    expect(first.subscriberCount).toBe(1);

    bindProperty(upstream, 'amount', second);
    expect(first.subscriberCount).toBe(0);
    expect(consumer.amount).toBe(1);
    second.value = 4;
    expect(consumer.amount).toBe(4);
    first.value = 100;
    expect(consumer.amount).toBe(4);

    upstream.destroy();
    expect(second.subscriberCount).toBe(0);
    consumer.destroy();
  });

  test('observed scalar slots survive unbind, local assignments and equal-valued rebind', () => {
    const first = new Observable(1);
    const second = new Observable(7);
    const upstream = new NumberNode();
    const consumer = new NumberNode();
    bindProperty(upstream, 'amount', first);
    bindProperty(consumer, 'amount', () => upstream.amount);

    unbindProperty(upstream, 'amount');
    expect(first.subscriberCount).toBe(0);
    expect(consumer.amount).toBe(1);
    upstream.amount = 7;
    expect(consumer.amount).toBe(7);
    first.value = 20;
    expect(consumer.amount).toBe(7);

    bindProperty(upstream, 'amount', second);
    expect(consumer.amount).toBe(7);
    second.value = 8;
    expect(consumer.amount).toBe(8);
    unbindProperty(upstream, 'amount');
    consumer.destroy();
    expect(Object.hasOwn(upstream, 'amount')).toBe(true);
    expect(second.subscriberCount).toBe(0);
    upstream.destroy();
    expect(Object.hasOwn(upstream, 'amount')).toBe(false);
  });

  test('ordinary imperative target assignments survive pending source writes until a later source change', () => {
    const source = new Observable(1);
    const upstream = new NumberNode();
    const consumer = new NumberNode();
    bindProperty(upstream, 'amount', source);
    bindProperty(consumer, 'amount', () => upstream.amount);

    source.value = 2;
    upstream.amount = 99;
    expect(consumer.amount).toBe(99);
    expect(source.value).toBe(2);
    source.value = 3;
    expect(consumer.amount).toBe(3);

    consumer.destroy();
    upstream.destroy();
  });

  test('equal upstream computed results do not rerun dependent native readers', () => {
    const source = new Observable(1);
    const upstream = new NumberNode();
    const consumer = new NumberNode();
    const project = vi.fn(() => source.value % 2);
    const read = vi.fn(() => upstream.amount);
    bindProperty(upstream, 'amount', computed(project));
    bindProperty(consumer, 'amount', read);

    source.value = 3;
    expect(consumer.amount).toBe(1);
    expect(project).toHaveBeenCalledTimes(2);
    expect(read).toHaveBeenCalledTimes(1);
    expect(upstream.writes).toBe(1);
    source.value = 4;
    expect(consumer.amount).toBe(0);
    expect(read).toHaveBeenCalledTimes(2);

    consumer.destroy();
    upstream.destroy();
  });

  test('unobserved computations refresh a bound native dependency on their next read', () => {
    const source = new Observable(1);
    const upstream = new NumberNode();
    bindProperty(upstream, 'amount', source);
    const value = computed(() => upstream.amount * 2);
    expect(value.value).toBe(2);
    source.value = 5;
    expect(value.value).toBe(10);
    expect(source.subscriberCount).toBe(1);
    upstream.destroy();
    expect(source.subscriberCount).toBe(0);
  });

  test('unobserved scalar memos retain local writes and replacement bindings after unbind', () => {
    const first = new Observable(1);
    const second = new Observable(7);
    const target = new NumberNode();
    bindProperty(target, 'amount', first);
    const value = computed(() => target.amount);
    expect(value.value).toBe(1);

    unbindProperty(target, 'amount');
    expect(first.subscriberCount).toBe(0);
    expect(value.value).toBe(1);
    target.amount = 7;
    expect(value.value).toBe(7);
    bindProperty(target, 'amount', second);
    expect(value.value).toBe(7);
    second.value = 8;
    expect(value.value).toBe(8);
    unbindProperty(target, 'amount');
    expect(second.subscriberCount).toBe(0);
    target.destroy();
    expect(Object.hasOwn(target, 'amount')).toBe(false);
  });

  test('explicit same-identity vector changes propagate through a native property reader', () => {
    const source = new ObservableVector(null, 0, 1, 2);
    const upstream = new PointNode();
    const consumer = new PointNode();
    bindProperty(upstream, 'point', source);
    bindProperty(consumer, 'point', () => upstream.point);

    source.set(3, 4);
    expect(consumer.point).toBe(source);
    expect([consumer.point.x, consumer.point.y]).toEqual([3, 4]);
    expect([upstream.writes, consumer.writes]).toEqual([2, 2]);

    consumer.destroy();
    upstream.destroy();
    source.set(5, 6);
    expect([upstream.writes, consumer.writes]).toEqual([2, 2]);
    source.destroy();
  });

  test('throwing sources retry through the native dependency bridge', () => {
    const source = new Observable(1);
    const upstream = new NumberNode();
    const consumer = new NumberNode();
    bindProperty(upstream, 'amount', () => {
      if (source.value < 0) {
        throw new Error('Invalid source');
      }

      return source.value;
    });
    bindProperty(consumer, 'amount', () => upstream.amount);
    source.value = -1;
    expect(() => consumer.amount).toThrow('Invalid source');
    source.value = 3;
    expect(consumer.amount).toBe(3);

    consumer.destroy();
    upstream.destroy();
    expect(source.subscriberCount).toBe(0);
  });
});

describe('native constraint reapplication', () => {
  test('reapplies a cached source silently without changing ownership or rerunning its reader', () => {
    const source = new Observable(4);
    const target = new NumberNode();
    const read = vi.fn(() => source.value);
    bindProperty(target, 'amount', read);
    const generation = bindingGeneration(target, 'amount');

    target.maximum = 2;
    reapplyProperty(target, 'amount');
    expect(target.amount).toBe(2);
    target.maximum = 5;
    reapplyProperty(target, 'amount');
    expect(target.amount).toBe(4);
    expect(target.commits).toEqual([true, true, true]);
    expect(read).toHaveBeenCalledTimes(1);
    expect(bindingGeneration(target, 'amount')).toBe(generation);

    target.destroy();
  });

  test('validates a pending source and retries a failed forced commit on the next demand', () => {
    const source = new Observable(4);
    const target = new NumberNode();
    const read = vi.fn(() => source.value);
    bindProperty(target, 'amount', read);
    source.value = 3;
    target.maximum = 2;
    reapplyProperty(target, 'amount');
    expect(target.amount).toBe(2);
    expect(read).toHaveBeenCalledTimes(2);

    target.maximum = 5;
    target.fail = true;
    expect(() => reapplyProperty(target, 'amount')).toThrow('Rejected native commit');
    target.fail = false;
    expect(target.amount).toBe(3);
    expect(read).toHaveBeenCalledTimes(2);
    expect(target.writes).toBe(4);

    target.destroy();
    expect(source.subscriberCount).toBe(0);
  });

  test('notifies native consumers when constraints change without changing the model', () => {
    const source = new Observable(4);
    const upstream = new NumberNode();
    const consumer = new NumberNode();
    bindProperty(upstream, 'amount', source);
    bindProperty(consumer, 'amount', () => upstream.amount);
    upstream.maximum = 2;
    reapplyProperty(upstream, 'amount');
    expect(consumer.amount).toBe(2);
    upstream.maximum = 5;
    reapplyProperty(upstream, 'amount');
    expect(consumer.amount).toBe(4);
    expect(source.value).toBe(4);

    consumer.destroy();
    upstream.destroy();
  });

  test('ignores a reapply request without a live binding', () => {
    const target = new NumberNode();
    target.amount = 3;
    reapplyProperty(target, 'amount');
    expect(target.writes).toBe(1);
    expect(target.amount).toBe(3);
    target.destroy();
  });
});
