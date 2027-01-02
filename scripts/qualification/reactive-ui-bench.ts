/// <reference lib="dom" />

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { cpus, platform, release, totalmem } from 'node:os';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

import type { Observable, ReadonlyObservable } from '@codexo/exojs';
import type { Container, RenderingContext, RenderNode } from '@codexo/exojs/rendering';
import type { WebGpuBackend } from '@codexo/exojs/rendering/sdk';
import { buildSync, version as esbuildVersion } from 'esbuild';
import { chromium } from 'playwright';

import { withBenchmarkLock } from '../../packages/exojs-bench/src/shared/benchmarkLock.ts';
import { parseNvidiaReading, startLoadMonitor, waitForIdle } from '../../packages/exojs-bench/src/shared/loadGuard.ts';
import { automatedBrowserOptions, browserProfile } from '../ci/browser-profiles.ts';

interface CellOptions {
  readonly countsOnly: boolean;
  readonly capture: boolean;
  readonly profile: boolean;
  readonly runtime: 'browser' | 'node';
  readonly backend: 'webgl2' | 'webgpu' | 'none';
  readonly nvidiaDevice?: string;
  readonly scenario: string;
  readonly mode: string;
  readonly objects: number;
  readonly samples: number;
  readonly steps: number;
  readonly warmup: number;
}

/** This function is serialized into the served page; all runtime dependencies stay inside it. */
const browserFixture = async (suppliedEngine?: object): Promise<void> => {
  const variant = suppliedEngine ? null : new URLSearchParams(location.search).get('variant');
  const exo = (suppliedEngine ?? (await import(`/engine-${variant}.js`))) as typeof import('@codexo/exojs') &
    typeof import('@codexo/exojs/rendering') &
    typeof import('@codexo/exojs/ui') &
    typeof import('@codexo/exojs/platform') &
    typeof import('@codexo/exojs/jsx');
  const host = globalThis as typeof globalThis & {
    runReactiveCell: (options: CellOptions) => Promise<Record<string, unknown>>;
    releaseReactiveCell?: () => { fixtureNodes: number; destroyedNodes: number };
    reactiveReady: boolean;
    startReactiveProfile?: () => Promise<void>;
    stopReactiveProfile?: () => Promise<void>;
  };

  host.runReactiveCell = async options => {
    const now = (): number => (options.countsOnly ? 0 : performance.now());
    const elapsed = (started: number): number | null => (options.countsOnly ? null : now() - started);
    const constructionStarted = now();
    const counters = {
      readers: 0,
      computeds: 0,
      targetWrites: 0,
      layout: 0,
      paint: 0,
      graphicsClear: 0,
      fixtureNodes: 0,
      disposedNodes: 0,
      rowFactories: 0,
      retainedCaptures: 0,
      retainedReconciles: 0,
      nativeCollects: 0,
      resourceIdentities: 0,
    };
    const snapshot = (): typeof counters => ({ ...counters });
    const difference = (after: typeof counters, before: typeof counters): Record<string, number> =>
      Object.fromEntries(Object.keys(after).map(key => [key, after[key as keyof typeof counters] - before[key as keyof typeof counters]]));
    const disposers: Array<() => void> = [];
    const frameErrors: string[] = [];
    const resourceBars: CountedBar[] = [];
    const toggles: CountedToggle[] = [];
    const toggleSources: Array<Observable<boolean>> = [];
    const seenResources = new WeakSet<RenderNode>();
    const rowKeys = new WeakMap<RenderNode, number>();
    const lifetime = { fixtureNodes: 0, destroyedNodes: 0 };
    const originalClear = exo.Graphics.prototype.clear;

    const warmUp = (update: () => void): { constructionMs: number | null; firstWarmupStepMs: number | null; warmupMs: number | null } => {
      const constructionMs = elapsed(constructionStarted);
      const firstStep = now();
      update();
      const firstWarmupStepMs = elapsed(firstStep);
      const remainingSteps = now();

      for (let index = 1; index < options.warmup; index++) {
        update();
      }

      return { constructionMs, firstWarmupStepMs, warmupMs: elapsed(remainingSteps) };
    };

    exo.Graphics.prototype.clear = function (): ReturnType<typeof originalClear> {
      counters.graphicsClear++;

      return originalClear.call(this);
    };

    class CountedBar extends exo.ProgressBar {
      public constructor() {
        super({ width: 18, height: 8, value: 0.5 });
        counters.fixtureNodes++;
        resourceBars.push(this);
      }

      public override get value(): number {
        return super.value;
      }

      public override set value(next: number) {
        counters.targetWrites++;
        super.value = next;
      }

      public get measureWidth(): number {
        return this.uiWidth;
      }

      public set measureWidth(next: number) {
        counters.targetWrites++;
        this.setSize(next, 8);
      }

      public override _relayout(): void {
        counters.layout++;
        super._relayout();
      }

      public override _repaint(): void {
        counters.paint++;
        super._repaint();
      }

      public override collect(...args: Parameters<typeof exo.ProgressBar.prototype.collect>): void {
        counters.nativeCollects++;
        super.collect(...args);
      }

      public override destroy(): void {
        if (!this.destroyed) {
          counters.disposedNodes++;
        }

        super.destroy();
      }
    }
    class CountedLabel extends exo.Label {
      public constructor(text: string) {
        super(text);
        counters.fixtureNodes++;
      }

      public override get text(): string {
        return super.text;
      }

      public override set text(next: string) {
        counters.targetWrites++;
        super.text = next;
      }

      public override _relayout(): void {
        counters.layout++;
        super._relayout();
      }

      public override _repaint(): void {
        counters.paint++;
        super._repaint();
      }

      public override destroy(): void {
        if (!this.destroyed) {
          counters.disposedNodes++;
        }

        super.destroy();
      }
    }
    class CountedToggle extends exo.Toggle {
      public constructor() {
        super({ width: 40, height: 20 });
        counters.fixtureNodes++;
      }

      public override get checked(): boolean {
        return super.checked;
      }

      public override set checked(value: boolean) {
        counters.targetWrites++;
        super.checked = value;
      }

      public override _relayout(): void {
        counters.layout++;
        super._relayout();
      }

      public override _repaint(): void {
        counters.paint++;
        super._repaint();
      }

      public override destroy(): void {
        if (!this.destroyed) {
          counters.disposedNodes++;
        }

        super.destroy();
      }
    }
    class CountedStack extends exo.Stack {
      public constructor(options: object) {
        super(options);
        counters.fixtureNodes++;
      }

      public override _relayout(): void {
        counters.layout++;
        super._relayout();
      }

      public override _repaint(): void {
        counters.paint++;
        super._repaint();
      }

      public override destroy(): void {
        if (!this.destroyed) {
          counters.disposedNodes++;
        }

        super.destroy();
      }
    }
    class SteppedPlatform extends exo.BrowserPlatform {
      public time = 0;
      public next: ((time: number) => void) | null = null;

      public constructor(canvas: HTMLCanvasElement) {
        super(canvas);
      }

      public override now(): number {
        return this.time;
      }

      public override requestFrame(callback: (time: number) => void): number {
        this.next = callback;

        return 1;
      }

      public override cancelFrame(): void {
        this.next = null;
      }

      public advance(): void {
        const callback = this.next;

        if (callback === null) {
          throw new Error('The controlled frame loop stopped.');
        }

        this.next = null;
        this.time += 1000 / 60;
        callback(this.time);
      }
    }

    const root = new exo.RetainedContainer();
    const fragment = (root as unknown as { _fragment?: Record<string, ((...args: unknown[]) => unknown) | undefined> })._fragment;

    if (fragment !== undefined) {
      for (const [method, key] of [
        ['capture', 'retainedCaptures'],
        ['reconcileLiveEntryChanges', 'retainedReconciles'],
      ] as const) {
        const original = fragment[method];

        if (typeof original === 'function') {
          fragment[method] = function (...args: unknown[]): unknown {
            counters[key]++;

            return original.apply(this, args);
          };
        }
      }
    }

    const bars: CountedBar[] = [];
    const sources: Array<Observable<number>> = [];
    const shared = new exo.Observable(0.5);
    const sharedMemo =
      options.mode === 'computed'
        ? exo.computed(() => {
            counters.computeds++;

            return shared.value;
          })
        : shared.map((value: number) => {
            counters.computeds++;

            return value;
          });
    let label: CountedLabel | null = null;
    let labelSource: Observable<string> | null = null;
    let measuredBar: CountedBar | null = null;
    let measuredSource: Observable<number> | null = null;
    let itemsSource: Observable<number[]> | null = null;
    let reconcileItems: ((items: number[]) => void) | null = null;
    let range: InstanceType<typeof exo.ForEach<number, number>> | null = null;
    let listRoot: CountedStack | null = null;
    let manualOrder: CountedBar[] = [];
    const initialItems = Array.from({ length: Math.min(options.objects, 128) }, (_, index) => index);

    const bind = exo.bindProperty as (target: object, key: string, source: ReadonlyObservable<unknown> | (() => unknown)) => () => void;

    const connect = <T>(target: object, key: string, source: ReadonlyObservable<T>, sharedValue = false): void => {
      if (options.mode === 'imperative') {
        return;
      }

      if (options.mode === 'reader') {
        disposers.push(
          bind(target, key, () => {
            counters.readers++;

            return source.value;
          }),
        );
      } else if (options.mode === 'computed') {
        const memo = sharedValue
          ? sharedMemo
          : exo.computed<unknown>(() => {
              counters.computeds++;

              return source.value;
            });
        disposers.push(
          bind(target, key, () => {
            counters.readers++;

            return memo.value;
          }),
        );
      } else {
        const memo = sharedValue
          ? sharedMemo
          : source.map(value => {
              counters.computeds++;

              return value;
            });
        disposers.push(bind(target, key, memo));
      }
    };

    if (options.scenario === 'toggle-states') {
      for (let index = 0; index < options.objects; index++) {
        const toggle = new CountedToggle();
        toggle.setPosition((index % 16) * 44, Math.floor(index / 16) * 24);
        root.addChild(toggle);
        toggles.push(toggle);
        const source = new exo.Observable(false);
        toggleSources.push(source);
        connect(toggle, 'checked', source);
      }
    } else if (options.scenario === 'deep-layout') {
      let parent: Container = root;

      for (let depth = 0; depth < 16; depth++) {
        const stack = new CountedStack({ direction: depth % 2 ? 'row' : 'column', spacing: 1 });
        const sibling = new CountedBar();
        parent.addChild(stack);
        stack.addChild(sibling);
        parent = stack;
      }

      if (options.runtime === 'browser') {
        label = new CountedLabel('12345678');
        labelSource = new exo.Observable('12345678');
        connect(label, 'text', labelSource);
        parent.addChild(label);
      } else {
        // Node mode exercises the same constraint depth without faking a text rasterizer.
        measuredBar = new CountedBar();
        measuredBar.measureWidth = 80;
        measuredSource = new exo.Observable(80);
        connect(measuredBar, 'measureWidth', measuredSource);
        parent.addChild(measuredBar);
      }
    } else if (options.scenario === 'list-reorder') {
      listRoot = new CountedStack({ direction: 'column', spacing: 1 });
      root.addChild(listRoot);
      itemsSource = new exo.Observable(initialItems);

      if ((options.mode === 'reader' || options.mode === 'computed') && typeof exo.ForEach === 'function') {
        range = new exo.ForEach({
          items: () => {
            counters.readers++;

            return itemsSource!.value;
          },
          keyBy: (item: number) => item,
          render: item => {
            counters.rowFactories++;
            const node = new CountedBar();
            const key = item();
            rowKeys.set(node, key);
            node.value = (key + 1) / (initialItems.length + 1);

            return node;
          },
        });
        listRoot.addChild(range);
      } else {
        const rows = new Map<number, CountedBar>();

        for (const id of initialItems) {
          counters.rowFactories++;
          const node = new CountedBar();
          rows.set(id, node);
          rowKeys.set(node, id);
          node.value = (id + 1) / (initialItems.length + 1);
          listRoot.addChild(node);
        }

        manualOrder = initialItems.map(id => rows.get(id)!);

        const reconcile = (items: number[]): void => {
          counters.readers++;
          manualOrder = items.map(id => rows.get(id)!);
          manualOrder.forEach((node, index) => listRoot!.addChildAt(node, index));
          listRoot!.layout();
        };

        if (options.mode === 'observable') {
          disposers.push(itemsSource.subscribe(reconcile));
        } else {
          reconcileItems = reconcile;
        }
      }
    } else {
      const transformOnly = options.scenario === 'fanout-transform';
      const sharedSource = options.scenario === 'fanout' || transformOnly;

      for (let index = 0; index < options.objects; index++) {
        const bar = new CountedBar();
        bar.setPosition((index % 32) * 22, Math.floor(index / 32) * 12);

        if (transformOnly) {
          bar.rotation = 0.5;
        }

        root.addChild(bar);
        bars.push(bar);
        const source = sharedSource ? shared : new exo.Observable(0.5);
        sources.push(source);
        connect(bar, transformOnly ? 'rotation' : 'value', source, sharedSource);
      }
    }

    const visibility = new exo.Observable(true);

    const releaseNodes = (): void => {
      for (const dispose of disposers) {
        dispose();
      }

      root.destroy();

      // These factory results are owned by this harness, outside JSX creation capture.
      for (const bar of resourceBars) {
        bar.destroy();
      }

      lifetime.fixtureNodes = counters.fixtureNodes;
      lifetime.destroyedNodes = counters.disposedNodes;
      exo.Graphics.prototype.clear = originalClear;

      if (lifetime.fixtureNodes !== lifetime.destroyedNodes) {
        throw new Error('The fixture did not destroy every widget it constructed.');
      }
    };

    if (options.scenario === 'hidden-reveal') {
      connect(root, 'visible', visibility);
    }

    const change = (index: number, value: number): void => {
      if (options.mode === 'imperative') {
        if (options.scenario === 'fanout-transform') {
          bars[index]!.rotation = value;
        } else {
          bars[index]!.value = value;
        }
      } else {
        sources[index]!.value = value;
      }
    };

    let step = 0;

    const inspectResource = (node: RenderNode | null): void => {
      if (node !== null && !seenResources.has(node)) {
        seenResources.add(node);
        counters.resourceIdentities++;
      }
    };

    const sampleResources = (): void => {
      for (const bar of resourceBars) {
        inspectResource(bar.barNode);
        inspectResource(bar.trackNode);
      }

      for (const toggle of toggles) {
        inspectResource(toggle.trackNode);
        inspectResource(toggle.fillNode);
        inspectResource(toggle.knobNode);
      }
    };

    const validate = (before: typeof counters): void => {
      const work = difference(snapshot(), before);

      if (options.scenario === 'fanout-transform' && bars.some(bar => bar.rotation !== (step % 2 ? 0.7 : 0.3))) {
        throw new Error('The transform fanout did not publish the expected rotation.');
      }

      if (
        options.scenario === 'unchanged' &&
        ['readers', 'computeds', 'targetWrites', 'layout', 'paint', 'graphicsClear', 'resourceIdentities'].some(key => work[key] !== 0)
      ) {
        throw new Error(`An unchanged demand repeated reactive or native work: ${JSON.stringify(work)}`);
      }

      if (options.scenario === 'list-reorder') {
        const rows = range?.rangeChildren ?? manualOrder;
        const expected = step % 2 ? [...initialItems].reverse() : initialItems;

        if (
          work.rowFactories !== 0 ||
          rows.length !== expected.length ||
          rows.some((node, index) => rowKeys.get(node) !== expected[index])
        ) {
          throw new Error('Keyed reordering recreated rows or published the wrong order.');
        }

        for (let index = 1; index < rows.length; index++) {
          if (rows[index]!.position.y <= rows[index - 1]!.position.y) {
            throw new Error('Reordered rows do not follow the Stack layout order.');
          }
        }
      }
    };

    const mutate = (): void => {
      step++;

      if (options.scenario === 'toggle-states') {
        for (let index = 0; index < toggles.length; index++) {
          if (options.mode === 'imperative') {
            toggles[index]!.checked = step % 2 !== 0;
          } else {
            toggleSources[index]!.value = step % 2 !== 0;
          }
        }
      } else if (options.scenario === 'single-change-large' || options.scenario === 'multiple-passes') {
        change(0, step % 2 ? 0.7 : 0.3);
      } else if (options.scenario === 'many-writes') {
        for (let write = 0; write < 100; write++) {
          change(0, (write + (step % 2)) / 101);
        }
      } else if (options.scenario === 'fanout' || options.scenario === 'fanout-independent' || options.scenario === 'fanout-transform') {
        const value = step % 2 ? 0.7 : 0.3;

        if (options.mode === 'imperative' || options.scenario === 'fanout-independent') {
          for (let index = 0; index < bars.length; index++) {
            change(index, value);
          }
        } else {
          shared.value = value;
        }
      } else if (options.scenario === 'deep-layout') {
        if (options.runtime === 'browser') {
          const value = step % 2 ? '1234567890123456' : '12345678';

          if (options.mode === 'imperative') {
            label!.text = value;
          } else {
            labelSource!.value = value;
          }
        } else {
          const value = step % 2 ? 160 : 80;

          if (options.mode === 'imperative') {
            measuredBar!.measureWidth = value;
          } else {
            measuredSource!.value = value;
          }
        }
      } else if (options.scenario === 'list-reorder') {
        const items = step % 2 ? [...initialItems].reverse() : initialItems;
        itemsSource!.value = items;

        if (options.mode === 'imperative') {
          reconcileItems!(items);
        }
      } else if (options.scenario === 'hidden-reveal') {
        const visible = step % 4 === 0;

        if (options.mode === 'imperative') {
          root.visible = visible;
        } else {
          visibility.value = visible;
        }

        change(0, step % 2 ? 0.7 : 0.3);
      }
    };

    if (options.runtime === 'node') {
      const request = (): void => {
        if (!root.visible) {
          return;
        }

        root.getBounds();
        sampleResources();
      };

      const update = (): void => {
        mutate();
        request();

        if (options.scenario === 'multiple-passes') {
          change(0, step % 2 ? 0.75 : 0.25);
          request();
          request();
          request();
        }
      };

      try {
        const phases = warmUp(update);

        const before = snapshot();
        const heapBeforeBytes = options.countsOnly ? null : process.memoryUsage().heapUsed;
        const samples: Array<{ elapsedMs: number | null; perStepMs: number | null; work: Record<string, number> }> = [];

        for (let sample = 0; sample < options.samples; sample++) {
          const counts = snapshot();
          const started = options.countsOnly ? 0 : performance.now();

          for (let index = 0; index < options.steps; index++) {
            update();
          }

          const elapsedMs = options.countsOnly ? null : performance.now() - started;
          samples.push({
            elapsedMs,
            perStepMs: elapsedMs === null ? null : elapsedMs / options.steps,
            work: difference(snapshot(), counts),
          });
        }

        validate(before);
        const values = samples
          .map(sample => sample.perStepMs)
          .filter((value): value is number => typeof value === 'number')
          .sort((a, b) => a - b);
        const percentile = (fraction: number): number | null =>
          values[Math.min(values.length - 1, Math.floor(fraction * values.length))] ?? null;
        const result = {
          options,
          build: exo.buildInfo,
          medianMs: percentile(0.5),
          p10Ms: percentile(0.1),
          p90Ms: percentile(0.9),
          samples,
          work: difference(snapshot(), before),
          phases,
          constructionAndWarmup: before,
          heapBeforeBytes,
          heapAfterBytes: options.countsOnly ? null : process.memoryUsage().heapUsed,
          lifetime,
          final: {
            firstValue: bars[0]?.value ?? null,
            firstRotation: bars[0]?.rotation ?? null,
            measuredWidth: measuredBar?.measureWidth ?? null,
            rowCount: (range?.rangeChildren ?? manualOrder).length,
            rowFactories: counters.rowFactories,
            visible: root.visible,
            firstChecked: toggles[0]?.checked ?? null,
          },
          limitations: [
            'Synthetic Node CPU experiment using the exact built release bundles; there is no browser, GPU, renderer traversal, retained-plan processing, glyph rasterization or render texture.',
            'Each demand reads root bounds and visible ProgressBar paint-resource getters. Repeated passes are repeated demands, not actual view or render-target passes.',
            'The deep-layout Node scenario changes explicit width through 16 alternating Stack ancestors; the browser scenario changes Label text.',
            'CPU samples include writes and public native demand getters. They are not browser or frame-time measurements.',
            'Heap deltas are process heapUsed without forced collection, and fixture node counts exclude engine-owned internal node allocations.',
          ],
        };

        return result;
      } finally {
        releaseNodes();
      }
    }

    if (options.backend === 'none') {
      throw new Error('Browser mode requires a rendering backend.');
    }

    const canvas = document.createElement('canvas');
    document.body.replaceChildren(canvas);
    const platform = new SteppedPlatform(canvas);
    const secondView = new exo.View(352, 240, 704, 480);
    const target = new exo.RenderTexture(704, 480);
    class ProbeScene extends exo.Scene {
      public override init(): void {
        this.root.addChild(root);
      }

      public override draw(context: RenderingContext): void {
        context.render(root);

        if (options.scenario === 'multiple-passes') {
          change(0, step % 2 ? 0.75 : 0.25);
          context.render(root, { view: secondView });
          context.renderTo(root, { target });
          context.render(root);
        }
      }
    }
    const app = new exo.Application({
      backend: { type: options.backend },
      canvas: { element: canvas, width: 704, height: 480, pixelRatio: 1 },
      platform,
      hello: false,
      clearColor: exo.Color.black,
      scenes: { ProbeScene },
      rendering: { webglAttributes: { antialias: false, preserveDrawingBuffer: true } },
    });
    app.onError.add((error: Error) => frameErrors.push(error.stack ?? error.message));

    try {
      await app.start(ProbeScene);

      if (app.backend.backendType !== options.backend) {
        throw new Error(`Requested ${options.backend}, received ${app.backend.backendType}.`);
      }

      const gl = options.backend === 'webgl2' ? canvas.getContext('webgl2')! : null;
      const debug = gl?.getExtension('WEBGL_debug_renderer_info');
      const info = options.backend === 'webgpu' ? (app.backend as WebGpuBackend).device.adapterInfo : undefined;
      const adapter =
        gl === null
          ? {
              vendor: info?.vendor,
              architecture: info?.architecture,
              device: info?.device,
              description: info?.description,
              fallback: info?.isFallbackAdapter,
            }
          : {
              vendor: gl.getParameter(debug?.UNMASKED_VENDOR_WEBGL ?? gl.VENDOR) as string,
              renderer: gl.getParameter(debug?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER) as string,
              version: gl.getParameter(gl.VERSION) as string,
            };

      if (options.nvidiaDevice !== undefined) {
        const device = Number(options.nvidiaDevice);
        const matches =
          info === undefined
            ? debug != null &&
              /nvidia/i.test(adapter.vendor ?? '') &&
              Number(/\((0x[\da-f]+)\)/i.exec(adapter.renderer ?? '')?.[1]) === device
            : info.isFallbackAdapter === false &&
              /^nvidia$/i.test(info.vendor) &&
              /^0x[\da-f]+$/i.test(info.device) &&
              Number(info.device) === device;

        if (!matches) {
          throw new Error(`Expected NVIDIA PCI device ${options.nvidiaDevice}, received ${JSON.stringify(adapter)}.`);
        }
      }

      const update = (): void => {
        mutate();
        platform.advance();

        if (root.visible) {
          sampleResources();
        }

        if (frameErrors.length > 0) {
          throw new Error(frameErrors.join('\n'));
        }
      };

      const drain = async (): Promise<number | null> => {
        const started = now();

        if (options.backend === 'webgpu') {
          await (app.backend as WebGpuBackend).device.queue.onSubmittedWorkDone();
        } else {
          gl!.finish();
        }

        const gpuDrainMs = elapsed(started);
        await new Promise<void>(done => requestAnimationFrame(() => done()));

        return gpuDrainMs;
      };

      const phases = { ...warmUp(update), warmupGpuDrainMs: await drain() };
      const before = snapshot();
      const heap = options.countsOnly
        ? null
        : ((performance as Performance & { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize ?? null);
      const samples: Array<Record<string, unknown>> = [];
      const statsKeys = [
        'submittedNodes',
        'culledNodes',
        'drawCalls',
        'batches',
        'renderPasses',
        'textureUploadBytes',
        'bufferUploadBytes',
      ] as const;

      if (options.profile) {
        await host.startReactiveProfile!();
      }

      for (let sample = 0; sample < options.samples; sample++) {
        const counts = snapshot();
        const totals: Record<string, number> = Object.fromEntries(statsKeys.map(key => [key, 0]));
        const started = options.countsOnly ? 0 : performance.now();

        for (let index = 0; index < options.steps; index++) {
          update();

          for (const key of statsKeys) {
            totals[key] += app.backend.stats[key];
          }
        }

        const elapsedMs = options.countsOnly ? null : performance.now() - started;
        const work = difference(snapshot(), counts);
        const gpuDrainMs = await drain();
        samples.push({
          elapsedMs,
          perStepMs: elapsedMs === null ? null : elapsedMs / options.steps,
          gpuDrainMs,
          work,
          rendering: totals,
        });
      }

      if (options.profile) {
        await host.stopReactiveProfile!();
      }

      validate(before);
      const after = snapshot();
      const values = samples
        .map(sample => sample.perStepMs)
        .filter((value): value is number => typeof value === 'number')
        .sort((a, b) => a - b);
      const percentile = (fraction: number): number | null =>
        values[Math.min(values.length - 1, Math.floor(fraction * values.length))] ?? null;
      const rows = range === null ? manualOrder : [...range.rangeChildren];
      const output = {
        options,
        build: exo.buildInfo,
        adapter,
        userAgent: navigator.userAgent,
        hardwareConcurrency: navigator.hardwareConcurrency,
        medianMs: percentile(0.5),
        p10Ms: percentile(0.1),
        p90Ms: percentile(0.9),
        samples,
        work: difference(after, before),
        phases,
        constructionAndWarmup: before,
        heapBeforeBytes: heap,
        heapAfterBytes: options.countsOnly
          ? null
          : ((performance as Performance & { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize ?? null),
        gpuMemoryBytes: app.backend.stats.gpuMemoryBytes,
        lifetime,
        final: {
          firstValue: bars[0]?.value ?? null,
          firstRotation: bars[0]?.rotation ?? null,
          label: label?.text ?? null,
          rowCount: rows.length,
          rowFactories: counters.rowFactories,
          visible: root.visible,
          firstChecked: toggles[0]?.checked ?? null,
        },
        limitations: [
          'CPU wall-clock includes writes, native preparation and command submission, not GPU completion.',
          'GPU drain is the wait after CPU submission and excludes the animation-frame yield; it is not GPU execution time.',
          'Heap is Chromium usedJSHeapSize without forced collection; it is not exact allocation or peak memory.',
          'Node counts cover fixture-created widgets, not all engine allocations.',
          'Retained counters instrument capture and reconcile method calls; GPU buffer upload bytes are reported separately.',
        ],
      };

      if (options.capture) {
        for (let frame = 0; frame < 120; frame++) {
          update();
          await new Promise<void>(done => requestAnimationFrame(() => done()));
        }

        if (options.scenario === 'hidden-reveal') {
          if (options.mode === 'imperative') {
            root.visible = true;
          } else {
            visibility.value = true;
          }

          platform.advance();
          await drain();
        }
      }

      return output;
    } finally {
      const release = (): { fixtureNodes: number; destroyedNodes: number } => {
        app.destroy();
        releaseNodes();
        target.destroy();
        secondView.destroy();
        platform.destroy();
        canvas.remove();
        delete host.releaseReactiveCell;

        return lifetime;
      };

      if (options.capture) {
        host.releaseReactiveCell = release;
      } else {
        release();
      }
    }
  };

  host.reactiveReady = true;
};

const { values } = parseArgs({
  options: {
    base: { type: 'string' },
    candidate: { type: 'string' },
    out: { type: 'string' },
    executable: { type: 'string' },
    'nvidia-device': { type: 'string' },
    port: { type: 'string', default: '39379' },
    objects: { type: 'string', default: '512' },
    samples: { type: 'string', default: '7' },
    steps: { type: 'string', default: '5' },
    warmup: { type: 'string', default: '10' },
    backend: { type: 'string', default: 'both' },
    runtime: { type: 'string', default: 'browser' },
    'counts-only': { type: 'boolean', default: false },
    'evidence-dir': { type: 'string' },
    'profile-dir': { type: 'string' },
    scenario: { type: 'string' },
    mode: { type: 'string' },
  },
});

if (!values.base || !values.candidate || !values.out) {
  throw new Error(
    'Usage: node scripts/qualification/reactive-ui-bench.ts --base <checkout> --candidate <checkout> --out <report.json> [--runtime browser|node] [--executable <chromium>]',
  );
}

const runtime = values.runtime;

if (runtime !== 'browser' && runtime !== 'node') {
  throw new Error('--runtime must be browser or node.');
}

if (values['nvidia-device'] !== undefined && (runtime !== 'browser' || !/^0x[\da-f]{4}$/i.test(values['nvidia-device']))) {
  throw new Error('--nvidia-device requires browser mode and a four-digit hexadecimal PCI device ID, such as 0x2c05.');
}

if (values['nvidia-device'] !== undefined && values['evidence-dir'] !== undefined && !values['counts-only']) {
  throw new Error('Hardware evidence requires --counts-only. Record timing and video in separate runs.');
}

if (!['both', 'webgl2', 'webgpu'].includes(values.backend)) {
  throw new Error('--backend must be both, webgl2 or webgpu.');
}

for (const key of ['objects', 'samples', 'steps', 'warmup', 'port'] as const) {
  if (!Number.isSafeInteger(Number(values[key])) || Number(values[key]) < 1) {
    throw new Error(`--${key} must be a positive integer.`);
  }
}

const output = resolve(values.out);
await mkdir(dirname(output), { recursive: true });
const evidenceDirectory = values['evidence-dir'] ? resolve(values['evidence-dir']) : null;
const profileDirectory = values['profile-dir'] ? resolve(values['profile-dir']) : null;

if (profileDirectory !== null) {
  if (runtime !== 'browser' || values['nvidia-device'] !== undefined || evidenceDirectory !== null) {
    throw new Error('--profile-dir requires a separate browser diagnostic run.');
  }

  await mkdir(profileDirectory, { recursive: true });
}

if (evidenceDirectory !== null) {
  if (runtime !== 'browser') {
    throw new Error('--evidence-dir requires the browser runtime.');
  }

  await mkdir(evidenceDirectory, { recursive: true });
}

const checkouts = { base: resolve(values.base), candidate: resolve(values.candidate) };
const paths = { base: '', candidate: '' };
const inputs: Record<
  string,
  {
    checkout: string;
    method: 'dist/exo.esm.js' | 'esbuild';
    bundle?: { version: string; entry: string; format: 'esm'; platform: 'browser'; minify: true };
    capturedPath: string;
    bytes: number;
    sha256: string;
    modules: string[];
  }
> = {};
const capturedDirectory = resolve(dirname(output), 'release-bundles');
await mkdir(capturedDirectory, { recursive: true });

for (const name of ['base', 'candidate'] as const) {
  const root = checkouts[name];
  const entry = ['', '/rendering', '/ui', '/platform', '/jsx'].map(domain => `export * from '@codexo/exojs${domain}';`).join('\n');
  const settings = { format: 'esm', platform: 'browser', minify: true } as const;
  const manifest = JSON.parse(await readFile(resolve(root, 'package.json'), 'utf8'));
  const bundled = manifest.exports['./ui']
    ? buildSync({
        absWorkingDir: root,
        tsconfigRaw: {},
        metafile: true,
        stdin: { contents: entry, resolveDir: root },
        bundle: true,
        ...settings,
        write: false,
      })
    : undefined;
  const bytes = bundled ? bundled.outputFiles[0]!.contents : await readFile(resolve(root, 'dist/exo.esm.js'));
  const modules = bundled
    ? Object.keys(bundled.metafile.inputs)
        .filter(id => id !== '<stdin>')
        .sort()
    : ['dist/exo.esm.js'];

  if (modules.some(id => !id.replaceAll('\\', '/').startsWith('dist/'))) {
    throw new Error(`Unexpected input outside the built runtime in ${name}.`);
  }

  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const capturedPath = resolve(capturedDirectory, `${name}-${sha256}.mjs`);
  await writeFile(capturedPath, bytes);
  inputs[name] = {
    checkout: root,
    method: bundled ? 'esbuild' : 'dist/exo.esm.js',
    ...(bundled ? { bundle: { version: esbuildVersion, entry, ...settings } } : {}),
    capturedPath,
    bytes: bytes.byteLength,
    sha256,
    modules,
  };
  paths[name] = capturedPath;
}

const html = `<!doctype html><meta charset="utf-8"><title>Reactive UI qualification</title><style>body{margin:0;background:#111}canvas{display:block}</style><script type="module">(${browserFixture.toString()})().catch(error=>{document.body.textContent=error.stack;throw error})</script>`;
const server = createServer((request, response) => {
  const path = new URL(request.url ?? '/', 'http://localhost').pathname;

  if (path === '/') {
    response.setHeader('content-type', 'text/html');
    response.end(html);

    return;
  }

  const input = path === '/engine-base.js' ? paths.base : path === '/engine-candidate.js' ? paths.candidate : null;

  if (input === null) {
    response.writeHead(404);
    response.end();

    return;
  }

  response.setHeader('content-type', 'text/javascript');
  createReadStream(input).pipe(response);
});
const report: Record<string, unknown> = {
  createdAt: new Date().toISOString(),
  inputs,
  runtime,
  countsOnly: values['counts-only'],
  profiled: profileDirectory !== null,
  host: {
    platform: platform(),
    release: release(),
    cpu: cpus()[0]?.model,
    logicalCpus: cpus().length,
    memoryBytes: totalmem(),
    node: process.version,
  },
  method:
    runtime === 'browser'
      ? 'Fresh page per cell; one Chromium process per backend, sequential base/candidate pairs, release bundles, controlled 60 Hz simulation, warmup excluded, GPU drain outside every CPU timing sample.'
      : 'One Node process, sequential base/candidate pairs, exact release bundles, fixture constructed and destroyed per cell, synthetic public geometry/paint-resource demand, warmup excluded; no DOM, browser or GPU.',
  browserProfiles: [],
  cells: [],
  failures: [],
};
const scenarios = values.scenario
  ? values.scenario.split(',')
  : [
      'unchanged',
      'single-change-large',
      'fanout',
      'many-writes',
      'deep-layout',
      'toggle-states',
      'list-reorder',
      'hidden-reveal',
      'multiple-passes',
    ];
const modes = values.mode ? values.mode.split(',') : ['imperative', 'observable', 'reader', 'computed'];

for (const scenario of scenarios) {
  if (
    ![
      'unchanged',
      'single-change-large',
      'fanout',
      'fanout-independent',
      'fanout-transform',
      'many-writes',
      'deep-layout',
      'toggle-states',
      'list-reorder',
      'hidden-reveal',
      'multiple-passes',
    ].includes(scenario)
  ) {
    throw new Error(`Unknown scenario: ${scenario}`);
  }
}

for (const mode of modes) {
  if (!['imperative', 'observable', 'reader', 'computed'].includes(mode)) {
    throw new Error(`Unknown mode: ${mode}`);
  }
}

const baseHasReaders =
  modes.some(mode => mode === 'reader' || mode === 'computed') &&
  typeof (await import(pathToFileURL(paths.base).href)).ForEach === 'function';
const backends =
  runtime === 'node'
    ? (['none'] as const)
    : values.backend === 'both'
      ? (['webgl2', 'webgpu'] as const)
      : [values.backend as 'webgl2' | 'webgpu'];
let browser: Awaited<ReturnType<typeof chromium.launch>> | null = null;

const run = async (): Promise<void> => {
  if (values['nvidia-device'] !== undefined && !values['counts-only']) {
    const reading = execFileSync('nvidia-smi', ['--query-gpu=name,driver_version,utilization.gpu', '--format=csv,noheader,nounits'], {
      encoding: 'utf8',
      timeout: 5000,
    }).trim();
    const device = parseNvidiaReading(reading);

    if (device === null) {
      throw new Error('Hardware timings require one monitored NVIDIA GPU.');
    }

    const monitor = startLoadMonitor(device);

    try {
      report.hardwareIdleBeforeLaunch = await waitForIdle(monitor, {
        stabilityMs: 15_000,
        idle: { cpu: 15, gpu: 10 },
        deadline: Date.now() + 60_000,
        signal: AbortSignal.timeout(61_000),
        onProgress: sample => console.log('Waiting for idle CPU/GPU:', sample.cpu, sample.gpu?.percent),
      });
    } finally {
      monitor.close();
    }
  }

  if (runtime === 'browser') {
    await new Promise<void>((done, reject) => {
      server.once('error', reject);
      server.listen(Number(values.port), '127.0.0.1', done);
    });
  }

  for (const backend of backends) {
    if (backend !== 'none') {
      const profile = browserProfile(backend === 'webgpu' ? 'chromium-webgpu' : 'chromium-webgl2', process.env);
      const launchOptions = {
        ...profile.launchOptions,
        args:
          values['nvidia-device'] === undefined
            ? [...(profile.launchOptions.args ?? [])]
            : backend === 'webgpu'
              ? [...(profile.launchOptions.args ?? []), '--enable-blink-features=WebGPUDeveloperFeatures']
              : ['--enable-webgl'],
        headless: profile.headless,
        executablePath: values.executable,
      };
      browser = await chromium.launch(automatedBrowserOptions('chromium', launchOptions));
      report.browser = browser.version();
      (report.browserProfiles as unknown[]).push({ backend, profile: profile.id, browser: browser.version(), launchOptions });
    }

    for (const scenario of scenarios) {
      for (const mode of modes) {
        for (const variant of ['base', 'candidate'] as const) {
          if (variant === 'base' && !baseHasReaders && (mode === 'reader' || mode === 'computed')) {
            continue;
          }

          const evidenceStem = `${variant}-${backend}-${scenario}-${mode}`;
          const evidence: { screenshot?: string; video?: string; animationFrames?: number } = {};
          const page =
            browser === null
              ? null
              : await browser.newPage({
                  viewport: { width: 704, height: 480 },
                  recordVideo: evidenceDirectory === null ? undefined : { dir: evidenceDirectory, size: { width: 704, height: 480 } },
                });
          page?.setDefaultTimeout(120000);
          const errors: string[] = [];
          page?.on('pageerror', error => errors.push(error.message));
          const options: CellOptions = {
            runtime,
            countsOnly: values['counts-only'],
            capture: evidenceDirectory !== null,
            profile: profileDirectory !== null,
            backend,
            nvidiaDevice: values['nvidia-device'],
            scenario,
            mode,
            objects: Number(values.objects),
            samples: Number(values.samples),
            steps: Number(values.steps),
            warmup: Number(values.warmup),
          };

          try {
            let result: Record<string, unknown>;

            if (page === null) {
              await browserFixture(await import(pathToFileURL(paths[variant]).href));
              const fixture = globalThis as typeof globalThis & {
                runReactiveCell: (options: CellOptions) => Promise<Record<string, unknown>>;
              };
              result = await fixture.runReactiveCell(options);
            } else {
              if (profileDirectory !== null) {
                const session = await page.context().newCDPSession(page);
                await session.send('Profiler.enable');
                await session.send('Profiler.setSamplingInterval', { interval: 200 });
                await page.exposeFunction('startReactiveProfile', () => session.send('Profiler.start'));
                await page.exposeFunction('stopReactiveProfile', async () => {
                  const { profile } = await session.send('Profiler.stop');
                  await writeFile(resolve(profileDirectory, `${evidenceStem}.cpuprofile`), JSON.stringify(profile));
                });
              }

              await page.goto(`http://127.0.0.1:${values.port}/?variant=${variant}`);
              await page.waitForFunction(() => (globalThis as typeof globalThis & { reactiveReady?: boolean }).reactiveReady === true);
              result = await page.evaluate(async options => {
                const fixture = globalThis as typeof globalThis & {
                  runReactiveCell: (options: CellOptions) => Promise<Record<string, unknown>>;
                };

                return await fixture.runReactiveCell(options);
              }, options);
            }

            if (page !== null && evidenceDirectory !== null) {
              evidence.screenshot = resolve(evidenceDirectory, `${evidenceStem}.png`);
              evidence.animationFrames = 120;
              await page.screenshot({ path: evidence.screenshot });
              const lifetime = await page.evaluate(() => {
                const fixture = globalThis as typeof globalThis & { releaseReactiveCell?: () => unknown };

                return fixture.releaseReactiveCell?.();
              });

              if (lifetime !== undefined) {
                result.lifetime = lifetime;
              }
            }

            (report.cells as unknown[]).push({ variant, ...result, evidence });
            console.log(
              `${runtime === 'node' ? 'node-demand' : backend} ${scenario} ${mode} ${variant}: ${values['counts-only'] ? 'counters verified' : `${String(result.medianMs)} ms/step`}`,
            );
          } catch (error) {
            const failure = { variant, options, error: error instanceof Error ? error.stack : String(error), pageErrors: errors };
            (report.failures as unknown[]).push(failure);
            console.error(JSON.stringify(failure));
          } finally {
            if (page !== null) {
              await page.evaluate(() => {
                const fixture = globalThis as typeof globalThis & { releaseReactiveCell?: () => unknown };
                fixture.releaseReactiveCell?.();
              });
            }

            const video = page?.video();
            await page?.close();

            if (video && evidenceDirectory !== null) {
              evidence.video = resolve(evidenceDirectory, `${evidenceStem}.webm`);
              await video.saveAs(evidence.video);
              await video.delete();
            }

            await writeFile(output, `${JSON.stringify(report, null, 2)}\n`);
          }
        }
      }
    }

    await browser?.close();
    browser = null;
  }
};

const runWithCleanup = async (retainLock?: () => void): Promise<void> => {
  const close = async (cleanup: () => Promise<void>): Promise<void> => {
    try {
      await cleanup();
    } catch (error) {
      retainLock?.();
      (report.failures as unknown[]).push({ phase: 'cleanup', error: error instanceof Error ? error.stack : String(error) });
    }
  };

  try {
    await run();
  } finally {
    await close(async () => {
      await browser?.close();
    });

    if (server.listening) {
      await close(() => new Promise<void>((done, reject) => server.close(error => (error ? reject(error) : done()))));
    }
  }
};

try {
  if (values['nvidia-device'] === undefined) {
    await runWithCleanup();
  } else {
    await withBenchmarkLock(runWithCleanup);
  }
} catch (error) {
  (report.failures as unknown[]).push({ phase: 'runner', error: error instanceof Error ? error.stack : String(error) });
} finally {
  await writeFile(output, `${JSON.stringify(report, null, 2)}\n`);
}

await stat(output);

if ((report.failures as unknown[]).length > 0) {
  process.exitCode = 1;
}
