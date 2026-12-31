import { Box3, Vector3 } from '@codexo/exojs/math';
import type { RenderingContext } from '@codexo/exojs/rendering';
import { Mesh3D, type Node3D, type SpatialView } from '@codexo/exojs/rendering/3d';

import type { Observer } from './bridge.ts';
import {
  ceiling,
  type Command,
  type NetworkStats,
  type Pass,
  type Resource,
  type Row,
  type Sample,
  type Trace,
  TreeBudget,
} from './protocol.ts';

interface Lab {
  snapshot(): NetworkStats;
  command(command: Command, peer: number): void;
}
interface Options {
  view: SpatialView;
  canvas: HTMLCanvasElement;
  overlay: HTMLElement;
  initial: Node3D;
  peers?: ReadonlyMap<Node3D, number>;
  lab?: Lab;
}
interface ViewEntry {
  view: SpatialView;
  active: boolean;
}

/** Read-only view over an explicitly registered spatial root. Re-index after structural or binding changes. */
export class SpatialInspector implements Observer {
  private ids = new WeakMap<Node3D, number>();
  private serial = 0;
  private nodes = new Map<number, Node3D>();
  private tree: Row[] = [];
  private resources: Resource[] = [];
  private truncated = false;
  private dirty = true;
  private selected = 0;
  private picking = false;
  private attached = false;
  private pending?: { capture: boolean; reply: (raw: string) => void };
  private passes: Pass[] = [];
  private previousCost = 0;
  private readonly box = new Box3();
  private readonly point = new Vector3();

  public constructor(private options: Options) {}

  public get active() {
    return this.attached;
  }

  public invalidate() {
    this.nodes.clear();
    this.tree = [];
    this.resources = [];
    this.dirty = true;
  }

  private index() {
    const { view, peers, initial } = this.options;
    const budget = new TreeBudget();
    const assets = new Map<number, Resource>();
    const stack: Array<[Node3D, number, number]> = [[view.root, 0, 0]];
    this.truncated = false;

    while (stack.length && this.tree.length < ceiling) {
      const [node, parent, inherited] = stack.pop()!;
      const id = this.ids.get(node) ?? ++this.serial;
      this.ids.set(node, id);

      const peer = peers?.get(node) ?? inherited;
      const mesh = node instanceof Mesh3D ? node : null;
      const geometry = mesh?.geometry;

      const resource: Resource | undefined =
        geometry && !assets.has(geometry.id)
          ? [geometry.id, geometry.label.slice(0, 40), geometry.vertices.byteLength + geometry.indices.byteLength]
          : undefined;

      const row: Row = [
        id,
        parent,
        (node.name || (mesh ? 'Mesh' : 'Group')).slice(0, 48),
        geometry?.id ?? 0,
        peer,
        (geometry?.indexCount ?? 0) / 3,
        mesh?.material.id ?? 0,
      ];

      if (!budget.accept(row, resource)) {
        this.truncated = true;
        break;
      }

      if (resource) {
        assets.set(resource[0], resource);
      }

      this.nodes.set(id, node);
      this.tree.push(row);
      const count = Math.min(node.children.length, ceiling - stack.length);

      if (count < node.children.length) {
        this.truncated = true;
      }

      for (let i = count - 1; i >= 0; i--) {
        stack.push([node.children[i]!, id, peer]);
      }
    }

    this.truncated ||= stack.length > 0;
    this.resources = [...assets.values()];

    if (!this.nodes.has(this.selected)) {
      const preferred = this.ids.get(initial) ?? 0;
      this.selected = this.nodes.has(preferred) ? preferred : this.tree[0]![0];
    }
  }

  public request(cmd: Command, reply: (raw: string) => void) {
    if (cmd === 'poll' || cmd === 'capture') {
      this.attached = true;

      if (!this.pending?.capture) {
        this.pending = { capture: cmd === 'capture', reply };
      }
    } else if (cmd === 'pick') {
      this.picking = !this.picking;
    } else if (cmd.startsWith('node:')) {
      const id = Number(cmd.slice(5));

      if (this.nodes.has(id)) {
        this.selected = id;
      }

      this.picking = false;
    } else if (this.attached) {
      this.options.lab?.command(cmd, this.tree.find(r => r[0] === this.selected)?.[4] ?? 0);
    }
  }

  public pick(event: PointerEvent) {
    if (!this.picking || !this.attached) {
      return false;
    }

    const { canvas, view } = this.options;
    const rect = canvas.getBoundingClientRect();
    const hit = view.pick(
      ((event.clientX - rect.left) * view.texture.width) / rect.width,
      ((event.clientY - rect.top) * view.texture.height) / rect.height,
      { mode: 'triangles' },
    );

    if (hit) {
      const id = this.ids.get(hit.node);

      if (id && this.nodes.has(id)) {
        this.selected = id;
      }
    }

    this.picking = false;

    return true;
  }

  public detach() {
    this.attached = this.picking = false;
    delete this.pending;
    this.options.overlay.hidden = true;
    this.options.canvas.style.cursor = '';
    this.invalidate();
    this.passes = [];
  }

  /** Invoke instead of view.render for each registered view in draw(). */
  public render(view: SpatialView, context: RenderingContext) {
    if (!this.pending) {
      view.render(context);

      return;
    }

    const start = performance.now();
    const rendered = view.render(context);
    const cpu = performance.now() - start;
    const m = view.metrics;

    if (rendered && m && this.passes.length < 16) {
      this.passes.push([
        view.label.slice(0, 48),
        cpu,
        m.drawCalls,
        m.opaqueDrawCalls,
        m.shadowDrawCalls,
        m.transparentDrawCalls,
        m.totalUploadedBytes,
      ]);
    }
  }

  public finish(context: RenderingContext, views: ViewEntry[]) {
    if (!this.attached) {
      return;
    }

    this.highlight();
    const pending = this.pending;

    if (!pending) {
      return;
    }

    delete this.pending;
    const passes = this.passes;
    this.passes = [];
    // The engine publishes frameTimeMs after draw, onFrame and flush.
    queueMicrotask(() => {
      if (!this.attached) {
        return;
      }

      const start = performance.now();

      if (!this.tree.length) {
        this.index();
      }

      const node = this.nodes.get(this.selected)!;
      const s = context.stats;
      const sample: Sample = {
        frame: s.frame,
        backend: context.backend.backendType === 'webgpu' ? 'webgpu' : 'webgl2',
        elapsed: s.rawFrameDeltaMs,
        cpu: s.frameTimeMs,
        gpu: s.gpuSampleMs ?? null,
        gpuFrame: s.gpuSampleMs == null ? null : (s.gpuSampleFrame ?? null),
        scope: s.gpuTimingScope ?? null,
        memory: s.gpuMemoryBytes,
        spatial: this.options.view.metrics?.gpuMemoryBytes ?? 0,
        uploads: s.bufferUploadBytes + s.textureUploadBytes,
        encoder: s.encoderRenderPasses ?? null,
        passes,
        selected: this.selected,
        position: [node.position.x, node.position.y, node.position.z],
        visible: node.worldVisible,
        picking: this.picking,
        targets: views.slice(0, 16).map(({ view, active }) => [view.label.slice(0, 48), view.texture.width, view.texture.height, active]),
        network: this.options.lab?.snapshot() ?? null,
        overhead: this.previousCost,
        capture: pending.capture,
      };
      const trace: Trace = { sample };

      if (this.dirty) {
        trace.tree = this.tree;
        trace.resources = this.resources;
        trace.truncated = this.truncated;
        this.dirty = false;
      }

      pending.reply(JSON.stringify(trace));
      this.previousCost = performance.now() - start;
    });
  }

  private highlight() {
    const { canvas, view, overlay } = this.options;
    canvas.style.cursor = this.picking ? 'crosshair' : '';
    const node = this.nodes.get(this.selected);
    overlay.hidden = true;

    if (!node || !node.worldVisible || node.destroyed || !(node instanceof Mesh3D)) {
      return;
    }

    const { min, max, empty } = node.getWorldBounds(this.box);

    if (empty) {
      return;
    }

    let left = 1,
      top = 1,
      right = -1,
      bottom = -1;

    for (let i = 0; i < 8; i++) {
      const v = this.point.set(i & 1 ? min.x : max.x, i & 2 ? min.y : max.y, i & 4 ? min.z : max.z);

      try {
        view.camera.viewProjectionMatrix.transformPoint(v, v);
      } catch {
        return;
      }

      left = Math.min(left, v.x);
      right = Math.max(right, v.x);
      top = Math.min(top, -v.y);
      bottom = Math.max(bottom, -v.y);
    }

    if (left >= right || top >= bottom) {
      return;
    }

    const rect = canvas.getBoundingClientRect();
    Object.assign(overlay.style, {
      left: `${rect.left + ((left + 1) * rect.width) / 2}px`,
      top: `${rect.top + ((top + 1) * rect.height) / 2}px`,
      width: `${((right - left) * rect.width) / 2}px`,
      height: `${((bottom - top) * rect.height) / 2}px`,
    });
    overlay.hidden = false;
  }
}
