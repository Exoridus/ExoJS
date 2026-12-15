import { Color } from '#core/Color';
import { Scene } from '#core/scene/Scene';
import { Prefab } from '#core/serialization/Prefab';
import { SerializationRegistry } from '#core/serialization/SerializationRegistry';
import { deserializeTree, serializeTree } from '#core/serialization/serialize';
import { jsx } from '#jsx/jsx';
import { RenderPlanBuilder } from '#rendering/plan/RenderPlanBuilder';
import { Container, Node2D, RetainedContainer, RetainedGroup } from '#rendering/public';
import { Sprite } from '#rendering/sprite/Sprite';

import { createRenderBackendDouble } from '../support/render-backend-double';

test('dimensional and retained names preserve exact constructor and serializer identity', () => {
  expect(Node2D).toBe(Container);
  expect(RetainedGroup).toBe(RetainedContainer);
  const node = new Node2D();
  expect(serializeTree(node).type).toBe('Container');
  node.destroy();
});

test('version 5 preserves drawable children, authored modulation and shear without persisting derived colours', () => {
  const scene = new Scene();
  const hero = new Sprite().setShear(12, -9).setModulate(Color.red);
  hero.alpha = 0.4;
  hero.groupOpacity = 0.7;
  hero.addChild(new Sprite().setTint(Color.blue));
  scene.addChild(hero);
  const document = scene.serialize();
  expect(document.version).toBe(5);
  expect((document.root.children as unknown[])[0]).toMatchObject({
    type: 'Sprite',
    shearX: 12,
    shearY: -9,
    alpha: 0.4,
    groupOpacity: 0.7,
    modulate: [255, 0, 0, 1],
    children: [{ type: 'Sprite', tint: [0, 0, 255, 1] }],
  });
  const restored = new Scene();
  restored.deserialize(document);
  const copy = restored.root.children[0] as Sprite;
  expect(copy.children[0]!.parent).toBe(copy);
  expect((copy.children[0] as Sprite).getRenderTint().a).toBe(0.4);
  expect(copy.shearX).toBe(12);
  expect(copy.groupOpacity).toBe(0.7);
  scene.destroy();
  restored.destroy();
});

test('frozen version-4 prefabs retain legacy tangent shear and re-export into version 5', () => {
  const source = Object.freeze({ version: 4, root: Object.freeze({ type: 'Sprite', skewX: 21, skewY: -7 }) });
  const node = Prefab.fromJSON(source).instantiate() as Sprite;
  expect(node.shearX).toBe(21);
  expect(node.shearY).toBe(-7);
  const next = Prefab.from(node).toJSON();
  expect(next.version).toBe(5);
  expect(next.root).toMatchObject({ type: 'Sprite', shearX: 21, shearY: -7 });
  expect(next.root.skewX).toBeUndefined();
  node.destroy();
});

test('JavaScript extension dimensional spoofing is rejected at JSX, serialization and root playback admission', () => {
  const created: Sprite[] = [];
  class ForeignSprite extends Sprite {
    public constructor() {
      super();
      Object.defineProperty(this, 'transformDimension', { value: '3d' });
      created.push(this);
    }
  }
  const registry = new SerializationRegistry();
  registry.register('ForeignSprite', ForeignSprite, { write: () => ({}), read: () => new ForeignSprite() });
  expect(() => deserializeTree({ type: 'ForeignSprite' }, null, registry)).toThrow(/2D/);
  expect(created[0]!.destroyed).toBe(true);
  expect(() => jsx(ForeignSprite, {})).toThrow(/scene node/);
  expect(created[1]!.destroyed).toBe(true);
  const root = new ForeignSprite();
  expect(() => new RenderPlanBuilder().build(root, createRenderBackendDouble())).toThrow(/2D/);
  root.destroy();
});
