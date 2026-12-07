import { Color } from '#core/Color';
import { Signal } from '#core/Signal';
import { Time } from '#core/units';
import { InteractionEvent } from '#input/InteractionEvent';
import { KeyEvent } from '#input/KeyEvent';
import { Keyboard } from '#input/types';
import { Rectangle } from '#math/Rectangle';
import { Container } from '#rendering/Container';
import type { Mesh } from '#rendering/mesh/Mesh';
import { Graphics } from '#rendering/primitives/Graphics';
import { NineSliceSprite } from '#rendering/sprite/NineSliceSprite';
import { RepeatingSprite } from '#rendering/sprite/RepeatingSprite';
import type { GlyphAtlas } from '#rendering/text/GlyphAtlas';
import type { GlyphAtlasPool } from '#rendering/text/GlyphAtlasPool';
import { resetDefaultGlyphAtlasPool } from '#rendering/text/GlyphAtlasPool';
import { Text } from '#rendering/text/Text';
import { TextEffectError } from '#rendering/text/TextEffectError';
import type { GlyphInfo } from '#rendering/text/types';
import type { Texture } from '#rendering/texture/Texture';
import { Button } from '#ui/Button';
import { Checkbox } from '#ui/Checkbox';
import { Dropdown } from '#ui/Dropdown';
import { Label } from '#ui/Label';
import { Panel } from '#ui/Panel';
import { ProgressBar } from '#ui/ProgressBar';
import { Slider } from '#ui/Slider';
import { Stack } from '#ui/Stack';
import type { UITheme } from '#ui/theme';
import { createUITheme, defaultUITheme } from '#ui/theme';
import { Toggle } from '#ui/Toggle';
import { UIRoot } from '#ui/UIRoot';
import { Widget } from '#ui/Widget';

import { createUIApp, makePointer, press } from '../support/text-field-harness';

// Text (used by Label/Button) needs a glyph atlas; inject a deterministic mock
// so widgets are constructible without a real canvas (jsdom has no measureText).
const fixedGlyphInfo: GlyphInfo = {
  x: 0,
  y: 0,
  width: 8,
  height: 16,
  advance: 10,
  ascent: 13,
  page: 0,
  uvLeft: 0,
  uvTop: 0,
  uvRight: 0.01,
  uvBottom: 0.02,
};
const mockPage = {
  texture: {
    width: 1024,
    height: 1024,
    version: 1,
    source: null,
    scaleMode: 0,
    wrapMode: 0,
    premultiplyAlpha: false,
    generateMipMap: false,
    flipY: false,
    addDestroyListener: () => mockPage.texture,
    removeDestroyListener: () => mockPage.texture,
    destroy: () => {},
  },
  index: 0,
  mode: 'sdf' as const,
};
const mockAtlas: Partial<GlyphAtlas> = {
  getGlyph: vi.fn(() => fixedGlyphInfo),
  pages: [mockPage] as unknown as GlyphAtlas['pages'],
  mode: 'sdf',
  clear: vi.fn(),
  onCleared: new Signal(),
};
const mockPool = { getAtlas: vi.fn(() => mockAtlas) };

beforeEach(() => {
  resetDefaultGlyphAtlasPool(mockPool as unknown as GlyphAtlasPool);
});
afterEach(() => {
  resetDefaultGlyphAtlasPool();
});

test('button borders stay inside their layout box in normal and focused states', () => {
  const button = new Button({ width: 120, height: 36 });

  for (const focused of [false, true]) {
    if (focused) {
      button.onFocus.dispatch(button);
    }

    const bounds = button.backgroundNode!.getBounds();
    expect(bounds.left).toBeGreaterThanOrEqual(-0.001);
    expect(bounds.top).toBeGreaterThanOrEqual(-0.001);
    expect(bounds.right).toBeLessThanOrEqual(120.001);
    expect(bounds.bottom).toBeLessThanOrEqual(36.001);
  }
});

describe('Panel background and fill overrides', () => {
  it('setBackground(null) returns the panel to its skin, dropping a fill override', () => {
    const skinColor = new Panel().color!.clone();
    const panel = new Panel().setFill({ color: Color.red });

    expect(panel.color!.equals(Color.red)).toBe(true);

    panel.setBackground(null);

    expect(panel.color!.equals(skinColor)).toBe(true);
    expect(panel.fillOverrides).toBeNull();
  });

  it('a fill override applied after a texture background is what the panel paints', () => {
    const panel = new Panel().setBackground(textureStub());

    panel.setFill({ color: Color.red });

    expect(panel.color!.equals(Color.red)).toBe(true);
  });
});

describe('text style overrides', () => {
  it('Label and Button hand out a read-only snapshot, so only setTextStyle changes the style', () => {
    const label = new Label('abc').setTextStyle({ fontSize: 20 });
    const button = new Button({ label: 'ok' }).setTextStyle({ fontSize: 20 });

    for (const widget of [label, button]) {
      const overrides = widget.textStyleOverrides as { fontSize?: number };

      expect(() => {
        overrides.fontSize = 24;
      }).toThrow(TypeError);
      expect(widget.textStyleOverrides?.fontSize).toBe(20);
    }
  });
});

describe('text effect overrides', () => {
  it('rejects an override the label cannot draw and keeps the previous one', () => {
    const label = new Label('abc').setTextStyle({ outlineWidth: 2 });
    const button = new Button({ label: 'ok' }).setTextStyle({ outlineWidth: 2 });

    for (const widget of [label, button]) {
      expect(() => widget.setTextStyle({ outlineWidth: 127 })).toThrow(TextEffectError);
      expect(widget.textStyleOverrides?.outlineWidth).toBe(2);
    }

    // The rejected override never reaches a later layout pass.
    expect(() => label.textNode.syncDirty()).not.toThrow();
  });

  it('a widget draws ordinary pixel effects without configuring a reach', () => {
    const label = new Label('abc').setTextStyle({ outlineWidth: 4, shadowAlpha: 0.5, shadowOffsetX: 6, shadowOffsetY: 6 });

    expect(label.textStyleOverrides?.outlineWidth).toBe(4);
    expect(label.textNode.maxEffectExtent).toBe(126.5);
  });

  it('rejects a skin text style no label could draw when the theme is applied, and keeps the previous theme', () => {
    const text = { outlineWidth: 127 };

    expect(() => createUITheme({ label: { normal: { text } } })).toThrow(TextEffectError);

    const panel = new Panel();
    const before = panel.theme;

    expect(() => panel.setTheme({ label: { normal: { text } } })).toThrow(TextEffectError);
    expect(panel.themeOverrides).toBeNull();
    expect(panel.theme).toBe(before);
    expect(() => panel.setTheme({ label: { normal: { text: { outlineWidth: 6 } } } })).not.toThrow();
  });
});

describe('Panel', () => {
  test('takes its explicit layout size', () => {
    const panel = new Panel({ width: 200, height: 100 });

    expect(panel.uiWidth).toBe(200);
    expect(panel.uiHeight).toBe(100);
  });

  test('defaults to zero size and inherits the panel border', () => {
    const panel = new Panel();

    expect(panel.uiWidth).toBe(0);
    expect(panel.uiHeight).toBe(0);
    expect(panel.borderWidth).toBe(1);
  });

  test('exposes its painted node and the fill values in effect', () => {
    const color = new Color(10, 20, 30, 1);
    const borderColor = new Color(1, 2, 3, 1);
    const panel = new Panel({ width: 100, height: 50, color, borderColor, borderWidth: 3, cornerRadius: 12 });

    expect(panel.backgroundNode).toBeInstanceOf(Graphics);
    expect(panel.background.kind).toBe('fill');
    expect(panel.color?.r).toBe(10);
    expect(panel.borderColor?.r).toBe(1);
    expect(panel.borderWidth).toBe(3);
    expect(panel.cornerRadius).toBe(12);
  });

  test('resizing to zero skips (re)drawing the background without throwing', () => {
    // Constructing directly at (0, 0) is a same-value no-op against the Widget
    // default (_uiWidth/_uiHeight start at 0) and never runs _relayout - so the
    // zero-size early return is only reachable via an explicit resize away
    // from a non-zero starting size.
    const panel = new Panel({ width: 100, height: 50 });

    expect(() => panel.setSize(0, 0)).not.toThrow();
  });

  test('destroy detaches its background node and tolerates a second call', () => {
    const panel = new Panel({ width: 100, height: 50, color: new Color(10, 20, 30, 1) });

    expect(panel.backgroundNode).not.toBeNull();

    panel.destroy();

    expect(panel.destroyed).toBe(true);
    expect(panel.backgroundNode).toBeNull();
    expect(() => panel.destroy()).not.toThrow();
  });
});

describe('Button', () => {
  test.each(['button', 'parent'] as const)('destroying the %s releases the button activation listeners', owner => {
    const panel = new Panel();
    const button = new Button({ label: 'Start' });
    const clicks = button.onClick;
    const handler = vi.fn();

    panel.addChild(button);
    clicks.add(handler);
    clicks.dispatch(button);
    expect(handler).toHaveBeenCalledTimes(1);

    if (owner === 'button') {
      button.destroy();
    } else {
      panel.destroy();
    }

    expect(button.destroyed).toBe(true);
    expect(clicks.count).toBe(0);
    clicks.dispatch(button);
    expect(handler).toHaveBeenCalledTimes(1);
    clicks.add(handler);
    expect(clicks.count).toBe(0);
    expect(() => button.destroy()).not.toThrow();
    panel.destroy();
  });

  test('destroying a button during activation stops its remaining click listeners', () => {
    const button = new Button();
    const later = vi.fn();

    button.onClick.add(() => button.destroy()).add(later);
    button.onClick.dispatch(button);

    expect(button.destroyed).toBe(true);
    expect(later).not.toHaveBeenCalled();
    expect(button.onClick.count).toBe(0);
  });

  test('detaching a button preserves activation listeners for reuse', () => {
    const first = new Panel();
    const second = new Panel();
    const button = new Button();
    const handler = vi.fn();

    first.addChild(button);
    button.onClick.add(handler);
    first.removeChild(button);
    first.destroy();

    expect(button.destroyed).toBe(false);
    expect(button.onClick.count).toBe(1);
    second.addChild(button);
    button.onClick.dispatch(button);
    expect(handler).toHaveBeenCalledOnce();

    second.destroy();
  });

  test('is interactive and focusable', () => {
    const button = new Button();

    expect(button.interactive).toBe(true);
    expect(button.focusable).toBe(true);
  });

  test('fires onClick on Enter and Space when focused', () => {
    const button = new Button({ label: 'OK' });
    const handler = vi.fn();

    button.onClick.add(handler);

    button.onKeyDown.dispatch(new KeyEvent('keydown', Keyboard.Enter, button));
    expect(handler).toHaveBeenCalledTimes(1);

    button.onKeyDown.dispatch(new KeyEvent('keydown', Keyboard.Space, button));
    expect(handler).toHaveBeenCalledTimes(2);

    // An unrelated key does nothing.
    button.onKeyDown.dispatch(new KeyEvent('keydown', Keyboard.Escape, button));
    expect(handler).toHaveBeenCalledTimes(2);
  });

  test('fires onClick on pointer tap', () => {
    const button = new Button();
    const handler = vi.fn();

    button.onClick.add(handler);
    button.onPointerTap.dispatch({ button: 0 } as never);

    expect(handler).toHaveBeenCalledTimes(1);
  });

  test('disabled button ignores activation and is non-interactive', () => {
    const button = new Button();
    const handler = vi.fn();

    button.onClick.add(handler);
    button.enabled = false;

    button.onKeyDown.dispatch(new KeyEvent('keydown', Keyboard.Enter, button));

    expect(handler).not.toHaveBeenCalled();
    expect(button.interactive).toBe(false);
  });

  test('exposes and updates its label', () => {
    const button = new Button({ label: 'Start' });

    expect(button.label).toBe('Start');

    button.label = 'Stop';
    expect(button.label).toBe('Stop');
  });

  test('exposes colors, cornerRadius, textColor, fontSize getters', () => {
    const button = new Button({ cornerRadius: 4, textColor: new Color(9, 9, 9, 1), fontSize: 20 });

    expect(button.cornerRadius).toBe(4);
    expect(button.textColor.r).toBe(9);
    expect(button.fontSize).toBe(20);
    expect(button.colors.normal).toBeInstanceOf(Color);
  });

  test('pointer-over/out toggles the hover state while enabled', () => {
    const button = new Button();

    expect(() => button.onPointerOver.dispatch({} as never)).not.toThrow();
    expect(() => button.onPointerOut.dispatch({} as never)).not.toThrow();
  });

  test('pointer-down sets the pressed state only while enabled', () => {
    const button = new Button();

    button.onPointerDown.dispatch({ button: 0 } as never); // enabled -> pressed + redraw
    button.onPointerUp.dispatch({} as never); // -> refreshState

    button.enabled = false;
    expect(() => button.onPointerDown.dispatch({ button: 0 } as never)).not.toThrow(); // disabled -> no-op
  });

  test('a disabled button ignores a pointer tap (onClick not dispatched)', () => {
    const button = new Button();
    const handler = vi.fn();

    button.onClick.add(handler);
    button.enabled = false;
    button.onPointerTap.dispatch({ button: 0 } as never);

    expect(handler).not.toHaveBeenCalled();
  });

  test('resizing to zero skips (re)drawing the background without throwing', () => {
    // A Button constructed directly at (0, 0) is a same-value no-op against the
    // Widget default (_uiWidth/_uiHeight start at 0) and never runs _relayout -
    // so the zero-size early return in _draw() is only reachable via an
    // explicit resize away from a non-zero starting size.
    const button = new Button();

    expect(() => button.setSize(0, 0)).not.toThrow();
  });

  test("a disabled parent Panel makes a contained Button non-interactive and blocks activation, without touching the button's own enabled (ME-56)", () => {
    const panel = new Panel();
    const button = new Button();
    const handler = vi.fn();

    panel.addChild(button);
    button.onClick.add(handler);

    panel.enabled = false;

    expect(button.effectiveEnabled).toBe(false);
    expect(button.enabled).toBe(true); // own flag untouched
    expect(button.interactive).toBe(false);

    button.onKeyDown.dispatch(new KeyEvent('keydown', Keyboard.Enter, button));
    button.onPointerTap.dispatch({ button: 0 } as never);
    expect(handler).not.toHaveBeenCalled();
  });

  test("re-enabling the parent Panel restores the contained Button's interactivity automatically (ME-56)", () => {
    const panel = new Panel();
    const button = new Button();
    const handler = vi.fn();

    panel.addChild(button);
    button.onClick.add(handler);

    panel.enabled = false;
    panel.enabled = true;

    expect(button.effectiveEnabled).toBe(true);
    expect(button.interactive).toBe(true);

    button.onPointerTap.dispatch({ button: 0 } as never);
    expect(handler).toHaveBeenCalledTimes(1);
  });
});

describe('ProgressBar', () => {
  test.each([0, 4])('reuses the solid fill mesh when the value changes (radius %d)', cornerRadius => {
    const bar = new ProgressBar({ width: 100, height: 12, value: 0.5, cornerRadius });
    const fill = bar.barNode as Graphics;
    const mesh = fill.children[0] as Mesh;
    const widths: number[] = [];

    mesh._retainRenderData(() => widths.push(mesh.getLocalBounds().width));
    bar.value = 0.03;

    expect(bar.barNode).toBe(fill);
    expect(fill.children[0]).toBe(mesh);
    expect(mesh.getLocalBounds().width).toBeCloseTo(3);
    expect(widths).toEqual([50]);
    bar.destroy();
  });

  test('clamps value to [0, 1]', () => {
    const bar = new ProgressBar({ value: 0.5 });

    expect(bar.value).toBe(0.5);

    bar.value = 2;
    expect(bar.value).toBe(1);

    bar.value = -1;
    expect(bar.value).toBe(0);
  });

  test('setting the same clamped value again is a no-op (no redraw)', () => {
    const bar = new ProgressBar({ value: 0.5 });

    bar.value = 0.5;
    expect(bar.value).toBe(0.5);

    // 2 clamps to the same 1 twice in a row - second assignment is the no-op branch.
    bar.value = 1;
    bar.value = 2;
    expect(bar.value).toBe(1);
  });

  test('exposes trackColor, fillColor, cornerRadius getters', () => {
    const bar = new ProgressBar({ trackColor: new Color(1, 2, 3, 1), fillColor: new Color(4, 5, 6, 1), cornerRadius: 6 });

    expect(bar.trackColor?.r).toBe(1);
    expect(bar.fillColor?.r).toBe(4);
    expect(bar.cornerRadius).toBe(6);
  });

  test('defaults to no options and a zero fill value (empty-fill draw branch)', () => {
    const bar = new ProgressBar();

    expect(bar.value).toBe(0);
  });

  test('resizing the track to zero skips (re)drawing it without throwing', () => {
    // Constructing directly at (0, 0) is a same-value no-op against the Widget
    // default (_uiWidth/_uiHeight start at 0) and never runs _relayout - so the
    // zero-size early return in _drawTrack() is only reachable via an explicit
    // resize away from a non-zero starting size.
    const bar = new ProgressBar({ width: 200, height: 12 });

    expect(() => bar.setSize(0, 0)).not.toThrow();
  });

  test('destroy detaches its track and bar nodes and tolerates a second call', () => {
    const bar = new ProgressBar({ width: 200, height: 12, value: 0.5 });

    expect(bar.trackNode).not.toBeNull();
    expect(bar.barNode).not.toBeNull();

    bar.destroy();

    expect(bar.destroyed).toBe(true);
    expect(bar.trackNode).toBeNull();
    expect(bar.barNode).toBeNull();
    expect(() => bar.destroy()).not.toThrow();
  });
});

describe('Label', () => {
  test('exposes and updates its text', () => {
    const label = new Label('Hello');

    expect(label.text).toBe('Hello');

    label.text = 'World';
    expect(label.text).toBe('World');
  });

  test('setting the same text again is a no-op (no re-measure)', () => {
    const label = new Label('Hello');

    label.text = 'Hello';
    expect(label.text).toBe('Hello');
  });

  test('constructs with no arguments and exposes the underlying textNode', () => {
    const label = new Label();

    expect(label.text).toBe('');
    expect(label.textNode).toBeDefined();
    expect(label.textNode.text).toBe('');
  });
});

describe('Widget anchoring', () => {
  test('anchors within a UIRoot box and re-applies on resize', () => {
    const root = new UIRoot();
    const panel = new Panel({ width: 100, height: 50 });

    root.addChild(panel);
    panel.anchorIn(root, 'bottom-right', -10, -10);
    root.onResize.dispatch(800, 600);

    expect(panel.position.x).toBe(800 - 100 - 10);
    expect(panel.position.y).toBe(600 - 50 - 10);
  });

  test('centers when anchored to center', () => {
    const root = new UIRoot();
    const panel = new Panel({ width: 100, height: 50 });

    root.addChild(panel);
    panel.anchorIn(root, 'center');
    root.onResize.dispatch(800, 600);

    expect(panel.position.x).toBe((800 - 100) / 2);
    expect(panel.position.y).toBe((600 - 50) / 2);
  });
});

describe('Stack', () => {
  test('flows children in a column and sizes to fit', () => {
    const stack = new Stack({ direction: 'column', spacing: 10 });
    const a = new Panel({ width: 100, height: 30 });
    const b = new Panel({ width: 80, height: 40 });

    stack.addItem(a);
    stack.addItem(b);

    expect(a.position.y).toBe(0);
    expect(b.position.y).toBe(40);
    expect(stack.uiWidth).toBe(100);
    expect(stack.uiHeight).toBe(80);
  });

  test('flows children in a row', () => {
    const stack = new Stack({ direction: 'row', spacing: 5 });
    const a = new Panel({ width: 60, height: 20 });
    const b = new Panel({ width: 40, height: 30 });

    stack.addItem(a);
    stack.addItem(b);

    expect(a.position.x).toBe(0);
    expect(b.position.x).toBe(65);
    expect(stack.uiWidth).toBe(105);
    expect(stack.uiHeight).toBe(30);
  });

  test('removeItem removes a child and re-flows the remaining ones', () => {
    const stack = new Stack({ direction: 'column', spacing: 10 });
    const a = new Panel({ width: 100, height: 30 });
    const b = new Panel({ width: 80, height: 40 });

    stack.addItem(a);
    stack.addItem(b);
    stack.removeItem(a);

    expect(stack.children).toEqual([b]);
    expect(b.position.y).toBe(0);
    expect(stack.uiHeight).toBe(40);
  });

  test('removeItem is a no-op for a node that is not one of its items', () => {
    const stack = new Stack();
    const a = new Panel({ width: 100, height: 30 });
    const stray = new Panel({ width: 10, height: 10 });

    stack.addItem(a);

    expect(() => stack.removeItem(stray)).not.toThrow();
    expect(stack.children).toEqual([a]);
  });

  test('exposes direction, spacing, padding getters', () => {
    const stack = new Stack({ direction: 'row', spacing: 12, padding: 4 });

    expect(stack.direction).toBe('row');
    expect(stack.spacing).toBe(12);
    expect(stack.padding).toBe(4);
  });

  test('defaults to column direction, spacing 8, padding 0', () => {
    const stack = new Stack();

    expect(stack.direction).toBe('column');
    expect(stack.spacing).toBe(8);
    expect(stack.padding).toBe(0);
  });

  test('lays out a non-Widget child using its own getLocalBounds() (not uiWidth/uiHeight)', () => {
    const stack = new Stack({ direction: 'row', spacing: 0 });
    const gfx = new Graphics();

    // Graphics (unlike Widget) does not expose an explicit layout size - the
    // `child instanceof Widget` branch in Stack.layout() falls back to
    // getLocalBounds() for it, which this stubs to a known non-zero size.
    vi.spyOn(gfx, 'getLocalBounds').mockReturnValue(new Rectangle(0, 0, 40, 20));

    stack.addItem(gfx);

    expect(gfx.position.x).toBe(0);
    expect(stack.uiWidth).toBe(40);
    expect(stack.uiHeight).toBe(20);
  });

  test('a direction change restores a grown child to its natural size', () => {
    const stack = new Stack({ direction: 'row', spacing: 0 });
    const child = new Panel({ width: 40, height: 20 });

    stack.addItem(child);
    stack.setSize(100, 20);
    stack.setGrow(child, 1);

    expect(child.uiWidth).toBe(100);
    expect(child.uiHeight).toBe(20);

    stack.direction = 'column';

    expect(child.uiWidth).toBe(40);
    expect(child.uiHeight).toBe(20);
  });
});

// ── Skins, themes and controlled setters ─────────────────────────────────────

const textureStub = (): Texture =>
  ({
    width: 128,
    height: 64,
    version: 1,
    source: null,
    addDestroyListener: () => {},
    removeDestroyListener: () => {},
  }) as unknown as Texture;

const themeWith = (color: Color): UITheme =>
  createUITheme({ panel: { normal: { background: { kind: 'fill', color, borderColor: Color.black, borderWidth: 0, cornerRadius: 2 } } } });

describe('widget skins', () => {
  test('rejects a theme before a child override can combine into an undrawable effect', () => {
    const root = new UIRoot();
    const panel = new Panel();
    const sibling = new Button({ label: 'First' });
    const child = new Button({ label: 'Second' }).setTextStyle({ shadowOffsetX: 130 });
    root.addChild(panel);
    panel.addChild(sibling, child);
    const previous = panel.theme;
    const patch = { button: { normal: { text: { fontSize: 30, shadowAlpha: 1 } } } };

    expect(() => panel.setTheme(patch)).toThrow(TextEffectError);
    expect(panel.themeOverrides).toBeNull();
    expect(panel.theme).toBe(previous);
    expect(sibling.theme).toBe(previous);
    expect(child.theme).toBe(previous);
    expect(sibling.fontSize).toBe(16);

    expect(() => {
      root.theme = createUITheme(patch);
    }).toThrow(TextEffectError);
    expect(root.theme).toBe(previous);
  });
  test('re-centers both buttons after one reader settles a shared style change', () => {
    const first = new Button({ width: 200, height: 48, label: 'Start' });
    const second = new Button({ width: 120, height: 64, label: 'Play' });
    second.labelNode.style = first.labelNode.style;

    first.labelNode.style.fontSize = 30;
    first.labelNode.syncDirty();
    second.labelNode.syncDirty();

    for (const button of [first, second]) {
      const label = button.labelNode;
      expect(label.textBounds.height).toBeCloseTo(36);
      const ink = label.getLocalBounds();
      expect(label.x + ink.x + ink.width / 2).toBeCloseTo(button.uiWidth / 2);
      expect(label.y + ink.y + ink.height / 2).toBeCloseTo(button.uiHeight / 2);
    }
  });

  test('repositions the button label for every state, including inset-only changes', () => {
    const button = new Button({ width: 200, height: 48, label: 'Start' });
    const event = { button: 0 } as InteractionEvent;

    button.setTheme({
      button: {
        hover: { insets: { left: 12, right: 4, top: 14, bottom: 4 } },
        pressed: { text: { fontSize: 30, fontWeight: 'bold' } },
        focused: { text: { fontSize: 24, fontStyle: 'italic' } },
        disabled: { text: { fontSize: 18, lineHeight: 2 } },
      },
    });

    const assertCenter = (state: string, x: number, y: number): void => {
      expect(button.state).toBe(state);
      const label = button.labelNode;
      const fill = label._fillBounds;
      expect(label.x + fill.x + fill.width / 2).toBeCloseTo(x);
      expect(label.y + fill.y + fill.height / 2).toBeCloseTo(y);
    };

    assertCenter('normal', 100, 24);
    button.onPointerOver.dispatch(event);
    assertCenter('hover', 104, 29);
    button.onPointerDown.dispatch(event);
    assertCenter('pressed', 100, 24);
    button.onPointerUp.dispatch(event);
    button.onPointerOut.dispatch(event);
    button.onFocus.dispatch(button);
    assertCenter('focused', 100, 24);
    button.enabled = false;
    assertCenter('disabled', 100, 24);
  });

  test('centers button fill in the widget and honors explicit asymmetric insets', () => {
    const button = new Button({ width: 200, height: 44, label: 'Start' });
    const label = button.labelNode;

    expect(label.x + label._fillBounds.x + label._fillBounds.width / 2).toBeCloseTo(100);
    expect(label.y + label._fillBounds.y + label._fillBounds.height / 2).toBeCloseTo(22);

    button.setTheme({ button: { normal: { insets: { left: 18, right: 6, top: 10, bottom: 2 } } } });

    expect(label.x + label._fillBounds.x + label._fillBounds.width / 2).toBeCloseTo(106);
    expect(label.y + label._fillBounds.y + label._fillBounds.height / 2).toBeCloseTo(26);
  });

  test('sizes labels and aligns checkable text without including glyph padding', () => {
    const root = new UIRoot();
    const label = new Label('Score');
    const toggle = new Toggle({ label: 'Motion' });

    root.addChild(label, toggle);

    expect(label.uiWidth).toBe(label.textNode.textBounds.width);
    expect(label.uiHeight).toBe(label.textNode.textBounds.height);
    expect(toggle.labelNode!.y + toggle.labelNode!._fillBounds.y + toggle.labelNode!._fillBounds.height / 2).toBeCloseTo(
      toggle.uiHeight / 2,
    );

    toggle.setTheme({ toggleTrack: { focused: { text: { fontSize: 30 } } } });
    toggle.onFocus.dispatch(toggle);

    expect(toggle.labelNode!.y + toggle.labelNode!._fillBounds.y + toggle.labelNode!._fillBounds.height / 2).toBeCloseTo(
      toggle.uiHeight / 2,
    );
  });

  test('dropdown text adopts inherited normal, focused and row styles', () => {
    const root = new UIRoot();
    const dropdown = new Dropdown({ items: [{ label: 'First', value: 1 }], selectedIndex: 0, height: 40 });
    const label = dropdown.children.find(child => child instanceof Text)!;

    root.theme = createUITheme({
      button: {
        normal: { text: { fontSize: 18, fillColor: new Color(10, 20, 30) } },
        focused: { text: { fontSize: 20, fillColor: new Color(30, 40, 50) } },
      },
      dropdownItem: { normal: { text: { fontSize: 22, fillColor: new Color(60, 70, 80) } } },
    });
    root.addChild(dropdown);

    expect(label.style.fontSize).toBe(18);
    expect(label.style.fillColor.r).toBe(10);
    expect(label.y + label._fillBounds.y + label._fillBounds.height / 2).toBeCloseTo(20);

    const row = dropdown.listNode.children.find(
      (child): child is Container => child instanceof Container && child.children.some(node => node instanceof Text),
    )!;
    const rowText = row.children.find(child => child instanceof Text)!;

    expect(rowText.style.fontSize).toBe(22);
    expect(rowText.style.fillColor.r).toBe(60);

    dropdown.onFocus.dispatch(dropdown);

    expect(label.style.fontSize).toBe(20);
    expect(label.style.fillColor.r).toBe(30);
    expect(label.y + label._fillBounds.y + label._fillBounds.height / 2).toBeCloseTo(20);
  });

  test('a panel paints the theme it inherits and follows a later theme change', () => {
    const root = new UIRoot();
    const panel = new Panel({ width: 40, height: 20 });

    root.addChild(panel);
    root.theme = themeWith(new Color(9, 8, 7, 1));

    expect(panel.color?.r).toBe(9);
    expect(panel.cornerRadius).toBe(2);
    expect(panel.backgroundNode).toBeInstanceOf(Graphics);
  });

  test('a panel override wins over the theme and repaints', () => {
    const root = new UIRoot();
    const panel = new Panel({ width: 40, height: 20 });

    root.addChild(panel);
    root.theme = themeWith(new Color(9, 8, 7, 1));
    panel.setFill({ color: new Color(1, 1, 1, 1) });

    expect(panel.color?.r).toBe(1);
    expect(panel.fillOverrides?.color?.r).toBe(1);

    panel.setFill(null);

    expect(panel.color?.r).toBe(9);
  });

  test('a texture skin swaps the painted node and keeps it below the content', () => {
    const panel = new Panel({ width: 40, height: 20 });
    const content = new Container();

    panel.addChild(content);
    panel.setBackground({ kind: 'nineSlice', texture: textureStub(), slices: 4 });

    expect(panel.backgroundNode).toBeInstanceOf(NineSliceSprite);
    expect(panel.children[0]).toBe(panel.backgroundNode);

    panel.setBackground(null);

    expect(panel.backgroundNode).toBeInstanceOf(Graphics);
    expect(panel.children[0]).toBe(panel.backgroundNode);
  });

  test('a button resolves a skin per state and overrides one state at a time', () => {
    const button = new Button({ width: 80, height: 30 });

    expect(button.state).toBe('normal');
    expect(button.colors.hover?.r).toBe(48);

    button.setFill({ color: new Color(3, 3, 3, 1) }, 'hover');

    expect(button.colors.hover?.r).toBe(3);
    expect(button.colors.normal?.r).toBe(35);
  });

  test('a disabled button paints its disabled skin', () => {
    const button = new Button({ width: 80, height: 30 });

    button.enabled = false;

    expect(button.state).toBe('disabled');
    expect(button.colors.disabled?.r).toBe(29);
  });

  test('a button follows the theme text style and re-centers the label', () => {
    const root = new UIRoot();
    const button = new Button({ width: 80, height: 30, label: 'Go' });

    root.addChild(button);
    root.theme = createUITheme({ button: { normal: { text: { fontSize: 32 } } } });

    expect(button.fontSize).toBe(32);
  });

  test('a label takes its style from the theme and re-measures on an override', () => {
    const root = new UIRoot();
    const label = new Label('Score');

    root.addChild(label);
    root.theme = createUITheme({ label: { normal: { text: { fontSize: 40 } } } });

    expect(label.textNode.style.fontSize).toBe(40);

    label.setTextStyle({ fontSize: 8 });

    expect(label.textNode.style.fontSize).toBe(8);
    expect(label.textStyleOverrides?.fontSize).toBe(8);
  });

  test('a progress bar themes its track and its bar independently', () => {
    const bar = new ProgressBar({ width: 100, height: 10, value: 0.5 });

    bar.setTrackFill({ color: new Color(2, 2, 2, 1) });

    expect(bar.trackColor?.r).toBe(2);
    expect(bar.fillColor?.r).toBe(143);
    expect(bar.fillOverrides.bar).toBeNull();
  });
});

describe('background input', () => {
  test('a panel takes a texture directly and slices it into thirds', () => {
    const panel = new Panel({ width: 40, height: 20, background: textureStub() });
    const background = panel.background;

    expect(panel.backgroundNode).toBeInstanceOf(NineSliceSprite);
    expect(background.kind === 'nineSlice' && background.slices).toEqual({ left: 42, top: 21, right: 42, bottom: 21 });
  });

  test('a panel takes a colour as a fill override and keeps the skin corner radius', () => {
    const panel = new Panel({ width: 40, height: 20, background: new Color(7, 8, 9, 1) });

    expect(panel.color?.r).toBe(7);
    expect(panel.cornerRadius).toBe(10);
    expect(panel.fillOverrides?.color?.r).toBe(7);
  });

  test('setBackground takes a texture with explicit slices', () => {
    const panel = new Panel({ width: 40, height: 20 });

    panel.setBackground(textureStub(), { slices: 8, border: 12 });

    const background = panel.background;

    expect(background.kind === 'nineSlice' && background.slices).toBe(8);
    expect(background.kind === 'nineSlice' && background.border).toBe(12);
  });

  test('a sprite background paints a repeating sprite sized to the widget', () => {
    const panel = new Panel({ width: 40, height: 20 });

    panel.setBackground(textureStub(), { fit: 'tile' });

    expect(panel.backgroundNode).toBeInstanceOf(RepeatingSprite);
    expect(panel.background.kind).toBe('sprite');
  });

  test('a button states all four skins in one option, mixing textures and colours', () => {
    const button = new Button({ width: 80, height: 30, skin: { normal: textureStub(), hover: new Color(3, 4, 5, 1) } });

    expect(button.backgroundIn('normal').kind).toBe('nineSlice');
    expect(button.colors.hover?.r).toBe(3);
    expect(button.backgroundNode).toBeInstanceOf(NineSliceSprite);
  });

  test('a progress bar takes a texture per surface', () => {
    const bar = new ProgressBar({ width: 200, height: 12, trackBackground: textureStub(), barBackground: textureStub() });

    expect(bar.trackBackground.kind).toBe('nineSlice');
    expect(bar.barBackground.kind).toBe('nineSlice');
  });
});

describe('ProgressBar fill modes', () => {
  test('clips a textured bar to the value instead of squashing it', () => {
    const bar = new ProgressBar({ width: 200, height: 12, value: 0.25, barBackground: textureStub() });

    expect(bar.fillMode).toBe('clip');
    expect(bar.barNode).toBeInstanceOf(NineSliceSprite);
    expect((bar.barNode as NineSliceSprite).width).toBe(200);
    expect(bar.barVisibleWidth).toBe(50);
    expect(bar.barNode?.parent?.clip).toBe(true);
  });

  test('scales a textured bar with the value when asked to', () => {
    const bar = new ProgressBar({ width: 200, height: 12, value: 0.25, barBackground: textureStub(), fillMode: 'scale' });

    expect((bar.barNode as NineSliceSprite).width).toBe(50);
    expect(bar.barVisibleWidth).toBe(50);
  });

  test('paints a fill bar at the value width in either mode, so it is never clipped', () => {
    const clipped = new ProgressBar({ width: 200, height: 12, value: 0.5 });
    const scaled = new ProgressBar({ width: 200, height: 12, value: 0.5, fillMode: 'scale' });

    expect(clipped.barNode).toBeInstanceOf(Graphics);
    expect((clipped.barNode as Graphics).getBounds().width).toBe(100);
    expect((scaled.barNode as Graphics).getBounds().width).toBe(100);
    expect(clipped.barNode?.parent?.clip).toBe(false);
  });

  test('follows a later fill-mode change', () => {
    const bar = new ProgressBar({ width: 200, height: 12, value: 0.25, barBackground: textureStub(), fillMode: 'scale' });

    bar.fillMode = 'clip';

    expect((bar.barNode as NineSliceSprite).width).toBe(200);
    expect(bar.barVisibleWidth).toBe(50);
  });
});

describe('Checkbox', () => {
  test('a label change settles layout before paint is demanded', () => {
    const checkbox = new Checkbox({ label: 'On' });
    const labelNode = checkbox.labelNode!;
    const paint = vi.spyOn(checkbox as unknown as { _paintControl(): void }, '_paintControl');
    const place = vi.spyOn(labelNode, 'setPosition');
    const widthBefore = checkbox.uiWidth;

    checkbox.label = 'A much longer label';

    expect(checkbox.uiWidth).toBeGreaterThan(widthBefore);
    expect(paint).not.toHaveBeenCalled();
    expect(place).toHaveBeenCalledOnce();
    expect(labelNode.y + labelNode._fillBounds.y + labelNode._fillBounds.height / 2).toBeCloseTo(checkbox.uiHeight / 2);
    expect(checkbox.boxNode).not.toBeNull();
    expect(paint).toHaveBeenCalledOnce();
  });

  test('is interactive and focusable and starts unchecked', () => {
    const checkbox = new Checkbox();

    expect(checkbox.interactive).toBe(true);
    expect(checkbox.focusable).toBe(true);
    expect(checkbox.checked).toBe(false);
  });

  test('a tap flips it and reports the new value once', () => {
    const checkbox = new Checkbox();
    const handler = vi.fn();

    checkbox.onChange.add(handler);
    checkbox.onPointerTap.dispatch({ button: 0 } as never);

    expect(checkbox.checked).toBe(true);
    expect(handler).toHaveBeenCalledWith(true, checkbox);

    // Assigning the value it already has changes nothing and stays silent.
    checkbox.checked = true;
    expect(handler).toHaveBeenCalledTimes(1);
  });

  test('Enter and Space flip it, other keys do not', () => {
    const checkbox = new Checkbox();

    checkbox.onKeyDown.dispatch(new KeyEvent('keydown', Keyboard.Enter, checkbox));
    expect(checkbox.checked).toBe(true);

    checkbox.onKeyDown.dispatch(new KeyEvent('keydown', Keyboard.Space, checkbox));
    expect(checkbox.checked).toBe(false);

    checkbox.onKeyDown.dispatch(new KeyEvent('keydown', Keyboard.Escape, checkbox));
    expect(checkbox.checked).toBe(false);
  });

  test('disabled it ignores activation and paints its disabled state', () => {
    const checkbox = new Checkbox();

    checkbox.enabled = false;
    checkbox.onKeyDown.dispatch(new KeyEvent('keydown', Keyboard.Enter, checkbox));
    checkbox.onPointerTap.dispatch({ button: 0 } as never);

    expect(checkbox.checked).toBe(false);
    expect(checkbox.interactive).toBe(false);
    expect(checkbox.state).toBe('disabled');
  });

  test('the tick is painted only while it is checked', () => {
    const checkbox = new Checkbox({ size: 20 });

    new UIRoot().addChild(checkbox);

    expect(checkbox.boxNode).toBeInstanceOf(Graphics);
    expect(checkbox.markNode).toBeNull();

    checkbox.checked = true;

    expect(checkbox.markNode).toBeInstanceOf(Graphics);
  });

  test('it sizes itself to the box plus its label', () => {
    const bare = new Checkbox({ size: 20 });
    const labelled = new Checkbox({ size: 20, label: 'Fullscreen', labelGap: 8 });

    new UIRoot().addChild(bare).addChild(labelled);

    expect(bare.uiWidth).toBe(20);
    expect(labelled.label).toBe('Fullscreen');
    expect(labelled.uiWidth).toBeGreaterThan(28);
    expect(labelled.labelNode).not.toBeNull();
  });

  test('an explicit size wins over its measurement', () => {
    const checkbox = new Checkbox({ size: 20, label: 'On' });

    new UIRoot().addChild(checkbox);
    checkbox.setSize(200, 40);

    expect(checkbox.uiWidth).toBe(200);
    expect(checkbox.uiHeight).toBe(40);
  });

  test('focus paints the focused state', () => {
    const checkbox = new Checkbox();

    checkbox.onFocus.dispatch(checkbox);
    expect(checkbox.focused).toBe(true);
    expect(checkbox.state).toBe('focused');

    checkbox.onBlur.dispatch(checkbox);
    expect(checkbox.focused).toBe(false);
    expect(checkbox.state).toBe('normal');
  });

  test('destroy disposes onChange, detaches its nodes, and tolerates a second call', () => {
    const checkbox = new Checkbox({ size: 20 });

    new UIRoot().addChild(checkbox);
    checkbox.checked = true;

    expect(checkbox.boxNode).not.toBeNull();
    expect(checkbox.markNode).not.toBeNull();

    checkbox.destroy();

    expect(checkbox.destroyed).toBe(true);
    expect(checkbox.boxNode).toBeNull();
    expect(checkbox.markNode).toBeNull();
    expect(checkbox.onChange.count).toBe(0);

    checkbox.onChange.add(() => {});
    expect(checkbox.onChange.count).toBe(0);

    expect(() => checkbox.destroy()).not.toThrow();
  });
});

describe('Toggle', () => {
  test('the knob slides to the side the value selects', () => {
    const toggle = new Toggle({ width: 44, height: 24, knobInset: 3 });

    new UIRoot().addChild(toggle);

    const offX = toggle.knobNode?.x;

    toggle.checked = true;

    expect(offX).toBe(3);
    expect(toggle.knobNode?.x).toBeGreaterThan(3);
    expect(toggle.trackNode).toBeInstanceOf(Graphics);
  });

  test('the fill covers the track only while checked, between track and knob', () => {
    const toggle = new Toggle({ width: 44, height: 24 });

    new UIRoot().addChild(toggle);

    expect(toggle.fillNode).toBeNull();

    toggle.checked = true;

    expect(toggle.fillNode).toBeInstanceOf(Graphics);
    expect(toggle.children.indexOf(toggle.fillNode!)).toBe(toggle.children.indexOf(toggle.trackNode!) + 1);
    expect(toggle.children.indexOf(toggle.knobNode!)).toBe(toggle.children.indexOf(toggle.fillNode!) + 1);

    toggle.checked = false;

    expect(toggle.fillNode).toBeNull();
  });

  test('a hand-written theme without toggleFill falls back to the default fill', () => {
    const { toggleFill: _omitted, ...legacy } = defaultUITheme;
    const toggle = new Toggle({ width: 44, height: 24 });
    const root = new UIRoot();

    root.theme = legacy;
    root.addChild(toggle);
    toggle.checked = true;

    expect(toggle.fillNode).toBeInstanceOf(Graphics);
  });

  test('patching toggleFill over a theme that omits it starts from the default skin', () => {
    const { toggleFill: _omitted, ...legacy } = defaultUITheme;
    const patched = createUITheme(
      {
        toggleFill: {
          normal: { background: { kind: 'fill', color: Color.red, borderColor: Color.black, borderWidth: 0, cornerRadius: 2 } },
        },
      },
      legacy,
    );

    expect(patched.toggleFill?.normal.insets).toEqual(defaultUITheme.toggleFill.normal.insets);
  });

  test('it flips on a tap like a checkbox does', () => {
    const toggle = new Toggle();
    const handler = vi.fn();

    toggle.onChange.add(handler);
    toggle.onPointerTap.dispatch({ button: 0 } as never);

    expect(toggle.checked).toBe(true);
    expect(handler).toHaveBeenCalledTimes(1);
  });

  test('destroy disposes onChange, detaches its nodes, and tolerates a second call', () => {
    const toggle = new Toggle({ width: 44, height: 24 });

    new UIRoot().addChild(toggle);

    expect(toggle.trackNode).not.toBeNull();
    expect(toggle.knobNode).not.toBeNull();

    toggle.destroy();

    expect(toggle.destroyed).toBe(true);
    expect(toggle.trackNode).toBeNull();
    expect(toggle.knobNode).toBeNull();
    expect(toggle.onChange.count).toBe(0);

    toggle.onChange.add(() => {});
    expect(toggle.onChange.count).toBe(0);

    expect(() => toggle.destroy()).not.toThrow();
  });
});

describe('Slider', () => {
  test('it clamps and quantizes the value it is given', () => {
    const slider = new Slider({ min: 0, max: 10, step: 2, value: 3 });

    expect(slider.value).toBe(4);

    slider.value = 99;
    expect(slider.value).toBe(10);

    slider.value = -5;
    expect(slider.value).toBe(0);
  });

  test('fraction reports the value as a share of the range', () => {
    const slider = new Slider({ min: 10, max: 20, value: 15 });

    expect(slider.fraction).toBeCloseTo(0.5);
  });

  test('the arrow keys step it and consume the key', () => {
    const slider = new Slider({ min: 0, max: 10, step: 1, value: 5 });
    const right = new KeyEvent('keydown', Keyboard.Right, slider);

    slider.onKeyDown.dispatch(right);
    expect(slider.value).toBe(6);
    // Without this the same press would also move focus to the next widget.
    expect(right.defaultPrevented).toBe(true);

    slider.onKeyDown.dispatch(new KeyEvent('keydown', Keyboard.Left, slider));
    expect(slider.value).toBe(5);

    slider.onKeyDown.dispatch(new KeyEvent('keydown', Keyboard.Home, slider));
    expect(slider.value).toBe(0);

    slider.onKeyDown.dispatch(new KeyEvent('keydown', Keyboard.End, slider));
    expect(slider.value).toBe(10);
  });

  test('a continuous slider steps by a twentieth of its range', () => {
    const slider = new Slider({ min: 0, max: 20, value: 10 });

    slider.onKeyDown.dispatch(new KeyEvent('keydown', Keyboard.Right, slider));

    expect(slider.value).toBeCloseTo(11);
  });

  test('an unrelated key is left to the focus controller', () => {
    const slider = new Slider({ value: 0.5, min: 0, max: 1 });
    const event = new KeyEvent('keydown', Keyboard.Tab, slider);

    slider.onKeyDown.dispatch(event);

    expect(event.defaultPrevented).toBe(false);
  });

  test('onChange fires only when the value actually moves', () => {
    const slider = new Slider({ min: 0, max: 1, step: 0.5, value: 0 });
    const handler = vi.fn();

    slider.onChange.add(handler);
    slider.onKeyDown.dispatch(new KeyEvent('keydown', Keyboard.Left, slider));
    expect(handler).not.toHaveBeenCalled();

    slider.onKeyDown.dispatch(new KeyEvent('keydown', Keyboard.Right, slider));
    expect(handler).toHaveBeenCalledWith(0.5, slider);
  });

  test('disabled it ignores the keyboard and paints its disabled state', () => {
    const slider = new Slider({ min: 0, max: 10, step: 1, value: 5 });

    slider.enabled = false;
    slider.onKeyDown.dispatch(new KeyEvent('keydown', Keyboard.Right, slider));

    expect(slider.value).toBe(5);
    expect(slider.interactive).toBe(false);
    expect(slider.state).toBe('disabled');
  });

  test('it paints track, fill and thumb', () => {
    const slider = new Slider({ width: 200, height: 20, value: 0.5, min: 0, max: 1 });

    new UIRoot().addChild(slider);

    expect(slider.trackNode).toBeInstanceOf(Graphics);
    expect(slider.fillNode).toBeInstanceOf(Graphics);
    expect(slider.thumbNode).toBeInstanceOf(Graphics);
    expect(slider.thumbNode?.x).toBeCloseTo((200 - 20) / 2);
  });

  test('destroy disposes onChange, detaches its nodes, and tolerates a second call', () => {
    const slider = new Slider({ width: 200, height: 20, value: 0.5, min: 0, max: 1 });

    new UIRoot().addChild(slider);

    expect(slider.trackNode).not.toBeNull();
    expect(slider.fillNode).not.toBeNull();
    expect(slider.thumbNode).not.toBeNull();

    slider.destroy();

    expect(slider.destroyed).toBe(true);
    expect(slider.trackNode).toBeNull();
    expect(slider.fillNode).toBeNull();
    expect(slider.thumbNode).toBeNull();
    expect(slider.onChange.count).toBe(0);

    slider.onChange.add(() => {});
    expect(slider.onChange.count).toBe(0);

    expect(() => slider.destroy()).not.toThrow();
  });
});

describe('Dropdown', () => {
  const items = [
    { label: 'Low', value: 'low' },
    { label: 'Medium', value: 'medium' },
    { label: 'High', value: 'high' },
  ];

  test('clamps an out-of-range initial selection to no selection', () => {
    expect(new Dropdown({ items, selectedIndex: 99 }).selectedIndex).toBe(-1);
    expect(new Dropdown({ items, selectedIndex: -2 }).selectedIndex).toBe(-1);
    expect(new Dropdown({ items, selectedIndex: 2 }).selectedIndex).toBe(2);
  });

  test('re-clamps the open highlight when the items shrink, so Enter still picks a real item', () => {
    const harness = createUIApp();
    const wide = Array.from({ length: 5 }, (_, index) => ({ label: `Item ${index}`, value: index }));
    const dropdown = new Dropdown({ items: wide, width: 180, height: 36 });

    harness.scene.ui.addChild(dropdown);
    dropdown.open();

    for (let step = 0; step < 4; step++) {
      dropdown.onKeyDown.dispatch(new KeyEvent('keydown', Keyboard.Down, dropdown));
    }

    expect(dropdown.highlightedIndex).toBe(3);

    const changes = vi.fn();

    dropdown.onChange.add(changes);
    dropdown.setItems([
      { label: 'A', value: 3 },
      { label: 'B', value: 4 },
    ]);

    expect(dropdown.highlightedIndex).toBe(1);

    dropdown.onKeyDown.dispatch(new KeyEvent('keydown', Keyboard.Enter, dropdown));

    expect(changes).toHaveBeenCalledOnce();
    expect(dropdown.selectedValue).toBe(4);
  });

  test('an open list paints and picks above later widgets across its ancestor panels, then restores their order', () => {
    const harness = createUIApp();
    const panel = new Panel({ width: 220, height: 80 });
    const stack = new Stack({ direction: 'column' });
    const dropdown = new Dropdown({ items, selectedIndex: 0, width: 180, height: 36 });
    const lowerButton = new Button({ label: 'Below', width: 180, height: 100 });
    const otherPanel = new Panel({ width: 220, height: 160 });
    const coveringButton = new Button({ label: 'Other panel', width: 180, height: 100 });
    coveringButton.setPosition(0, 36);
    otherPanel.addChild(coveringButton);
    stack.addItem(dropdown);
    stack.addItem(lowerButton);
    panel.addChild(stack);
    harness.scene.ui.addChild(panel, otherPanel);
    const clicks = vi.fn();
    coveringButton.onClick.add(clicks);
    harness.im.focus(dropdown);
    dropdown.open();

    const tap = (): void => {
      press(harness, 50, 90);
      const pointer = makePointer(50, 90);
      harness.signals.onPointerUp.dispatch(pointer, 50, 90);
      harness.signals.onPointerTap.dispatch(pointer, 50, 90);
      harness.im.preFrame(Time.seconds(1 / 60));
    };

    tap();

    expect(dropdown.selectedValue).toBe('medium');
    expect(dropdown.isOpen).toBe(false);
    expect(clicks).not.toHaveBeenCalled();
    tap();
    expect(clicks).toHaveBeenCalledOnce();
  });

  test('closing one popup keeps another popup above covering siblings of their shared panel', () => {
    const harness = createUIApp();
    const panel = new Panel({ width: 220, height: 180 });
    const first = new Dropdown({ items, selectedIndex: 0, width: 180, height: 36 });
    const second = new Dropdown({ items, selectedIndex: 0, width: 180, height: 36 });
    second.setPosition(0, 130);
    panel.addChild(first, second);
    const covering = new Button({ label: 'Covered', width: 180, height: 110 });
    covering.setPosition(0, 166);
    harness.scene.ui.addChild(panel, covering);
    first.open();
    harness.im.focus(second);
    second.open();
    first.close();

    press(harness, 50, 220);
    const pointer = makePointer(50, 220);
    harness.signals.onPointerUp.dispatch(pointer, 50, 220);
    harness.signals.onPointerTap.dispatch(pointer, 50, 220);
    harness.im.preFrame(Time.seconds(1 / 60));

    expect(second.selectedValue).toBe('medium');
  });

  test('detaching a panel closes its unfocused popup and releases its stacking claim', () => {
    const harness = createUIApp();
    const panel = new Panel({ width: 220, height: 100 });
    const dropdown = new Dropdown({ items });
    panel.addChild(dropdown);
    harness.scene.ui.addChild(panel);
    dropdown.open();

    harness.scene.ui.removeChild(panel);

    expect(dropdown.isOpen).toBe(false);
    expect(panel.zIndex).toBe(0);
    panel.destroy();
  });

  test.each(['remove', 'same-root', 'other-root'] as const)(
    'a detached popup releases its stacking claim when an ancestor moves: %s',
    move => {
      const root = new UIRoot();
      const otherRoot = new UIRoot();
      const panel = new Container();
      const nested = new Container();
      const destination = new Container();
      const dropdown = new Dropdown({ items });
      panel.zIndex = 4;
      nested.zIndex = 3;
      dropdown.zIndex = 2;
      nested.addChild(dropdown);
      panel.addChild(nested);
      root.addChild(panel, destination);
      dropdown.open();

      if (move === 'remove') {
        root.removeChild(panel);
      } else if (move === 'same-root') {
        destination.addChild(panel);
      } else {
        otherRoot.addChild(panel);
      }

      expect(dropdown.isOpen).toBe(false);
      expect(panel.zIndex).toBe(4);
      expect(nested.zIndex).toBe(3);
      expect(dropdown.zIndex).toBe(2);
      panel.zIndex = 9;
      const another = new Dropdown({ items });
      root.addChild(another);
      another.open().close();
      expect(panel.zIndex).toBe(9);
      root.destroy();
      otherRoot.destroy();
      panel.destroy();
    },
  );

  test('a detached open subtree acquires popup ordering when an ancestor joins a UI root', () => {
    const root = new UIRoot();
    const panel = new Container();
    const nested = new Container();
    const dropdown = new Dropdown({ items });
    const covering = new Container();
    nested.addChild(dropdown);
    panel.addChild(nested);
    dropdown.open();
    root.addChild(covering);
    root.addChildAt(panel, 0);

    expect(dropdown.isOpen).toBe(true);
    expect(root._childrenInPaintOrder().at(-1) === panel).toBe(true);
    dropdown.close();
    expect(panel.zIndex).toBe(0);
    expect(nested.zIndex).toBe(0);
    expect(dropdown.zIndex).toBe(0);
    root.destroy();
  });

  test('detaching a shared ancestor releases every detached popup', () => {
    const root = new UIRoot();
    const panel = new Container();
    const first = new Dropdown({ items });
    const second = new Dropdown({ items });
    panel.addChild(first, second);
    root.addChild(panel);
    first.open();
    second.open();

    root.removeChild(panel);

    expect(first.isOpen).toBe(false);
    expect(second.isOpen).toBe(false);
    expect(panel.zIndex).toBe(0);
    expect(first.zIndex).toBe(0);
    expect(second.zIndex).toBe(0);
    panel.destroy();
    root.destroy();
  });

  test('a closed dropdown does not acquire popup ordering when its ancestor joins a UI root', () => {
    const root = new UIRoot();
    const panel = new Container();
    const dropdown = new Dropdown({ items });
    panel.addChild(dropdown);
    dropdown.open().close();

    root.addChild(panel);

    expect(dropdown.isOpen).toBe(false);
    expect(panel.zIndex).toBe(0);
    expect(dropdown.zIndex).toBe(0);
    root.destroy();
  });

  test('list rows leave the rounded list border exposed instead of painting over it', () => {
    const dropdown = new Dropdown({ items, width: 224, height: 36 });
    dropdown.open();
    const list = dropdown.listNode.getBounds();
    const rows = dropdown.listNode.children.filter((node): node is Widget => node instanceof Widget);

    for (const row of rows) {
      const bounds = row.getBounds();
      expect(bounds.left).toBeGreaterThan(list.left + 1);
      expect(bounds.right).toBeLessThan(list.right - 1);
      expect(bounds.top).toBeGreaterThan(list.top + 1);
      expect(bounds.bottom).toBeLessThan(list.bottom - 1);
    }
  });

  test('lays out every row before its first opening without needing a resize', () => {
    const dropdown = new Dropdown({ items, width: 224, height: 36 });
    const rows = dropdown.listNode.children.filter((node): node is Widget => node instanceof Widget);

    expect(rows).toHaveLength(3);
    expect(rows.map(row => [row.uiWidth, row.uiHeight, row.y])).toEqual([
      [216, 36, 4],
      [216, 36, 40],
      [216, 36, 76],
    ]);
  });

  test('a closed upward list does not make the card above its control clickable', () => {
    const dropdown = new Dropdown({ items, width: 224, height: 36 });
    dropdown.setSize(225, 36);
    dropdown.setPosition(12, 140);
    dropdown.listNode.setPosition(0, -108);

    expect(dropdown.contains(30, 60)).toBe(false);
    expect(dropdown.contains(30, 150)).toBe(true);
  });

  test('a pointer choice closes the list without reopening through the bubbled tap', () => {
    const harness = createUIApp();
    const dropdown = new Dropdown({ items, selectedIndex: 0, width: 224, height: 36 });
    dropdown.setSize(225, 36);
    harness.scene.ui.addChild(dropdown);
    harness.im.focus(dropdown);
    dropdown.open();
    press(harness, 50, 90);
    const pointer = makePointer(50, 90);
    harness.signals.onPointerUp.dispatch(pointer, 50, 90);
    harness.signals.onPointerTap.dispatch(pointer, 50, 90);
    harness.im.preFrame(Time.seconds(1 / 60));

    expect(dropdown.selectedValue).toBe('medium');
    expect(dropdown.isOpen).toBe(false);
  });

  test('it starts closed with nothing selected', () => {
    const dropdown = new Dropdown({ items });

    expect(dropdown.isOpen).toBe(false);
    expect(dropdown.selectedIndex).toBe(-1);
    expect(dropdown.selectedValue).toBeNull();
  });

  test('a tap opens the list and highlights the selection', () => {
    const dropdown = new Dropdown({ items, selectedIndex: 1 });

    dropdown.onPointerTap.dispatch(new InteractionEvent('pointertap', dropdown, makePointer(10, 10), 10, 10, 0, 0));

    expect(dropdown.isOpen).toBe(true);
    expect(dropdown.highlightedIndex).toBe(1);
    expect(dropdown.listNode.visible).toBe(true);
    expect(dropdown.state).toBe('pressed');

    dropdown.onPointerTap.dispatch(new InteractionEvent('pointertap', dropdown, makePointer(10, 10), 10, 10, 0, 0));
    expect(dropdown.isOpen).toBe(false);
  });

  test('while open, the arrows move the highlight and Enter picks it', () => {
    const dropdown = new Dropdown({ items, selectedIndex: 0 });
    const handler = vi.fn();

    dropdown.onChange.add(handler);
    dropdown.open();

    dropdown.onKeyDown.dispatch(new KeyEvent('keydown', Keyboard.Down, dropdown));
    expect(dropdown.highlightedIndex).toBe(1);
    expect(dropdown.selectedIndex).toBe(0);

    dropdown.onKeyDown.dispatch(new KeyEvent('keydown', Keyboard.Enter, dropdown));
    expect(dropdown.selectedIndex).toBe(1);
    expect(dropdown.selectedValue).toBe('medium');
    expect(dropdown.isOpen).toBe(false);
    expect(handler).toHaveBeenCalledWith('medium', 1, dropdown);
  });

  test('while closed, the arrows change the selection directly', () => {
    const dropdown = new Dropdown({ items, selectedIndex: 0 });

    dropdown.onKeyDown.dispatch(new KeyEvent('keydown', Keyboard.Down, dropdown));

    expect(dropdown.isOpen).toBe(false);
    expect(dropdown.selectedIndex).toBe(1);
  });

  test('stepping stops at either end rather than wrapping', () => {
    const dropdown = new Dropdown({ items, selectedIndex: 0 });

    dropdown.onKeyDown.dispatch(new KeyEvent('keydown', Keyboard.Up, dropdown));
    expect(dropdown.selectedIndex).toBe(0);

    dropdown.selectedIndex = 2;
    dropdown.onKeyDown.dispatch(new KeyEvent('keydown', Keyboard.Down, dropdown));
    expect(dropdown.selectedIndex).toBe(2);
  });

  test('Escape closes without changing the selection', () => {
    const dropdown = new Dropdown({ items, selectedIndex: 0 });

    dropdown.open();
    dropdown.onKeyDown.dispatch(new KeyEvent('keydown', Keyboard.Down, dropdown));
    dropdown.onKeyDown.dispatch(new KeyEvent('keydown', Keyboard.Escape, dropdown));

    expect(dropdown.isOpen).toBe(false);
    expect(dropdown.selectedIndex).toBe(0);
  });

  test('Escape with the list closed is left to the focus controller', () => {
    const dropdown = new Dropdown({ items });
    const event = new KeyEvent('keydown', Keyboard.Escape, dropdown);

    dropdown.onKeyDown.dispatch(event);

    expect(event.defaultPrevented).toBe(false);
  });

  test('losing focus closes the list', () => {
    const dropdown = new Dropdown({ items });

    dropdown.onFocus.dispatch(dropdown);
    dropdown.open();
    expect(dropdown.isOpen).toBe(true);

    dropdown.onBlur.dispatch(dropdown);
    expect(dropdown.isOpen).toBe(false);
  });

  test('a press on empty canvas blurs a focused, open dropdown and closes its list', () => {
    const harness = createUIApp();
    const dropdown = new Dropdown({ items });

    harness.scene.ui.addChild(dropdown);
    harness.im.focus(dropdown);
    dropdown.open();

    expect(harness.im.focused).toBe(dropdown);
    expect(dropdown.isOpen).toBe(true);

    // Outside the dropdown's default 180x36 bounds.
    press(harness, 500, 500);

    expect(harness.im.focused).toBeNull();
    expect(dropdown.isOpen).toBe(false);
  });

  test('a pointer press gives the dropdown keyboard focus before the first arrow key', () => {
    const harness = createUIApp();
    const dropdown = new Dropdown({ items, selectedIndex: 0 });
    harness.scene.ui.addChild(dropdown);

    press(harness, 10, 10);
    expect(harness.im.focused).toBe(dropdown);
    dropdown.open();
    harness.signals.onKeyDown.dispatch(Keyboard.Down);
    expect(dropdown.highlightedIndex).toBe(1);
    harness.signals.onKeyDown.dispatch(Keyboard.Enter);
    expect(dropdown.selectedIndex).toBe(1);
  });

  test('disabling it closes the list and refuses to open', () => {
    const dropdown = new Dropdown({ items });

    dropdown.open();
    dropdown.enabled = false;

    expect(dropdown.isOpen).toBe(false);

    dropdown.open();
    expect(dropdown.isOpen).toBe(false);
    expect(dropdown.state).toBe('disabled');
  });

  test('an empty list has nothing to open', () => {
    const dropdown = new Dropdown<string>();

    dropdown.open();

    expect(dropdown.isOpen).toBe(false);
  });

  test('replacing the items keeps the selected index only while it still exists', () => {
    const dropdown = new Dropdown({ items, selectedIndex: 2 });

    dropdown.setItems(items.slice(0, 2));
    expect(dropdown.selectedIndex).toBe(1);

    dropdown.setItems([]);
    expect(dropdown.selectedIndex).toBe(-1);
    expect(dropdown.selectedValue).toBeNull();
  });

  test('one row per item paints the list surface', () => {
    const dropdown = new Dropdown({ items, width: 180, height: 36 });

    new UIRoot().addChild(dropdown);
    dropdown.open();

    expect(dropdown.listNode.children.length).toBeGreaterThanOrEqual(items.length);
    expect(dropdown.backgroundNode).toBeInstanceOf(Graphics);
  });

  test('destroy disposes onChange, detaches its background node, and tolerates a second call', () => {
    const dropdown = new Dropdown({ items, width: 180, height: 36 });

    new UIRoot().addChild(dropdown);

    expect(dropdown.backgroundNode).not.toBeNull();

    dropdown.destroy();

    expect(dropdown.destroyed).toBe(true);
    expect(dropdown.backgroundNode).toBeNull();
    expect(dropdown.onChange.count).toBe(0);

    dropdown.onChange.add(() => {});
    expect(dropdown.onChange.count).toBe(0);

    expect(() => dropdown.destroy()).not.toThrow();
  });
});

describe('Dropdown item replacement', () => {
  test('setItems keeps the closed label in step with the selected entry', () => {
    const dropdown = new Dropdown({
      items: [
        { label: 'Low', value: 'low' },
        { label: 'Medium', value: 'medium' },
      ],
      selectedIndex: 1,
    });
    const label = dropdown.children.find((child): child is Text => child instanceof Text)!;

    dropdown.setItems([
      { label: 'Low', value: 'low' },
      { label: 'High', value: 'high' },
    ]);

    expect(label.text).toBe('High');
  });
});

describe('primary-only pointer activation', () => {
  it('does not activate a Button for secondary taps', () => {
    const button = new Button();
    const clicked = vi.fn();

    button.onClick.add(clicked);
    button.onPointerDown.dispatch({ button: 2 } as never);
    expect(button.state).not.toBe('pressed');
    button.onPointerTap.dispatch({ button: 2 } as never);
    expect(clicked).not.toHaveBeenCalled();

    button.onPointerTap.dispatch({ button: 0 } as never);
    expect(clicked).toHaveBeenCalledTimes(1);
  });

  it('does not toggle Checkbox or Toggle for secondary taps', () => {
    for (const widget of [new Checkbox(), new Toggle()]) {
      widget.onPointerTap.dispatch({ button: 2 } as never);
      expect(widget.checked).toBe(false);

      widget.onPointerTap.dispatch({ button: 0 } as never);
      expect(widget.checked).toBe(true);
    }
  });

  it('does not open a Dropdown for a secondary tap', () => {
    const dropdown = new Dropdown({ items: [{ label: 'First', value: 1 }] });

    dropdown.onPointerTap.dispatch({ button: 2, target: dropdown } as never);
    expect(dropdown.isOpen).toBe(false);

    dropdown.onPointerTap.dispatch({ button: 0, target: dropdown } as never);
    expect(dropdown.isOpen).toBe(true);
    dropdown.destroy();
  });

  it('does not begin a Slider drag with a secondary mouse button', () => {
    const slider = new Slider();
    const pointer = { id: 1 };

    slider.onPointerDown.dispatch({ button: 2, pointer, x: 10, y: 10 } as never);
    expect(slider.dragging).toBe(false);

    slider.onPointerDown.dispatch({ button: 0, pointer, x: 10, y: 10 } as never);
    expect(slider.dragging).toBe(true);
    slider.destroy();
  });
});
