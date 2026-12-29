/** @jsxImportSource @codexo/exojs */
import { Application, batch, bound, Color, computed, createState, FixedResolutionCanvasSizing, observable, Scene } from '@codexo/exojs';
import { Conditional, ForEach } from '@codexo/exojs/jsx';
import { Button, Label, ProgressBar, Stack, Toggle } from '@codexo/exojs/ui';

// #region guide:model
class Player {
  @observable accessor health = 100;
  @observable accessor maxHealth = 100;
  @observable accessor inventory = [
    { id: 'sword', name: 'Sword' },
    { id: 'shield', name: 'Shield' },
  ];

  @computed
  get healthRatio(): number {
    return this.maxHealth > 0 ? this.health / this.maxHealth : 0;
  }

  @bound
  @batch
  takeDamage(): void {
    this.health = Math.max(0, this.health - 10);
  }
}
// #endregion guide:model

// #region guide:hud
class ReactiveHudScene extends Scene {
  private readonly player = new Player();

  override init(): void {
    const player = this.player;
    const [showInventory, setShowInventory] = createState(true);

    this.ui.addChild(
      <Stack x={48} y={48} spacing={14}>
        <Label text={() => `HP: ${player.health} / ${player.maxHealth}`} style={{ fontSize: 28 }} />
        <ProgressBar width={320} height={16} value={() => player.healthRatio} />
        <Stack direction="row" spacing={8}>
          <Button label="Take damage" onClick={player.takeDamage} />
          <Button label="Restore" onClick={() => (player.health = player.maxHealth)} />
        </Stack>
        <Toggle label="Show inventory" checked={showInventory} onInput={setShowInventory} />
        <Conditional
          when={showInventory}
          render={() => (
            <Stack spacing={8}>
              <Label text="Inventory" style={{ fontSize: 20 }} />
              <ForEach
                items={() => player.inventory}
                keyBy={item => item.id}
                render={(item, index) => <Label text={() => `${index() + 1}. ${item().name}`} />}
              />
              <Button label="Reverse order" onClick={() => (player.inventory = [...player.inventory].reverse())} />
            </Stack>
          )}
        />
      </Stack>,
    );
  }
}
// #endregion guide:hud

const app = new Application({
  scenes: { ReactiveHudScene },
  canvas: { width: 960, height: 640, mount: document.body, sizing: new FixedResolutionCanvasSizing() },
  clearColor: new Color(12, 18, 26),
});

await app.start(ReactiveHudScene);
