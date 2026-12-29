import { Color, FadeSceneTransition, type FadeSceneTransitionOptions, Time } from '@codexo/exojs';
import { Ease } from '@codexo/exojs/animation';

const options: FadeSceneTransitionOptions = {
  color: Color.black,
  duration: Time.seconds(0.25),
  easing: Ease.cubicOut,
  placement: 'screen',
};

new FadeSceneTransition();
new FadeSceneTransition(options);

// @ts-expect-error the positional Color constructor form was removed.
new FadeSceneTransition(Color.black);
// @ts-expect-error there is no retained second positional options argument.
new FadeSceneTransition({}, {});
