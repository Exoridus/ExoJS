import { Color } from '#core/Color';
import { jsx } from '#jsx/jsx';
import { Container } from '#rendering/Container';
import { Sprite } from '#rendering/sprite/Sprite';

// Independent IEC 61966-2-1 transfer, deliberately not using engine helpers.
const decode = (channel: number): number => (channel <= 10 ? channel / 3294.6 : ((channel / 255 + 0.055) / 1.055) ** 2.4);
const encode = (linear: number): number => Math.round(255 * (linear <= 0.0031308 ? 12.92 * linear : 1.055 * linear ** (1 / 2.4) - 0.055));

describe('inherited visual modulation', () => {
  test('the default leaf retains its existing tint object and allocates no modulation state', () => {
    const node = new Sprite();
    expect(node.getRenderTint()).toBe(node.tint);
    expect(node.alpha).toBe(1);
    expect(node.groupOpacity).toBe(1);
    expect(node).not.toHaveProperty('_effectiveModulation');
    expect(node).not.toHaveProperty('_renderTint');
    expect(node._renderPlanHasBarrierEffects()).toBe(false);
    node.destroy();
  });

  test('nested sRGB authored colours multiply in linear light and quantize only at the drawable', () => {
    const root = new Container().setModulate(new Color(123, 212, 89, 0.8));
    const middle = new Sprite().setModulate(new Color(181, 79, 231, 0.6));
    const leaf = new Sprite().setTint(new Color(201, 140, 171, 0.7));
    root.alpha = 0.9;
    middle.alpha = 0.5;
    root.addChild(middle.addChild(leaf));
    const resolved = leaf.getRenderTint();
    expect([resolved.r, resolved.g, resolved.b]).toEqual([
      encode(decode(123) * decode(181) * decode(201)),
      encode(decode(212) * decode(79) * decode(140)),
      encode(decode(89) * decode(231) * decode(171)),
    ]);
    expect(resolved.a).toBeCloseTo(0.8 * 0.9 * 0.6 * 0.5 * 0.7, 12);
    expect(leaf.tint.r).toBe(201);
    expect(leaf.tint.a).toBe(0.7);
    expect(root._renderPlanHasBarrierEffects()).toBe(false);
    expect(middle._renderPlanHasBarrierEffects()).toBe(false);
    root.destroy();
  });

  test('direct tint stays local while admission, reparenting, reset and detached mutation update inherited colour', () => {
    const first = new Container();
    const second = new Container();
    first.alpha = 0.5;
    second.alpha = 0.25;
    const parent = new Sprite().setTint(Color.red);
    const child = new Sprite();
    first.addChild(parent.addChild(child));
    expect(child.getRenderTint().r).toBe(255);
    expect(child.getRenderTint().g).toBe(255);
    expect(child.getRenderTint().a).toBe(0.5);
    second.addChild(parent);
    expect(child.getRenderTint().a).toBe(0.25);
    second.alpha = 1;
    expect(child.getRenderTint()).toBe(child.tint);
    parent.modulate.set(255, 0, 0, 0.4);
    parent.invalidateContent();
    expect(child.getRenderTint().toRgba8()).toBe(new Color(255, 0, 0, 0.4).toRgba8());
    parent.removeChild(child);
    expect(child.getRenderTint()).toBe(child.tint);
    first.destroy();
    second.destroy();
    child.destroy();
  });

  test('only composed opacity establishes a barrier and invalid input never changes authored state', () => {
    const node = new Container();
    node.alpha = 0.5;
    expect(node._renderPlanHasBarrierEffects()).toBe(false);
    node.groupOpacity = 0.5;
    expect(node._renderPlanHasBarrierEffects()).toBe(true);

    for (const invalid of [-1, 1.01, NaN, Infinity]) {
      expect(() => {
        node.alpha = invalid;
      }).toThrow(RangeError);
      expect(() => {
        node.groupOpacity = invalid;
      }).toThrow(RangeError);
      expect(node.alpha).toBe(0.5);
      expect(node.groupOpacity).toBe(0.5);
    }

    node.groupOpacity = 1;
    expect(node._renderPlanHasBarrierEffects()).toBe(false);
    node.destroy();
  });

  test('JSX shares the native setters for inherited and composed opacity', () => {
    const child = new Sprite();
    const root = jsx(Container, { alpha: 0.5, modulate: Color.red, groupOpacity: 0.75, children: child }) as Container;
    expect(child.getRenderTint().toRgba8()).toBe(new Color(255, 0, 0, 0.5).toRgba8());
    expect(root.groupOpacity).toBe(0.75);
    root.destroy();
  });
});
