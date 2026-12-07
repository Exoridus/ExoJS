import '../support/text-field-harness';

import { Color } from '#core/Color';
import { synchronizeNode } from '#core/nodeDemand';
import { Container } from '#rendering/Container';
import { type Graphics } from '#rendering/primitives/Graphics';
import { type NineSliceSprite } from '#rendering/sprite/NineSliceSprite';
import type { Texture } from '#rendering/texture/Texture';
import { Label } from '#ui/Label';
import type { UIFillBackground } from '#ui/theme';
import { Toggle } from '#ui/Toggle';
import { WidgetBackground } from '#ui/WidgetBackground';

describe('widget retained resources', () => {
  test('equivalent fill descriptors keep geometry; mutable colors and dimensions invalidate it', () => {
    const owner = new Container();
    const surface = new WidgetBackground(owner, 0);
    const background: UIFillBackground = {
      kind: 'fill',
      color: new Color(0x123456),
      borderColor: new Color(0),
      borderWidth: 2,
      cornerRadius: 4,
    };
    surface.apply(background, 100, 30);
    const graphics = surface.node as Graphics;
    const clear = vi.spyOn(graphics, 'clear');

    surface.apply({ ...background }, 100, 30);
    expect(clear).not.toHaveBeenCalled();
    background.color.r = 180;
    surface.apply(background, 100, 30);
    expect(clear).toHaveBeenCalledTimes(1);
    surface.apply(background, 120, 30);
    expect(clear).toHaveBeenCalledTimes(2);
    expect(surface.node).toBe(graphics);
    expect(graphics.getBounds().width).toBeCloseTo(120);
    surface.destroy();
    owner.destroy();
  });

  test('toggle keeps its vector fill across off/on transitions without rebuilding matching graphics', () => {
    const toggle = new Toggle({ checked: true });
    const fill = toggle.fillNode as Graphics;
    const track = toggle.trackNode as Graphics;
    const knob = toggle.knobNode as Graphics;
    const clears = [fill, track, knob].map(node => vi.spyOn(node, 'clear'));

    toggle.checked = false;
    expect(toggle.fillNode).toBeNull();
    expect(fill.destroyed).toBe(false);
    expect(fill.visible).toBe(false);
    toggle.checked = true;
    expect(toggle.fillNode).toBe(fill);
    expect(fill.visible).toBe(true);
    expect(toggle.trackNode).toBe(track);
    expect(toggle.knobNode).toBe(knob);

    for (const clear of clears) {
      expect(clear).not.toHaveBeenCalled();
    }

    toggle.destroy();
    expect(fill.destroyed).toBe(true);
  });

  test('a changed checked skin is applied while the retained fill keeps its identity', () => {
    const toggle = new Toggle({ checked: true });
    const fill = toggle.fillNode as Graphics;
    toggle.checked = false;
    expect(toggle.fillNode).toBeNull();
    toggle.setTheme({
      toggleFill: { normal: { background: { kind: 'fill', color: Color.red, borderColor: Color.black, borderWidth: 3, cornerRadius: 2 } } },
    });
    toggle.checked = true;
    expect(toggle.fillNode).toBe(fill);
    expect(fill.fillColor.equals(Color.red)).toBe(true);
    expect(fill.lineWidth).toBe(3);
    toggle.destroy();
  });

  test('mutating a reused nine-slice descriptor cannot leave stale constructor inputs', () => {
    const owner = new Container();
    const surface = new WidgetBackground(owner, 0);
    const slices = { left: 3, top: 3, right: 3, bottom: 3 };
    const background = { kind: 'nineSlice' as const, texture: { width: 32, height: 32 } as Texture, slices };
    surface.apply(background, 100, 30);
    const first = surface.node as NineSliceSprite;
    slices.left = 5;
    surface.apply(background, 100, 30);
    expect((surface.node as NineSliceSprite).slices.left).toBe(5);
    expect(first.destroyed).toBe(true);
    surface.destroy();
    owner.destroy();
  });

  test('many label writes defer text layout and an equivalent style causes no replacement', () => {
    const label = new Label('initial');
    const text = label.textNode;
    const layout = vi.spyOn(text, 'syncDirty');
    const style = vi.spyOn(text, 'style', 'set');

    label.text = 'one';
    label.text = 'two';
    label.text = 'three';
    expect(layout).not.toHaveBeenCalled();
    synchronizeNode(label);
    const afterGeometry = layout.mock.calls.length;
    expect(afterGeometry).toBeGreaterThan(0);
    synchronizeNode(label, true);
    synchronizeNode(label, true);
    expect(layout).toHaveBeenCalledTimes(afterGeometry);
    label.setTextStyle({ fontSize: text.style.fontSize });
    synchronizeNode(label);
    expect(style).not.toHaveBeenCalled();
    label.destroy();
  });

  test('explicit invalidation observes mutation of an unchanged text style descriptor', () => {
    const style = { fontSize: 16, fillColor: new Color(0x123456) };
    const label = new Label('value', style);
    const text = label.textNode;
    const before = text.style.fillColor.r;
    style.fillColor.r = 180;
    label.setTextStyle(style);
    synchronizeNode(label);
    expect(text.style.fillColor.r).not.toBe(before);
    expect(text.style.fillColor.r).toBe(180);
    label.destroy();
  });
});
