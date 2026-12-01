// #region guide:combined-hud
/** @jsxImportSource @codexo/exojs */
import { combineObservables, Label, live, Observable, ProgressBar, Stack } from '@codexo/exojs';

export const player = Observable.struct({
  health: 80,
  maximumHealth: 100,
  ammo: 3,
  score: 0,
  equipment: 'Sword',
  cooldownSeconds: 0,
});

const healthFraction = combineObservables([player.health, player.maximumHealth], (health, maximum) => (maximum > 0 ? health / maximum : 0));
const ability = combineObservables([player.ammo, player.cooldownSeconds], (ammo, cooldown) => {
  if (ammo <= 0) {
    return 'Ability: out of ammo';
  }

  return cooldown > 0 ? 'Ability: cooling down' : 'Ability: ready';
});

export const hud = (
  <Stack spacing={8}>
    <ProgressBar width={240} value={healthFraction} />
    <Label text={live`Health: ${player.health} / ${player.maximumHealth}`} />
    <Label text={live`Ammo: ${player.ammo}`} />
    <Label text={live`Score: ${player.score}`} />
    <Label text={live`Equipment: ${player.equipment}`} />
    <Label text={ability} />
  </Stack>
);
// #endregion guide:combined-hud
