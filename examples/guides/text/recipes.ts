import { type Loader } from '@codexo/exojs/assets';
import { BitmapText, type BmFont, Text } from '@codexo/exojs/rendering';

// #region guide:load-score
export const loadScore = async (loader: Loader) => {
  const font = await loader.load({ type: 'bmFont', source: 'fonts/ui.json' });
  const label = new BitmapText('Score: 0', font, { msdf: true });

  return label;
};
// #endregion guide:load-score

// #region guide:load-font
export const loadFont = async (loader: Loader) => {
  const font = await loader.load({
    type: 'bmFont',
    source: 'fonts/custom.fnt',
    distanceField: {
      fieldType: 'mtsdf',
      distanceRange: 8,
      zeroDistanceValue: 0.75,
    },
  });

  return font;
};
// #endregion guide:load-font

// #region guide:measure-text
export const measureText = (font: BmFont) => {
  const { width } = Text.measure('Continue', { fontSize: 24 });
  const { height } = BitmapText.measure('Continue', font, { scale: 2 });

  return { width, height };
};
// #endregion guide:measure-text
