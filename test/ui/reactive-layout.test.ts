import { bindProperty } from '#core/bindProperty';
import { Observable } from '#core/Observable';
import { Label } from '#ui/Label';
import { Panel } from '#ui/Panel';
import { Stack } from '#ui/Stack';

import { useMockGlyphAtlas } from '../support/mock-glyph-atlas';

useMockGlyphAtlas();

class RequestingPanel extends Panel {
  public afterSize: (() => void) | null = null;

  public override setSize(width: number, height: number): this {
    super.setSize(width, height);
    const invoke = this.afterSize;
    this.afterSize = null;
    invoke?.();

    return this;
  }
}

describe('reactive intrinsic sizes under Stack constraints', () => {
  test.each(['stretch', 'grow'] as const)('restores a label’s updated natural width after %s is removed', constraint => {
    const stack = new Stack({ direction: constraint === 'grow' ? 'row' : 'column', align: constraint === 'stretch' ? 'stretch' : 'start' });
    stack.setSize(200, 80);
    const label = new Label('a');
    const expected = new Label('changed text');
    stack.addChild(label);

    if (constraint === 'grow') {
      stack.setGrow(label, 1);
    }

    expect(label.uiWidth).toBe(200);
    label.text = 'changed text';
    expect(label.uiWidth).toBe(200);
    stack.align = 'start';
    stack.setGrow(label, 0);
    expect(label.uiWidth).toBe(expected.uiWidth);
    stack.destroy();
    expected.destroy();
  });

  test('remembers a natural text width equal to the current imposed width', () => {
    const stack = new Stack({ align: 'stretch' });
    stack.setSize(100, 50);
    const label = new Label('a');
    stack.addChild(label);
    expect(label.uiWidth).toBe(100);
    label.text = 'abcdefghij';
    expect(label.uiWidth).toBe(100);
    stack.align = 'start';
    expect(label.uiWidth).toBe(100);
    stack.destroy();
  });

  test.each([60, 100])('retains explicit child size requests while stretched, including equal width %s', width => {
    const stack = new Stack({ align: 'stretch' });
    stack.setSize(100, 50);
    const panel = new Panel({ width: 10, height: 10 });
    stack.addChild(panel);
    expect(panel.uiWidth).toBe(100);
    panel.setSize(width, 15);
    expect([panel.uiWidth, panel.uiHeight]).toEqual([100, 15]);
    stack.align = 'start';
    expect([panel.uiWidth, panel.uiHeight]).toEqual([width, 15]);
    stack.destroy();
  });

  test('redistributes grow when a constrained nested Stack changes its intrinsic content size', () => {
    const outer = new Stack({ direction: 'row', spacing: 0 });
    const inner = new Stack({ direction: 'row', spacing: 0 });
    const content = new Panel({ width: 20, height: 10 });
    const sibling = new Panel({ width: 20, height: 10 });
    inner.addChild(content);
    outer.addChild(inner, sibling);
    outer.setSize(200, 50);
    outer.setGrow(inner, 1);
    outer.setGrow(sibling, 1);
    expect([inner.uiWidth, sibling.uiWidth]).toEqual([100, 100]);
    content.setSize(60, 10);
    expect([inner.uiWidth, sibling.uiWidth]).toEqual([120, 80]);
    outer.setGrow(inner, 0);
    outer.setGrow(sibling, 0);
    expect([inner.uiWidth, sibling.uiWidth, sibling.x]).toEqual([60, 20, 60]);
    outer.destroy();
  });

  test('an intrinsic request reentered from the same child’s imposed setter takes precedence', () => {
    const stack = new Stack({ align: 'stretch' });
    stack.setSize(100, 50);
    const panel = new RequestingPanel({ width: 10, height: 10 });
    stack.addChild(panel);
    expect(panel.uiWidth).toBe(100);

    panel.afterSize = () => {
      panel.setSize(60, 15);
    };

    stack.setSize(150, 50);
    expect([panel.uiWidth, panel.uiHeight]).toEqual([150, 15]);
    stack.align = 'start';
    expect([panel.uiWidth, panel.uiHeight]).toEqual([60, 15]);
    stack.destroy();
  });

  test('an earlier child’s arrangement cannot overwrite a later sibling’s new intrinsic request', () => {
    const stack = new Stack({ align: 'stretch' });
    stack.setSize(100, 50);
    const first = new RequestingPanel({ width: 10, height: 10 });
    const second = new Panel({ width: 20, height: 10 });
    stack.addChild(first, second);
    expect(second.uiWidth).toBe(100);

    first.afterSize = () => {
      second.setSize(60, 15);
    };

    stack.setSize(150, 50);
    expect([first.uiWidth, second.uiWidth]).toEqual([150, 150]);
    stack.align = 'start';
    expect([first.uiWidth, second.uiWidth, second.uiHeight]).toEqual([10, 60, 15]);
    stack.destroy();
  });

  test('a detached size request supersedes the old constraint when the child is readded', () => {
    const stack = new Stack({ align: 'stretch' });
    stack.setSize(100, 50);
    const child = new Panel({ width: 10, height: 10 });
    stack.addChild(child);
    expect(child.uiWidth).toBe(100);
    stack.removeChild(child);
    expect([child.uiWidth, child.uiHeight]).toEqual([10, 10]);
    child.setSize(55, 15);
    stack.align = 'start';
    stack.addChild(child);
    expect([child.uiWidth, child.uiHeight]).toEqual([55, 15]);
    stack.setGrow(child, 1);
    expect(child.uiHeight).toBe(50);
    stack.removeChild(child);
    stack.addChild(child);
    expect(child.uiHeight).toBe(50);
    stack.destroy();
  });

  test('reparenting releases imposed size, whereas a same-parent reorder retains it', () => {
    const first = new Stack({ align: 'stretch' });
    const second = new Stack();
    first.setSize(100, 50);
    const child = new Panel({ width: 10, height: 10 });
    const sibling = new Panel({ width: 20, height: 10 });
    first.addChild(child, sibling);
    expect(child.uiWidth).toBe(100);
    first.setChildIndex(child, 1);
    expect(child.uiWidth).toBe(100);
    second.addChild(child);
    expect(child.uiWidth).toBe(10);
    first.align = 'start';
    expect(sibling.uiWidth).toBe(20);
    first.destroy();
    second.destroy();
  });

  test('destroying a constrained child does not resize its released native state', () => {
    const stack = new Stack({ align: 'stretch' });
    stack.setSize(100, 50);
    const child = new RequestingPanel({ width: 10, height: 10 });
    stack.addChild(child);
    expect(child.uiWidth).toBe(100);

    child.afterSize = () => {
      throw new Error('resize after destruction');
    };

    expect(() => child.destroy()).not.toThrow();
    expect(child.destroyed).toBe(true);
    stack.destroy();
  });

  test('a binding can demand a later sibling’s pending geometry during traversal', () => {
    const trigger = new Observable(0);
    const text = new Observable('a');
    const stack = new Stack();
    const first = new Label('');
    const second = new Label('a');
    stack.addChild(first, second);
    bindProperty(second, 'text', text);
    bindProperty(first, 'text', () => `${trigger.value}:${second.uiWidth}`);

    Observable.batch(() => {
      trigger.value = 1;
      text.value = 'changed text';
      stack.getBounds();
      expect(first.text).toBe(`1:${second.uiWidth}`);
    });

    stack.destroy();
  });
});
