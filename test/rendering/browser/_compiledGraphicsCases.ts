import { Color } from '#core/Color';
import { Graphics } from '#rendering/primitives/Graphics';
import { GraphicsPath } from '#rendering/primitives/GraphicsPath';

export const compiledGraphicsSize = 96;
export const compiledGraphicsCases = ['palette', 'translucent order', 'local transforms', 'zIndex order', 'wide indices'] as const;

export const createCompiledGraphicsSource = (kind: (typeof compiledGraphicsCases)[number]): Graphics => {
  const source = new Graphics();

  if (kind === 'wide indices') {
    const path: number[] = [];

    for (let point = 0; point < 32766; point++) {
      path.push(1000 + point, 1000);
    }

    source.lineWidth = 1;
    source.lineColor = Color.white;
    source.drawPath(path);
    source.lineWidth = 0;
    source.fillColor = new Color(0x287abe);
    source.drawRectangle(16, 16, 64, 64);

    return source;
  }

  const colors = [0x326d91, 0xf3a251, 0x8b418e, 0x43a081];

  for (let index = 0; index < colors.length; index++) {
    const alpha = kind === 'palette' ? 1 : [0.38, 0.38, 0.73, 0.38][index]!;

    source.fillColor = new Color(colors[index]!, alpha);
    source.drawRectangle(8 + index * 11, 9 + index * 9, 38, 37);
  }

  if (kind === 'palette') {
    source.fillColor = new Color(0x98c3df);
    source.drawCircle(24, 69, 12);
    source.fillColor = new Color(0x514637);
    source.lineColor = new Color(0xd8d6c2);
    source.lineWidth = 2;
    source.drawShape(new GraphicsPath().moveTo(61, 12).lineTo(81, 14).lineTo(72, 33).closePath());
  } else if (kind === 'local transforms') {
    source.setOrigin(18, 16).setPosition(27, 24).setScale(0.9, 0.8).setRotation(11);
    source.skewX = 3;
    source.getChildAt(0).setOrigin(18, 16).setPosition(24, 18).setScale(-0.8, 1.1).setRotation(23);
    source.getChildAt(1).skewY = 7;
    source.getChildAt(2).setPosition(1.25, -3.5);
  } else if (kind === 'zIndex order') {
    source.getChildAt(0).zIndex = 2;
    source.getChildAt(1).zIndex = -1;
    source.getChildAt(2).zIndex = 2;
    source.getChildAt(3).zIndex = 0;
    source.fillColor = Color.white;
    source.drawRectangle(0, 0, compiledGraphicsSize, compiledGraphicsSize);
    source.getChildAt(4).visible = false;
  }

  return source;
};

export const expectCompiledFrame = (actual: ArrayLike<number>, expected: ArrayLike<number>): void => {
  expect(actual.length).toBe(expected.length);

  let maximumDelta = 0;

  for (let index = 0; index < actual.length; index++) {
    maximumDelta = Math.max(maximumDelta, Math.abs(actual[index]! - expected[index]!));
  }

  expect(maximumDelta, 'maximum before/after channel difference across the entire frame').toBeLessThanOrEqual(1);
};
