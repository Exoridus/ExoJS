import { SceneNode } from '#core/SceneNode';
import { applyCommonFields, writeCommonFields } from '#core/serialization/commonFields';
import type { SerializedNode } from '#core/serialization/types';

describe('shear serialization compatibility', () => {
  test('writes canonical format-v5 shear state', () => {
    const node = new SceneNode().setShear(17, -23);
    const document: SerializedNode = { type: 'SceneNode' };

    writeCommonFields(node, document);
    expect(document.shearX).toBe(17);
    expect(document.shearY).toBe(-23);
    expect(document.skewX).toBeUndefined();
    expect(document.skewY).toBeUndefined();
    const restored = new SceneNode();
    applyCommonFields(restored, document);
    expect(restored.shearX).toBe(17);
    expect(restored.shearY).toBe(-23);
    expect(restored.getTransform().equals(node.getTransform())).toBe(true);
    node.destroy();
    restored.destroy();
  });

  test('accepts explicit shear keys and gives valid canonical values precedence', () => {
    const node = new SceneNode();

    applyCommonFields(node, { type: 'SceneNode', shearX: 0, shearY: -9, skewX: 11, skewY: 23 });
    expect(node.shearX).toBe(0);
    expect(node.shearY).toBe(-9);
    node.destroy();
  });

  test('validates canonical values before falling back to valid legacy values', () => {
    const node = new SceneNode();

    applyCommonFields(node, { type: 'SceneNode', shearX: Number.NaN, shearY: '40', skewX: 13, skewY: -21 });
    expect(node.shearX).toBe(13);
    expect(node.shearY).toBe(-21);
    node.destroy();
  });

  test('ignores malformed fields without overwriting authored defaults', () => {
    const node = new SceneNode().setShear(7, 8);

    applyCommonFields(node, { type: 'SceneNode', shearX: Infinity, shearY: null, skewX: {}, skewY: Number.NaN });
    expect(node.shearX).toBe(7);
    expect(node.shearY).toBe(8);
    node.destroy();
  });

  test('omits default shear from persisted output', () => {
    const node = new SceneNode();
    const document: SerializedNode = { type: 'SceneNode' };

    writeCommonFields(node, document);
    expect(document).toEqual({ type: 'SceneNode' });
    node.destroy();
  });
});
