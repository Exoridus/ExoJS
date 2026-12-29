// #region guide:combined-hud
/** @jsxImportSource @codexo/exojs */
import { computed, Observable } from '@codexo/exojs';
import { Label, ProgressBar, Stack } from '@codexo/exojs/ui';

export const player = Observable.struct({
  health: 80,
  maximumHealth: 100,
  ammo: 3,
  score: 0,
  equipment: 'Sword',
  cooldownSeconds: 0,
});

const healthFraction = computed(() => (player.maximumHealth > 0 ? player.health / player.maximumHealth : 0));
const ability = computed(() => {
  const { ammo, cooldownSeconds: cooldown } = player;

  if (ammo <= 0) {
    return 'Ability: out of ammo';
  }

  return cooldown > 0 ? 'Ability: cooling down' : 'Ability: ready';
});

export const hud = (
  <Stack spacing={8}>
    <ProgressBar width={240} value={healthFraction} />
    <Label text={() => `Health: ${player.health} / ${player.maximumHealth}`} />
    <Label text={() => `Ammo: ${player.ammo}`} />
    <Label text={() => `Score: ${player.score}`} />
    <Label text={() => `Equipment: ${player.equipment}`} />
    <Label text={ability} />
  </Stack>
);
// #endregion guide:combined-hud
