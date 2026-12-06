import { bindProperty } from '#core/bindProperty';
import { Observable } from '#core/Observable';
import { Container } from '#rendering/Container';
import { Sprite } from '#rendering/sprite/Sprite';
import { Label } from '#ui/Label';
import { Widget } from '#ui/Widget';

import { useMockGlyphAtlas } from '../support/mock-glyph-atlas';

useMockGlyphAtlas();

class MeasuringWidget extends Widget {
  private _desired = 10;

  public get desired(): number {
    return this._desired;
  }

  public set desired(value: number) {
    this._desired = value;
    this._invalidateLayout();
  }

  protected override _relayout(): void {
    super._relayout();
    this.setSize(this.desired, 10);
  }
}

describe('independent reactive demand review', () => {
  test('a reader can demand another bound native property during its own synchronization', () => {
    const first = new Observable(1);
    const second = new Observable(10);
    const source = new Sprite(null);
    const label = new Label('');
    bindProperty(source, 'x', second);
    bindProperty(label, 'text', () => `${first.value}:${source.x}`);

    Observable.batch(() => {
      first.value = 2;
      second.value = 20;
      expect(label.text).toBe('2:20');
    });

    label.destroy();
    source.destroy();
    expect([first.subscriberCount, second.subscriberCount]).toEqual([0, 0]);
  });

  test('a reader can demand pending geometry from another native subtree', () => {
    const trigger = new Observable(0);
    const desired = new Observable(10);
    const outside = new MeasuringWidget();
    const outsideRoot = new Container();
    outsideRoot.addChild(outside);
    bindProperty(outside, 'desired', desired);
    expect(outside.uiWidth).toBe(10);
    const label = new Label('');
    const requestedRoot = new Container();
    requestedRoot.addChild(label);
    bindProperty(label, 'text', () => `${trigger.value}:${outside.uiWidth}`);

    Observable.batch(() => {
      trigger.value = 1;
      desired.value = 40;
      requestedRoot.getBounds();
      expect(label.text).toBe('1:40');
    });

    requestedRoot.destroy();
    outsideRoot.destroy();
  });
});
