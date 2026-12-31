import { Rectangle } from '@codexo/exojs/math';
import { BlendModes, Sprite, Texture } from '@codexo/exojs/rendering';

import { Skeleton, SkeletonData, SkeletonFormatError, type SlotBlend } from '../../../src/skeleton/index';
import { convertSpineSkeleton } from '../../../src/importers/spine/index';

const regions = { part: { texture: new Texture(), frame: new Rectangle(0, 0, 10, 10) } };
const rig = (blend?: SlotBlend | 'xor') =>
  new SkeletonData(
    {
      bones: [{ name: 'root' }],
      slots: [{ name: 'glow', bone: 'root', attachment: 'part', ...(blend === undefined ? {} : { blend: blend as SlotBlend }) }],
      skins: { default: { glow: { part: {} } } },
    },
    { regions },
  );

describe('slot blend modes', () => {
  test.each<[SlotBlend | undefined, BlendModes]>([
    [undefined, BlendModes.Normal],
    ['additive', BlendModes.Additive],
    ['multiply', BlendModes.Multiply],
    ['screen', BlendModes.Screen],
  ])('%s composites the slot drawable with the matching blend mode', (blend, mode) => {
    const skeleton = new Skeleton(rig(blend));
    const sprite = skeleton.children.find(child => child instanceof Sprite) as Sprite;

    expect(skeleton.slot('glow').blendMode).toBe(mode);
    expect(sprite.blendMode).toBe(mode);
    skeleton.destroy();
  });

  test('a runtime change applies on the next pose and setToSetupPose restores it', () => {
    const skeleton = new Skeleton(rig('additive'));
    const sprite = skeleton.children.find(child => child instanceof Sprite) as Sprite;

    skeleton.slot('glow').blendMode = BlendModes.Screen;
    skeleton.updatePose();
    expect(sprite.blendMode).toBe(BlendModes.Screen);

    skeleton.slot('glow').setToSetupPose();
    skeleton.updatePose();
    expect(sprite.blendMode).toBe(BlendModes.Additive);
    skeleton.destroy();
  });

  test('rejects unknown blend names', () => {
    expect(() => rig('xor')).toThrow(SkeletonFormatError);
  });

  test('Spine blend modes convert without warnings; unknown ones still warn', () => {
    const { definition, warnings } = convertSpineSkeleton({
      skeleton: { spine: '4.2.40' },
      bones: [{ name: 'root' }],
      slots: [
        { name: 'a', bone: 'root', blend: 'additive' },
        { name: 'b', bone: 'root', blend: 'screen' },
        { name: 'c', bone: 'root', blend: 'normal' },
        { name: 'd', bone: 'root', blend: 'overlay' },
      ],
    });

    expect(definition.slots!.map(slot => slot.blend)).toEqual(['additive', 'screen', undefined, undefined]);
    expect(warnings).toEqual([expect.stringContaining('slot "d": blend mode "overlay"')]);
  });
});
