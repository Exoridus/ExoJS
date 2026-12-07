/** @jsxImportSource @codexo/exojs */
import { expect } from 'vitest';
import { page, server, userEvent } from 'vitest/browser';

import { Application } from '#core/Application';
import { Color } from '#core/Color';
import { Observable } from '#core/Observable';
import { Scene } from '#core/scene/Scene';
import { FixedResolutionCanvasSizing } from '#core/sizing/FixedResolutionCanvasSizing';
import { ForEach } from '#jsx/ForEach';
import type { RenderNode } from '#rendering/RenderNode';
import { WebGl2Backend } from '#rendering/webgl2/WebGl2Backend';
import { WebGpuBackend } from '#rendering/webgpu/WebGpuBackend';
import { Label } from '#ui/Label';
import { Stack } from '#ui/Stack';
import { TextInput } from '#ui/TextInput';
import { Toggle } from '#ui/Toggle';

type BackendChoice = 'webgl2' | 'webgpu';
type RowId = 'alpha' | 'beta' | 'gamma';
type VisualState = 'initial' | 'accepted-reordered' | 'rejected';
interface Item {
  readonly id: RowId;
  readonly name: string;
}
interface Row {
  readonly node: Stack;
  readonly label: Label;
  readonly field: TextInput;
}

const width = 640;
const height = 420;
const poll = { timeout: 5_000, interval: 20 };

class ReactiveUiVisualScene extends Scene {
  public readonly enabled = new Observable(false);
  public readonly items = new Observable<readonly Item[]>([
    { id: 'alpha', name: 'Alpha' },
    { id: 'beta', name: 'Beta' },
    { id: 'gamma', name: 'Gamma' },
  ]);
  public readonly phase = new Observable('Initial: the model owns each control');
  public readonly counts = Observable.struct({ toggleInputs: 0, toggleChanges: 0, textInputs: 0, textChanges: 0 });
  public readonly rows = new Map<RowId, Row>();
  public readonly toggleRequests: boolean[] = [];
  public acceptInput = true;
  public factories = 0;
  public toggle!: Toggle;
  public range!: ForEach<Item, RowId>;
  public rowStack!: Stack;

  public override init(): void {
    this.toggle = (
      <Toggle
        label="Enabled (live binding)"
        checked={this.enabled}
        onInput={next => {
          this.toggleRequests.push(next);
          this.counts.toggleInputs++;

          if (this.acceptInput) {
            this.enabled.value = next;
          }
        }}
        onChange={() => {
          this.counts.toggleChanges++;
        }}
      />
    ) as Toggle;
    this.range = (
      <ForEach
        items={this.items}
        keyBy={item => item.id}
        render={(item, index) => {
          const label = (<Label text={() => `${index() + 1}. ${item().id}`} style={{ fontSize: 16 }} />) as Label;
          const field = (
            <TextInput
              width={320}
              value={() => item().name}
              onInput={next => {
                this.counts.textInputs++;

                if (this.acceptInput) {
                  const id = item().id;
                  this.items.value = this.items.value.map(value => (value.id === id ? { ...value, name: next.toUpperCase() } : value));
                }
              }}
              onChange={() => {
                this.counts.textChanges++;
              }}
            />
          ) as TextInput;
          const node = (
            <Stack direction="row" spacing={16} align="center">
              {label}
              {field}
            </Stack>
          ) as Stack;
          this.factories++;
          this.rows.set(item().id, { node, label, field });

          return node;
        }}
      />
    ) as ForEach<Item, RowId>;
    this.rowStack = (
      <Stack spacing={10}>
        <Label text="Stable keys: the focused row moves with its state" style={{ fontSize: 16 }} />
        {this.range}
        <Label text="A normal sibling follows the transparent range" style={{ fontSize: 14 }} />
      </Stack>
    ) as Stack;

    this.ui.addChild(
      <Stack x={24} y={24} spacing={12}>
        <Label text="Native reactive controls and keyed rows" style={{ fontSize: 24 }} />
        <Label text={this.phase} style={{ fontSize: 16 }} />
        {this.toggle}
        <Label
          text={() =>
            `Toggle input/change: ${this.counts.toggleInputs}/${this.counts.toggleChanges} | Text input/change: ${this.counts.textInputs}/${this.counts.textChanges}`
          }
          style={{ fontSize: 14 }}
        />
        {this.rowStack}
      </Stack>,
    );
  }
}

export interface ReactiveUiVisual {
  readonly app: Application;
  readonly scene: ReactiveUiVisualScene;
  readonly host: HTMLDivElement;
  readonly errors: readonly string[];
}

export interface ReactiveUiSnapshot {
  readonly state: VisualState;
  readonly canvas: HTMLCanvasElement;
}

export const createReactiveUiVisual = async (type: BackendChoice): Promise<ReactiveUiVisual> => {
  const host = document.createElement('div');
  host.style.cssText = `position: fixed; left: 8px; top: 8px; width: ${width}px; height: ${height}px;`;
  document.body.append(host);
  const errors: string[] = [];
  let app: Application | undefined;

  try {
    app = new Application({
      backend: { type },
      canvas: { width, height, pixelRatio: 1, sizing: new FixedResolutionCanvasSizing(), mount: host, tabIndex: 0 },
      clearColor: new Color(18, 24, 34),
      hello: false,
      scenes: { ReactiveUiVisualScene },
      rendering: { webglAttributes: { antialias: false, preserveDrawingBuffer: true } },
    });
    app.onError.add(error => errors.push(error.message));
    await app.start(ReactiveUiVisualScene);
    expect(app.backend).toBeInstanceOf(type === 'webgpu' ? WebGpuBackend : WebGl2Backend);
    expect(app.canvas).toBeInstanceOf(HTMLCanvasElement);
    expect(app.scenes.currentScene).toBeInstanceOf(ReactiveUiVisualScene);
    await document.fonts.ready;
    app.update();

    return { app, scene: app.scenes.currentScene as ReactiveUiVisualScene, host, errors };
  } catch (error) {
    try {
      await app?.destroy();
    } finally {
      host.remove();
    }

    throw error;
  }
};

const click = async (app: Application, node: RenderNode): Promise<void> => {
  const canvas = app.canvas as HTMLCanvasElement;
  const box = canvas.getBoundingClientRect();
  const bounds = node.getBounds();

  await userEvent.click(canvas, {
    position: {
      x: ((bounds.x + bounds.width / 2) * box.width) / app.width,
      y: ((bounds.y + bounds.height / 2) * box.height) / app.height,
    },
  });
};

/** Copy the actual presented canvas now; publishing PNGs later cannot disturb an active CDP crop. */
const snapshot = ({ app, scene, errors }: ReactiveUiVisual, state: VisualState): ReactiveUiSnapshot => {
  app.update();
  expect(errors).toEqual([]);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d')!;
  context.drawImage(app.canvas, 0, 0, width, height);
  const pixels = context.getImageData(0, 0, width, height).data;

  if (state === 'initial') {
    for (const [id, { field }] of scene.rows) {
      const { x, y, width: fieldWidth, height: fieldHeight } = field.getBounds();
      const middleY = Math.floor(y + fieldHeight / 2);
      const right = x + fieldWidth;
      const firstX = Math.floor(right) - 2;
      const border = [firstX, firstX + 1, firstX + 2].some(column => {
        const offset = (middleY * width + column) * 4;

        return pixels[offset] === 64 && pixels[offset + 1] === 84 && pixels[offset + 2] === 100;
      });

      expect(border, `${id}: right border at ${right}, ${middleY}`).toBe(true);
    }
  }

  for (const node of [scene.toggle, ...scene.range.rangeChildren]) {
    const bounds = node.getBounds();
    expect(bounds.x).toBeGreaterThanOrEqual(0);
    expect(bounds.y).toBeGreaterThanOrEqual(0);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(width);
    expect(bounds.y + bounds.height).toBeLessThanOrEqual(height);
    let painted = 0;

    for (let y = Math.floor(bounds.y); y < bounds.y + bounds.height; y++) {
      for (let x = Math.floor(bounds.x); x < bounds.x + bounds.width; x++) {
        const offset = (y * width + x) * 4;

        if (
          Math.abs(pixels[offset] - pixels[0]) + Math.abs(pixels[offset + 1] - pixels[1]) + Math.abs(pixels[offset + 2] - pixels[2]) >
          12
        ) {
          painted++;
        }
      }
    }

    expect(painted, `${state}: the native control must paint visible pixels`).toBeGreaterThan(16);
  }

  return { state, canvas };
};

export const exerciseReactiveUiVisual = async (
  fixture: ReactiveUiVisual,
  observe?: (label: string, milliseconds: number) => Promise<void>,
): Promise<readonly ReactiveUiSnapshot[]> => {
  const { app, scene } = fixture;
  const captures: ReactiveUiSnapshot[] = [];

  const record = async (state: VisualState): Promise<void> => {
    captures.push(snapshot(fixture, state));
    await observe?.(state, 600);
  };

  const alpha = scene.rows.get('alpha')!;
  const beta = scene.rows.get('beta')!;
  const gamma = scene.rows.get('gamma')!;
  const track = scene.toggle.trackNode;
  const knob = scene.toggle.knobNode;

  expect(track).not.toBeNull();
  expect(knob).not.toBeNull();
  expect(scene.toggle.checked).toBe(false);
  expect(scene.range.rangeChildren).toEqual([alpha.node, beta.node, gamma.node]);
  expect([scene.counts.toggleInputs, scene.counts.toggleChanges, scene.counts.textInputs, scene.counts.textChanges]).toEqual([0, 0, 0, 0]);
  await record('initial');

  await click(app, scene.toggle);
  await expect
    .poll(() => [scene.enabled.value, scene.toggle.checked, scene.counts.toggleInputs, scene.counts.toggleChanges], poll)
    .toEqual([true, true, 1, 1]);
  const fill = scene.toggle.fillNode;
  expect(fill).not.toBeNull();

  // Model synchronization is silent and reuses the same native Toggle resources.
  scene.enabled.value = false;
  app.update();
  expect(scene.toggle.fillNode).toBeNull();
  scene.enabled.value = true;
  app.update();
  expect(scene.toggle.fillNode).toBe(fill);
  expect(scene.toggle.trackNode).toBe(track);
  expect(scene.toggle.knobNode).toBe(knob);
  expect([scene.counts.toggleInputs, scene.counts.toggleChanges]).toEqual([1, 1]);

  await click(app, alpha.field);
  await expect.poll(() => alpha.field.focused && app.platform.textInputFocused, poll).toBe(true);
  await userEvent.keyboard('[ControlLeft>][KeyA][/ControlLeft]ada');
  await expect.poll(() => [alpha.field.value, scene.counts.textInputs, scene.counts.textChanges], poll).toEqual(['ADA', 3, 3]);
  expect([alpha.field.selectionStart, alpha.field.selectionEnd]).toEqual([3, 3]);

  scene.items.value = [
    { id: 'gamma', name: 'Gamma' },
    { id: 'alpha', name: 'ADA' },
    { id: 'beta', name: 'Beta renewed' },
  ];
  app.update();
  expect(scene.range.rangeChildren).toEqual([gamma.node, alpha.node, beta.node]);
  expect([gamma.label.text, alpha.label.text, beta.label.text]).toEqual(['1. gamma', '2. alpha', '3. beta']);
  expect(beta.field.value).toBe('Beta renewed');
  expect(alpha.field.focused).toBe(true);
  expect([alpha.field.selectionStart, alpha.field.selectionEnd]).toEqual([3, 3]);
  expect(scene.factories).toBe(3);

  for (const row of [gamma, alpha, beta]) {
    expect(row.node.parent).toBe(scene.rowStack);
    expect(row.field.destroyed).toBe(false);
  }

  expect(alpha.node.y).toBeCloseTo(gamma.node.y + gamma.node.uiHeight + scene.rowStack.spacing);
  expect(beta.node.y).toBeCloseTo(alpha.node.y + alpha.node.uiHeight + scene.rowStack.spacing);
  expect([scene.counts.toggleInputs, scene.counts.toggleChanges, scene.counts.textInputs, scene.counts.textChanges]).toEqual([1, 1, 3, 3]);
  scene.phase.value = 'Accepted: uppercase input, stable rows reordered';
  await record('accepted-reordered');

  scene.acceptInput = false;
  await click(app, scene.toggle);
  await expect.poll(() => scene.counts.toggleInputs, poll).toBe(2);
  expect([scene.enabled.value, scene.toggle.checked, scene.counts.toggleChanges]).toEqual([true, true, 1]);
  expect(scene.toggleRequests).toEqual([true, false]);
  await click(app, alpha.field);
  await expect.poll(() => alpha.field.focused && app.platform.textInputFocused, poll).toBe(true);
  await userEvent.keyboard('{End}x');
  await expect.poll(() => scene.counts.textInputs, poll).toBe(4);
  expect(alpha.field.value).toBe('ADA');
  expect(scene.items.value.find(item => item.id === 'alpha')?.name).toBe('ADA');
  expect([alpha.field.selectionStart, alpha.field.selectionEnd]).toEqual([3, 3]);
  expect([scene.counts.toggleChanges, scene.counts.textChanges]).toEqual([1, 3]);
  expect(scene.toggle.fillNode).toBe(fill);
  expect(scene.toggle.trackNode).toBe(track);
  expect(scene.toggle.knobNode).toBe(knob);
  expect(scene.range.rangeChildren).toEqual([gamma.node, alpha.node, beta.node]);
  expect(scene.factories).toBe(3);
  scene.phase.value = 'Rejected: proposals leave the model and controls unchanged';
  await record('rejected');
  expect(fixture.errors).toEqual([]);

  return captures;
};

/** Save the confirmed states after recording has stopped; each canvas holds an actual native frame. */
export const publishReactiveUiSnapshots = async (snapshots: readonly ReactiveUiSnapshot[], backend: BackendChoice): Promise<void> => {
  expect(snapshots.map(capture => capture.state)).toEqual(['initial', 'accepted-reordered', 'rejected']);

  for (const { state, canvas } of snapshots) {
    canvas.style.cssText = 'position: fixed; left: 8px; top: 8px; z-index: 1;';
    document.body.append(canvas);

    try {
      const bounds = canvas.getBoundingClientRect();
      expect(bounds.right).toBeLessThanOrEqual(window.innerWidth);
      expect(bounds.bottom).toBeLessThanOrEqual(window.innerHeight);
      await page.screenshot({
        element: canvas,
        path: `../../../.workspace/visual-review/current/reactive-ui-${state}-${backend}-${server.browser}.png`,
      });
    } finally {
      canvas.remove();
    }
  }
};

export const destroyReactiveUiVisual = async ({ app, scene, host }: ReactiveUiVisual): Promise<void> => {
  try {
    await app.destroy();
    expect(scene.enabled.subscriberCount).toBe(0);
    expect(scene.items.subscriberCount).toBe(0);
    expect(scene.phase.subscriberCount).toBe(0);
  } finally {
    host.remove();
  }
};
