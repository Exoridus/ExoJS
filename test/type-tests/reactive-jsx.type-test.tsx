/** @jsxImportSource @codexo/exojs */
import { createState, Observable } from '@codexo/exojs';
import { Conditional, ForEach } from '@codexo/exojs/jsx';
import { jsxFunctionProps } from '@codexo/exojs/jsx';
import { Container } from '@codexo/exojs/rendering';
import { Label, Panel, ProgressBar, TextInput, Toggle, Widget } from '@codexo/exojs/ui';

const model = Observable.struct({ health: 75, maxHealth: 100 });
const [enabled, setEnabled] = createState(false);

export const snapshot = <ProgressBar value={model.health / model.maxHealth} />;
export const reader = <ProgressBar value={() => model.health / model.maxHealth} />;
export const state = <Toggle checked={enabled} onInput={setEnabled} />;
export const numericText = <Label text={() => model.health} />;
export const conditional = <Conditional when={enabled} render={() => <Panel />} />;

const inventory = Observable.struct({ items: [{ id: 'one', name: 'Sword' }] });

export const rows = (
  <ForEach
    items={() => inventory.items}
    keyBy={item => item.id}
    render={(item, index) => <Label text={() => `${index() + 1}. ${item().name.toUpperCase()}`} />}
  />
);

// Function data remains literal on props explicitly classified by their class.
export const input = <TextInput value="ready" filter={candidate => candidate.length < 20} />;
export const liveFilter = <TextInput filter={new Observable<(candidate: string) => boolean>(candidate => candidate.length < 10)} />;

// @ts-expect-error a numeric value reader cannot bind a boolean control
export const wrongReader = <Toggle checked={() => model.health} />;
// @ts-expect-error native value readers must return synchronous values
export const asyncReader = <ProgressBar value={async () => 0.5} />;
// @ts-expect-error conditional factories return native nodes synchronously
export const asyncBranch = <Conditional when={enabled} render={async () => <Panel />} />;
// @ts-expect-error stable keys are string, number, or symbol, not arbitrary objects
export const objectKey = <ForEach items={inventory.items} keyBy={item => item} render={() => <Panel />} />;
// @ts-expect-error events are callbacks, not observable handles
export const observedInput = <Toggle onInput={new Observable(() => undefined)} />;

const callback = (): number => 1;
const [readCallback, setCallback] = createState(callback);

setCallback(() => () => 2);
export const callbackResult: number = readCallback()();
// @ts-expect-error a setter function is an updater, so storing this callback needs an outer wrapper
setCallback(callback);

export class AsyncLayoutWidget extends Widget {
  // @ts-expect-error native layout preparation cannot continue after an async boundary
  protected override async _relayout(): Promise<void> {}
}

export class AsyncPaintWidget extends Widget {
  // @ts-expect-error native paint preparation must complete synchronously
  protected override async _repaint(): Promise<void> {}
}

// TypeScript cannot distinguish a writable data field from a setter. Metadata
// keeps a constructor's function data literal in both shapes.
class FactoryNode extends Container {
  public static readonly [jsxFunctionProps] = ['factory'] as const;
  public factory: () => Container;

  public constructor(options: { readonly factory: () => Container }) {
    super();
    this.factory = options.factory;
  }
}

export const factoryField = <FactoryNode factory={() => new Container()} />;
