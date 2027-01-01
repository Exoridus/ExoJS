// #region guide:health
import { bindProperty, Observable } from '@codexo/exojs';
import { ProgressBar } from '@codexo/exojs/ui';

const player = Observable.struct({ health: 100 });

const bar = new ProgressBar({ width: 320, height: 14 });
bindProperty(bar, 'value', () => player.health / 100);

const sameBar = <ProgressBar width={320} height={14} value={() => player.health / 100} />;
// #endregion guide:health

export { bar, sameBar };
