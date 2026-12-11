import { Color } from '#core/Color';
import { Component } from '#core/Component';
import { Rectangle } from '#math/Rectangle';
import { Mesh } from '#rendering/mesh/Mesh';
import { Graphics } from '#rendering/primitives/Graphics';
import { Sprite } from '#rendering/sprite/Sprite';
import { Text } from '#rendering/text/Text';
import { TextStyle } from '#rendering/text/TextStyle';
import { Texture } from '#rendering/texture/Texture';

class FailingTeardown extends Component {
  protected override onDestroy(): void {
    throw new Error('teardown failed');
  }
}

const quad = (): Mesh => new Mesh({ vertices: new Float32Array([0, 0, 1, 0, 1, 1]) });

describe('Graphics child admission', () => {
  test('admits every Mesh passed to the variadic addChild', () => {
    const graphics = new Graphics();
    const first = quad();
    const second = quad();

    graphics.addChild(first, second);

    expect(graphics.children).toEqual([first, second]);
    graphics.destroy();
  });

  test('rejects a mixed batch without admitting any of it', () => {
    const graphics = new Graphics();
    const mesh = quad();
    const sprite = new Sprite(Texture.empty);

    expect(() => graphics.addChild(mesh, sprite)).toThrow('Graphics can only contain Mesh children.');
    expect(graphics.children).toHaveLength(0);
    expect(mesh.parent).toBeNull();
    graphics.destroy();
    mesh.destroy();
    sprite.destroy();
  });
});

describe('destroy hardening', () => {
  test('Graphics finishes its teardown when a component throws and stays idempotent', () => {
    const source = new Rectangle(0, 0, 10, 10);
    const graphics = new Graphics({ fill: new Color(255, 0, 0, 1) });
    const shape = graphics.addShape(source);
    graphics.drawRectangle(0, 0, 4, 4);
    graphics.addComponent(new FailingTeardown());

    expect(() => graphics.destroy()).toThrow('teardown failed');
    expect(graphics.destroyed).toBe(true);
    expect(shape.removed).toBe(true);
    expect(graphics.children).toHaveLength(0);
    expect(() => graphics.destroy()).not.toThrow();
    // The source subscription is gone, so editing or destroying it no longer reaches the Graphics.
    expect(() => source.set(1, 1, 2, 2)).not.toThrow();
  });

  test('Graphics.destroy leaves borrowed children destroyed with the subtree and reaches no cleared state', () => {
    const graphics = new Graphics();
    const borrowed = quad();
    graphics.addChild(borrowed);
    const clear = vi.spyOn(graphics, 'clear');

    graphics.destroy();

    expect(borrowed.destroyed).toBe(true);
    expect(clear).not.toHaveBeenCalled();
  });

  test('Text keeps its style attached while components tear down, then detaches even if one throws', () => {
    const text = new Text('hello', new TextStyle({ fontSize: 12 }));
    const style = (text as unknown as { _style: TextStyle })._style;
    const before = style.onChange.count;
    let attachedDuringTeardown = -1;

    expect(before).toBeGreaterThan(0);
    text.addComponent(
      new (class extends Component {
        protected override onDestroy(): void {
          attachedDuringTeardown = style.onChange.count;
        }
      })(),
    );
    text.addComponent(new FailingTeardown());

    expect(() => text.destroy()).toThrow('teardown failed');
    expect(text.destroyed).toBe(true);
    expect(attachedDuringTeardown).toBe(before);
    expect(style.onChange.count).toBeLessThan(before);
    expect(() => text.destroy()).not.toThrow();
    expect(() => (style.fontSize = 14)).not.toThrow();
  });
});
