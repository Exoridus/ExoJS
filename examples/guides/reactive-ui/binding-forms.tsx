/** @jsxImportSource @codexo/exojs */
import { computed, createState, Observable } from '@codexo/exojs';
import { ProgressBar, Toggle } from '@codexo/exojs/ui';

// #region guide:binding-forms
const player = Observable.struct({ health: 75, maxHealth: 100 });
const ratio = computed(() => player.health / player.maxHealth);
const literal = <ProgressBar value={0.75} />;
const snapshot = <ProgressBar value={player.health / player.maxHealth} />;
const reader = <ProgressBar value={() => player.health / player.maxHealth} />;
const memo = <ProgressBar value={ratio} />;
// #endregion guide:binding-forms

// #region guide:control-input
const [enabled, setEnabled] = createState(false);
const toggle = <Toggle checked={enabled} onInput={setEnabled} />;
// #endregion guide:control-input
