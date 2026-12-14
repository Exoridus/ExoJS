import { Color } from '#core/Color';
import { Container } from '#rendering/Container';
import { Drawable } from '#rendering/Drawable';
import { type DrawCommand, RenderEntryKind } from '#rendering/plan/renderCommand';
import { RenderPlanPlayer } from '#rendering/plan/RenderPlanPlayer';
import type { DrawScopeEntry, GroupScope, GroupScopeEntry, ScopeEntry } from '#rendering/plan/RenderScope';
import { RetainedInstructionSet } from '#rendering/plan/RetainedInstructionSet';
import type { RenderBackend } from '#rendering/RenderBackend';
import { WebGl2Backend } from '#rendering/webgl2/WebGl2Backend';
import { WebGpuBackend } from '#rendering/webgpu/WebGpuBackend';
import { WebGpuTransformStorage } from '#rendering/webgpu/WebGpuTransformStorage';

import { createGroupScopeDouble } from '../support/render-scope-double';

class ScopeDrawable extends Drawable {
  public constructor(public readonly id: string) {
    super();
    this.setLocalBounds(0, 0, 4, 4);
  }
}

const draw = (id: string, index: number, groupIndex: number | undefined): DrawScopeEntry => ({
  kind: RenderEntryKind.Draw,
  seq: index,
  zIndex: 0,
  command: {
    kind: RenderEntryKind.Draw,
    drawable: new ScopeDrawable(id),
    nodeIndex: index,
    seq: index,
    zIndex: 0,
    groupIndex,
    material: { rendererId: 1, blendMode: 0, textureId: -1, shaderId: -1, pipelineKey: 1, bindKey: 1, ownMaterial: false },
    minX: 0,
    minY: 0,
    maxX: 4,
    maxY: 4,
  },
});

const group = (scope: GroupScope): GroupScopeEntry => ({ kind: RenderEntryKind.Group, seq: 0, zIndex: 0, scope });

const ids = (entries: readonly ScopeEntry[]): string =>
  entries
    .filter(entry => entry.kind === RenderEntryKind.Draw)
    .map(entry => (entry.command.drawable as ScopeDrawable).id)
    .join(',');

const fixture = (): GroupScope =>
  createGroupScopeDouble([
    draw('a', 0, 1),
    draw('b', 1, 1),
    group(createGroupScopeDouble([draw('c', 2, 5), draw('d', 3, 5)])),
    draw('e', 4, 1),
    draw('f', 5, undefined),
    draw('g', 6, undefined),
    draw('h', 7, 6),
    draw('i', 8, 6),
    group(createGroupScopeDouble([draw('j', 9, 3), draw('k', 10, 3)])),
  ]);

describe('render plan scope preparation', () => {
  test('prepares every direct draw before playback while preserving nested painter order', () => {
    const events: string[] = [];
    const prepared = new Set<Drawable>();
    const legacy = vi.fn();
    const backend = {
      _prepareRenderScopeUpload(entries: readonly ScopeEntry[]) {
        events.push(`prepare:${ids(entries)}`);

        for (const entry of entries) {
          if (entry.kind === RenderEntryKind.Draw) {
            prepared.add(entry.command.drawable);
          }
        }
      },
      _prepareRenderGroupUpload: legacy,
      draw(drawable: ScopeDrawable) {
        expect(prepared.has(drawable)).toBe(true);
        events.push(drawable.id);

        return this;
      },
    } as unknown as RenderBackend;

    RenderPlanPlayer.playScope(fixture(), backend);

    expect(legacy).not.toHaveBeenCalled();
    expect(events).toEqual(['prepare:a,b,e,f,g,h,i', 'a', 'b', 'prepare:c,d', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'prepare:j,k', 'j', 'k']);
  });

  test('keeps observer ranges and instruction indices with scope preparation', () => {
    const runs: string[] = [];
    const slots: string[] = [];
    const ended: string[] = [];
    const backend = {
      _prepareRenderScopeUpload() {},
      _beginRenderGroup(entries: readonly ScopeEntry[], start: number, count: number) {
        runs.push(ids(entries.slice(start, start + count)));
      },
      _endRenderGroup(entries: readonly ScopeEntry[], start: number, count: number) {
        ended.push(ids(entries.slice(start, start + count)));
      },
      _prepareRenderInstructionSlot(command: DrawCommand, slot: { groupInstructionIndex: number; passInstructionIndex: number }) {
        slots.push(`${(command.drawable as ScopeDrawable).id}:${slot.groupInstructionIndex}:${slot.passInstructionIndex}`);
      },
      draw() {
        return this;
      },
    } as unknown as RenderBackend;

    RenderPlanPlayer.playScope(fixture(), backend);

    expect(runs).toEqual(['a,b', 'c,d', 'e', 'f', 'g', 'h,i', 'j,k']);
    expect(ended).toEqual(runs);
    expect(slots).toEqual(['a:0:0', 'b:1:1', 'c:0:2', 'd:1:3', 'e:0:4', 'f:0:5', 'g:0:6', 'h:0:7', 'i:1:8', 'j:0:9', 'k:1:10']);
  });

  test('preserves slot-only observers without a group range observer', () => {
    const slots: string[] = [];
    const backend = {
      _prepareRenderScopeUpload() {},
      _prepareRenderInstructionSlot(command: DrawCommand, slot: { groupInstructionIndex: number; passInstructionIndex: number }) {
        slots.push(`${(command.drawable as ScopeDrawable).id}:${slot.groupInstructionIndex}:${slot.passInstructionIndex}`);
      },
      draw() {
        return this;
      },
    } as unknown as RenderBackend;

    RenderPlanPlayer.playScope(fixture(), backend);

    expect(slots).toEqual(['a:0:0', 'b:1:1', 'c:0:2', 'd:1:3', 'e:0:4', 'f:0:5', 'g:0:6', 'h:0:7', 'i:1:8', 'j:0:9', 'k:1:10']);
  });

  test('keeps group ordinals when nested scopes use the legacy upload hook', () => {
    const contexts: Array<readonly [string, number, number, number, number]> = [];
    const backend: {
      _prepareRenderScopeUpload?: (entries: readonly ScopeEntry[]) => void;
      _prepareRenderGroupUpload: (
        entries: readonly ScopeEntry[],
        start: number,
        count: number,
        context: {
          groupInstructionCount: number;
          firstPassInstructionIndex: number;
          lastPassInstructionIndex: number;
          passGroupIndex: number;
        },
      ) => void;
      draw: () => unknown;
    } = {
      _prepareRenderScopeUpload() {
        delete backend._prepareRenderScopeUpload;
      },
      _prepareRenderGroupUpload(entries, start, count, context) {
        expect(Object.isFrozen(context)).toBe(true);
        contexts.push([
          ids(entries.slice(start, start + count)),
          context.groupInstructionCount,
          context.firstPassInstructionIndex,
          context.lastPassInstructionIndex,
          context.passGroupIndex,
        ]);
      },
      draw() {
        return this;
      },
    };

    RenderPlanPlayer.playScope(fixture(), backend as unknown as RenderBackend);

    expect(contexts).toEqual([
      ['c,d', 2, 2, 3, 1],
      ['j,k', 2, 9, 10, 6],
    ]);
  });

  test('unwinds failed preparation and aborts its retained capture before a successful retry', () => {
    const node = new Container();
    node.position.x = 7;
    const scope = createGroupScopeDouble([draw('a', 0, 1)]);
    const recording = new RetainedInstructionSet();
    scope.transformNode = node;
    scope.retainedRecordTarget = recording;
    const transforms: Array<number | null> = [];
    let failure = true;
    const begin = vi.fn();
    const end = vi.fn();
    const backend = {
      _prepareRenderScopeUpload(entries: readonly ScopeEntry[]) {
        if (failure && entries === scope.entries) {
          throw new Error('preparation failed');
        }
      },
      _setRenderGroupTransform(transform: { x: number } | null) {
        transforms.push(transform?.x ?? null);
      },
      _beginRetainedCapture: begin,
      _endRetainedCapture: end,
      draw() {
        return this;
      },
    } as unknown as RenderBackend;
    const root = createGroupScopeDouble([group(scope)]);

    expect(() => RenderPlanPlayer.playScope(root, backend)).toThrow('preparation failed');
    expect(transforms).toEqual([7, null]);
    expect(begin).toHaveBeenCalledOnce();
    expect(end).toHaveBeenCalledOnce();
    expect(recording.isRecording).toBe(false);
    expect(recording.hasRecording).toBe(false);

    failure = false;
    RenderPlanPlayer.playScope(root, backend);

    expect(recording.isValidFor(backend)).toBe(true);
    expect(transforms).toEqual([7, null, 7, null]);
    recording.dispose();
    node.destroy();
  });

  test.each([WebGl2Backend.prototype, WebGpuBackend.prototype])(
    'native scope packing skips nested entries and private-transform renderers',
    prototype => {
      const first = draw('first', 2, 1);
      first.command.drawable.setPosition(12, -9).setTint(new Color(10, 20, 30, 0.5));
      const second = draw('second', 7, 2);
      second.command.drawable.setPosition(-40, 60).setTint(new Color(40, 50, 60, 1));
      const privateTransform = draw('private', 5, 3);
      const nested = group(createGroupScopeDouble([draw('nested', 10, 1)]));
      const storage = new WebGpuTransformStorage();
      const receiver = {
        _prepareRenderGroupUpload: prototype._prepareRenderGroupUpload,
        _getTransformStorage: () => storage,
        _transformBuffer: storage.buffer,
        _writeTransformCommand(command: DrawCommand) {
          storage.writeCommand(command);
        },
        rendererRegistry: {
          resolve(drawable: Drawable) {
            return { consumesSharedTransform: drawable !== privateTransform.command.drawable };
          },
        },
      };

      prototype._prepareRenderScopeUpload.call(receiver as unknown as WebGl2Backend & WebGpuBackend, [
        first,
        nested,
        privateTransform,
        second,
      ]);

      expect(storage.buffer.writeCount).toBe(2);
      expect(storage.buffer.skippedWriteCount).toBe(1);
      expect(storage.buffer.count).toBe(8);
      expect(Array.from(storage.buffer.data.slice(16, 24))).toEqual([1, 0, -0, 1, 12, -9, 0, 0]);
      expect(Array.from(storage.buffer.data.slice(56, 64))).toEqual([1, 0, -0, 1, -40, 60, 0, 0]);
      expect(Array.from(storage.buffer.tintData.slice(8, 12))).toEqual([10, 20, 30, 128]);
      expect(Array.from(storage.buffer.tintData.slice(28, 32))).toEqual([40, 50, 60, 255]);
      storage.destroy();
    },
  );
});
