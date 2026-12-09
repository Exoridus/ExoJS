import { Component } from '#core/Component';
import { deserializeTree, serializeTree } from '#core/serialization/serialize';
import { jsx } from '#jsx/jsx';
import { Container } from '#rendering/Container';
import { Drawable } from '#rendering/Drawable';
import { RenderPlanBuilder } from '#rendering/plan/RenderPlanBuilder';
import { RenderPlanPlayer } from '#rendering/plan/RenderPlanPlayer';
import type { RenderNode } from '#rendering/RenderNode';
import { Sprite } from '#rendering/sprite/Sprite';
import { Texture } from '#rendering/texture/Texture';

import { createRenderBackendDouble } from '../support/render-backend-double';

const sprite = (width = 16, height = 16): Sprite => {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;

  return new Sprite(new Texture(canvas));
};

describe('renderable node parenting', () => {
  test('a leaf needs no hierarchy collection or cached child snapshot', () => {
    const first = sprite();
    const second = sprite();

    expect(first.children).toBe(second.children);
    expect(Object.isFrozen(first.children)).toBe(true);
    expect(first.children).toEqual([]);
    expect(first).not.toHaveProperty('_childState');
    first.destroy();
    second.destroy();
  });

  test('sprites own equipment with the same transactional parent lifecycle as groups', () => {
    const player = sprite().setPosition(100, 50).setScale(2);
    const equipment = sprite(8, 8).setPosition(20, 0);
    const other = new Container();

    player.addChild(equipment);

    expect(equipment.parent).toBe(player);
    expect(equipment.getWorldTransform().x).toBe(140);
    expect(equipment.getWorldTransform().y).toBe(50);
    expect(player.width).toBe(32);
    expect(player.getBounds().width).toBe(56);
    expect(() => equipment.addChild(player)).toThrow(/cycle|ancestor/);
    other.addChild(equipment);
    expect(player.children).toEqual([]);
    expect(equipment.parent).toBe(other);
    expect(player.getBounds().width).toBe(32);
    player.destroy();
    other.destroy();
  });

  test('invalid JavaScript and foreign dimensional nodes fail before detaching anything', () => {
    const root = new Container();
    const first = sprite();
    const prior = new Container().addChild(first);
    const foreign = { transformDimension: '3d', destroyed: false, parent: null };

    expect(() => root.addChild(first, foreign as unknown as RenderNode)).toThrow(/2D|2d|RenderNode/);
    expect(first.parent).toBe(prior);
    expect(root.children).toEqual([]);
    expect(() => root.addChild(null as unknown as RenderNode)).toThrow(/2D|2d|RenderNode/);
    root.destroy();
    prior.destroy();
  });

  test('custom drawables retain their own geometry containment as leaves and parents', () => {
    const node = new Drawable().setLocalBounds(0, 0, 10, 10);
    expect(node.contains(5, 5)).toBe(true);
    expect(node.contains(20, 5)).toBe(false);
    node.addChild(new Drawable().setLocalBounds(0, 0, 10, 10).setPosition(100, 0));
    expect(node.contains(5, 5)).toBe(true);
    expect(node.contains(50, 5)).toBe(false);
    expect(node.contains(105, 5)).toBe(false);
    node.destroy();
  });

  test('own quad picking does not become an aggregate-box hit when children are attached', () => {
    const parent = sprite(10, 10);
    parent.addChild(sprite(10, 10).setPosition(100, 0));

    expect(parent.getBounds().width).toBe(110);
    expect(parent.contains(5, 5)).toBe(true);
    expect(parent.contains(50, 5)).toBe(false);
    expect(parent.contains(105, 5)).toBe(false);
    expect(parent.children[0]!.contains(105, 5)).toBe(true);
    parent.destroy();
  });

  test('a draw emits its own content before its child scope and retains both on reuse', () => {
    const root = new Container();
    const parent = sprite();
    const child = sprite().setPosition(4, 4);
    root.addChild(parent.addChild(child));
    const drawn: Drawable[] = [];
    const backend = createRenderBackendDouble();

    backend.draw = node => {
      drawn.push(node);

      return backend;
    };

    const builder = new RenderPlanBuilder();

    for (let frame = 0; frame < 3; frame++) {
      drawn.length = 0;
      RenderPlanPlayer.play(builder.build(root, backend), backend);
      expect(drawn).toEqual([parent, child]);
    }

    root.destroy();
  });

  test('JSX accepts sprite children and serialization preserves the hierarchy', () => {
    const child = new Sprite();
    child.name = 'weapon';
    const parent = jsx(Sprite, { name: 'player', children: child }) as Sprite;

    expect(parent.children).toEqual([child]);
    const document = serializeTree(parent);
    const restored = deserializeTree(document) as Sprite;
    expect(restored).toBeInstanceOf(Sprite);
    expect(restored.children).toHaveLength(1);
    expect(restored.children[0]).toBeInstanceOf(Sprite);
    expect(restored.children[0]!.name).toBe('weapon');
    expect(restored.children[0]!.parent).toBe(restored);
    parent.destroy();
    restored.destroy();
  });

  test('destroying a renderable owner destroys descendant components once', () => {
    const destroyed: string[] = [];
    class Tag extends Component {
      public override onDestroy(): void {
        destroyed.push('tag');
      }
    }

    const parent = sprite();
    const child = sprite();
    child.addComponent(new Tag());
    parent.addChild(child);
    parent.destroy();
    parent.destroy();
    expect(child.destroyed).toBe(true);
    expect(destroyed).toEqual(['tag']);
  });
});
