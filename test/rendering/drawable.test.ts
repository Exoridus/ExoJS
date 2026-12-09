import type { Color } from '#core/Color';
import { SceneNode } from '#core/SceneNode';
import { Container } from '#rendering/Container';
import { Drawable } from '#rendering/Drawable';
import type { RenderBackend } from '#rendering/RenderBackend';

class DummyDrawable extends Drawable {
  public override render(_backend: RenderBackend): this {
    return this;
  }
}

describe('Drawable', () => {
  test('inherits structural parenting while retaining SceneNode identity', () => {
    const drawable = new DummyDrawable();

    expect(drawable).toBeInstanceOf(SceneNode);
    expect(drawable).toBeInstanceOf(Container);
    expect(drawable.children).toEqual([]);
    const child = new DummyDrawable();
    drawable.addChild(child);
    expect(child.parent).toBe(drawable);
    drawable.destroy();
    expect(child.destroyed).toBe(true);
  });

  test('setTint ignores undefined payloads', () => {
    const drawable = new DummyDrawable();
    const before = drawable.tint.clone();

    drawable.setTint(undefined as unknown as Color);

    expect(drawable.tint.equals(before)).toBe(true);
  });
});
