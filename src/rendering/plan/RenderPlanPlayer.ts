import { Matrix } from '#math/Matrix';
import type { RenderBackend } from '#rendering/RenderBackend';

import type { PersistentSlotBundle, PersistentSlotDrawRecord } from './persistentSlotDraw';
import { RenderEntryKind } from './renderCommand';
import { RenderEffectExecutor } from './RenderEffectExecutor';
import type { RenderInstruction } from './RenderInstruction';
import type { RenderPlan } from './RenderPlan';
import type { GroupScope, RenderScope, ScopeEntry } from './RenderScope';
import {
  type RetainedBatchInstruction,
  type RetainedInstruction,
  RetainedInstructionKind,
  type RetainedInstructionSet,
  retainedLeaveGroupInstruction,
} from './RetainedInstructionSet';

interface RenderInstructionSlot {
  readonly groupInstructionIndex: number;
  readonly passInstructionIndex: number;
}

interface RenderGroupPlaybackContext {
  /** Number of instructions in this group's own draw run. */
  readonly groupInstructionCount: number;
  /**
   * Pass instruction index of this group's first draw, counted by the
   * enclosing scope. Scope-local: draws inside a nested sub-scope are not
   * included in the count.
   */
  readonly firstPassInstructionIndex: number;
  /** Last pass instruction index of this group's own run; same scope-local caveat. */
  readonly lastPassInstructionIndex: number;
  /** Ordinal of this group among the enclosing scope's own draw runs; nested scopes are not counted. */
  readonly passGroupIndex: number;
}

interface RenderPlanPlaybackContext {
  /**
   * The barrier continuation, built ONCE per playback rather than per barrier.
   *
   * `RenderEffectExecutor.play` needs a `(scope) => void` to re-enter playback
   * with, and the obvious inline arrow closes over `backend`, `hooks` and this
   * context - a fresh closure for every barrier, every frame, which on a
   * hundred filtered nodes is a hundred closures for one unchanging call.
   * Everything it captures is constant for the whole `play()`, so it belongs on
   * the context that is already created there.
   *
   * Built on FIRST use, not eagerly: a plan with no barrier never needs one,
   * and nested plans are the common case for exactly that shape - a node mask
   * renders its own subtree through its own `play()`, once per masked node per
   * frame. Allocating it up front made those scenes worse, not better.
   */
  playChildScope: ((scope: GroupScope) => void) | null;
  passInstructionIndex: number;
  passGroupIndex: number;
  activeGroupTransform: Matrix | null;
  groupTransformDepth: number;
  groupTransformScratch: Matrix[];
  /**
   * Active retained-capture recorder stack,
   * innermost last. Recorders STACK: a batch flushed (or an inner set
   * replayed) inside nested recording groups is appended to every active
   * target; instance bytes are stored once, owned by the innermost group.
   */
  captureTargets: RetainedInstructionSet[];
}

/**
 * Playback hooks the backend may implement. The render-group hooks describe a
 * batch unit as the entries range `entries[startIndex, startIndex + count)` -
 * every entry in that range is a {@link RenderEntryKind.Draw}, so the backend
 * reads each command via `entries[i].command`. The plan player no longer
 * materializes a `RenderGroup[]` per scope; the range carries the
 * same information allocation-free.
 *
 * Retained instruction-set hooks: a backend that supports
 * flush-level batch recording implements all four. Contract:
 *
 * - `_beginRetainedCapture(set)` - a retained group scope starts recording.
 *   The backend MUST flush any pending renderer batch BEFORE capture starts
 *   (so no batch spans the boundary; the enclosing group-transform switch
 *   already forces this on both shipped backends) and then append one
 *   {@link RetainedBatchInstruction} to every active capture set for each
 *   renderer flush until the matching end call.
 * - `_endRetainedCapture(set)` - the scope's playback ended. The backend MUST
 *   flush its pending batch INTO the still-active captures before removing
 *   `set` from its stack (the group's trailing draws belong to the set).
 * - `replayRetainedBatch(batch)` - replay one recorded batch: flush any
 *   pending live batch first (WebGPU: without ending the pass), then
 *   issue the batch from group-owned resources with all STATE resolved live
 *   (pipeline, projection/group uniforms, texture bindings) and bump stats
 *   from the descriptor.
 * - `_setRenderGroupTransform` MUST flush the pending batch while capturing
 *   (both shipped backends already treat a group as a flush boundary), so
 *   recorded batches never straddle an Enter/LeaveGroup marker.
 *
 * Ordering guarantee the player provides in return: every retained scope
 * (capture OR splice) is entered exclusively through a Group entry whose
 * `transformNode` is the retained boundary node - the collect switch only
 * marks/arms scopes of engaged RetainedContainers, and those are transform-
 * group boundaries by construction. The player therefore ALWAYS calls
 * `_setRenderGroupTransform` immediately before `_beginRetainedCapture` fires
 * or the first `replayRetainedBatch` of a spliced scope runs (and again on
 * scope exit). Because that switch is the flush boundary, a backend's pending
 * LIVE batch is guaranteed to have drained before any replay instruction
 * executes - backends may rely on this ordering invariant (the WebGL2 half
 * does, for its pending-live-batch vs. replay-instruction ordering); the
 * flush inside `replayRetainedBatch` is belt-and-braces only.
 *
 * Generation stamping: batch instructions are created with
 * {@link retainedGenerationUnstamped} and stamped via
 * {@link stampRetainedBatchGeneration} at capture end, once the bundle's
 * grow-only resources are final (growth during finalization bumps the
 * generation). A capture that never finalizes leaves the sentinel behind and
 * the set can never validate.
 */
interface RenderPlanPlaybackHooks {
  _beginDrawPlan?(nodeCount: number): void;
  _beginRenderGroup?(entries: readonly ScopeEntry[], startIndex: number, count: number): void;
  /** Native transform packing needs direct draws, independent of their batch runs. */
  _prepareRenderScopeUpload?(entries: readonly ScopeEntry[]): void;
  _prepareRenderGroupUpload?(entries: readonly ScopeEntry[], startIndex: number, count: number, context: RenderGroupPlaybackContext): void;
  _prepareRenderInstructionSlot?(instruction: RenderInstruction, slot: RenderInstructionSlot): void;
  _prepareDrawCommand?(instruction: RenderInstruction): void;
  _endRenderGroup?(entries: readonly ScopeEntry[], startIndex: number, count: number): void;
  _endDrawPlan?(): void;
  _setRenderGroupTransform?(transform: Matrix | null): void;
  _beginRetainedCapture?(set: RetainedInstructionSet): void;
  _endRetainedCapture?(set: RetainedInstructionSet): void;
  replayRetainedBatch?(batch: RetainedBatchInstruction): void;
  _drawPersistentOrder?(bundle: PersistentSlotBundle, order: Uint32Array, orderCount: number, offset: number, count: number): void;
}

/**
 * Length of the batch run starting at `entries[startIndex]` (which must be a
 * draw): the maximal span of consecutive draw entries sharing the same defined
 * `groupIndex`. A draw with `groupIndex === undefined` is its own singleton run
 * (it never coalesces), and any non-draw entry ends the run. This is exactly the
 * adjacency the (deleted) `collectRenderGroups` materialized, walked in place.
 */
const groupRunLength = (entries: readonly ScopeEntry[], startIndex: number): number => {
  const first = entries[startIndex];

  // Callers only enter with a draw at `startIndex`.
  const groupIndex = (first as Extract<ScopeEntry, { kind: RenderEntryKind.Draw }>).command.groupIndex;

  if (groupIndex === undefined) {
    return 1;
  }

  let count = 1;

  for (let i = startIndex + 1; i < entries.length; i++) {
    const entry = entries[i]!;

    if (entry.kind !== RenderEntryKind.Draw || entry.command.groupIndex !== groupIndex) {
      break;
    }

    count++;
  }

  return count;
};

/** @internal */
export class RenderPlanPlayer {
  /** Active playbacks borrow separate scratch arrays until their hooks finish. */
  private static readonly _groupTransformPool: Matrix[][] = [];

  public static play(plan: RenderPlan, backend: RenderBackend): void {
    const hooks = backend as RenderBackend & RenderPlanPlaybackHooks;

    hooks._beginDrawPlan?.(plan.nodeCount);

    const context = this._createPlaybackContext();

    try {
      for (const pass of plan.passes) {
        if (pass.target !== null && backend.renderTarget !== pass.target) {
          backend.setRenderTarget(pass.target);
        }

        if (backend.view !== pass.view) {
          backend.setView(pass.view);
        }

        if (pass.clearColor !== null) {
          backend.clear(pass.clearColor);
        }

        this._playScope(pass.root, backend, hooks, context);
      }
    } finally {
      try {
        hooks._endDrawPlan?.();
      } finally {
        this._groupTransformPool.push(context.groupTransformScratch);
      }
    }
  }

  public static playScope(scope: RenderScope, backend: RenderBackend): void {
    const hooks = backend as RenderBackend & RenderPlanPlaybackHooks;

    const context = this._createPlaybackContext();

    try {
      this._playScope(scope, backend, hooks, context);
    } finally {
      this._groupTransformPool.push(context.groupTransformScratch);
    }
  }

  private static _playScope(
    scope: RenderScope,
    backend: RenderBackend,
    hooks: RenderPlanPlaybackHooks,
    context: RenderPlanPlaybackContext,
  ): void {
    if (scope.kind === RenderEntryKind.Barrier) {
      RenderEffectExecutor.play(scope, backend, context.playChildScope ?? this._createChildScopeCallback(backend, hooks, context));

      return;
    }

    this._playGroup(scope, backend, hooks, context);
  }

  private static _playGroup(
    scope: GroupScope,
    backend: RenderBackend,
    hooks: RenderPlanPlaybackHooks,
    context: RenderPlanPlaybackContext,
  ): void {
    // Retained instruction splice: the collect switch left
    // this scope EMPTY and attached the recorded batch list - replay it in
    // O(batches) instead of walking entries. Truthy check: pooled scopes
    // always carry the field, but hand-built test scopes may omit it.
    if (scope.retainedInstructions) {
      this._replayRetainedInstructions(scope.retainedInstructions, hooks, context);

      return;
    }

    // Persistent-indexed root: the collect switch attached the order stream and
    // left this scope holding nothing but the live entries the stream is cut
    // around, one child scope per mark. The backend draws instance `i` from slot
    // `order[i]`, so the stream IS the draw order - nothing here may reorder,
    // group or split it beyond the cuts the record names. Truthy check: pooled
    // scopes always carry the field, but hand-built test scopes may omit it.
    const persistent = scope.persistentDraw;

    if (persistent && hooks._drawPersistentOrder !== undefined) {
      this._playPersistentDraw(scope, persistent, backend, hooks, context);

      return;
    }

    // Record arming: capture this scope's normal playback at
    // renderer-flush granularity. Skipped when the target already holds a
    // valid recording (the multi-render()/multi-play guard) or the backend
    // does not implement the capture hooks (dormant fallback). Truthy read:
    // see retainedInstructions above.
    const armed = scope.retainedRecordTarget;
    let recordTarget: RetainedInstructionSet | null = null;

    if (armed && hooks._beginRetainedCapture !== undefined && hooks._endRetainedCapture !== undefined && !armed.isValidFor(backend)) {
      recordTarget = armed;
      recordTarget.beginRecording(backend);
      context.captureTargets.push(recordTarget);
      hooks._beginRetainedCapture(recordTarget);
    }

    if (recordTarget === null) {
      this._playGroupEntries(scope, backend, hooks, context);

      return;
    }

    let failed = false;

    try {
      this._playGroupEntries(scope, backend, hooks, context);
    } catch (error) {
      failed = true;

      throw error;
    } finally {
      // The backend flushes its pending batch INTO the captures here (the
      // group's trailing draws), then the recorder leaves the stack.
      hooks._endRetainedCapture!(recordTarget);
      context.captureTargets.pop();

      if (failed) {
        recordTarget.abortRecording();
      } else {
        recordTarget.commitRecording();
      }
    }
  }

  /**
   * Issue the order stream segment by segment, playing the `i`-th mark's child
   * scope between the segments its position separates. A mark at the very
   * start, at the very end, or directly after another mark leaves no empty
   * segment behind: a zero-length draw is never issued.
   */
  private static _playPersistentDraw(
    scope: GroupScope,
    record: PersistentSlotDrawRecord,
    backend: RenderBackend,
    hooks: RenderPlanPlaybackHooks,
    context: RenderPlanPlaybackContext,
  ): void {
    const { bundle, order, count, markPositions, markCount } = record;
    const entries = scope.entries;
    let cursor = 0;

    for (let i = 0; i < markCount; i++) {
      const position = markPositions[i]!;

      if (position > cursor) {
        hooks._drawPersistentOrder!(bundle, order, count, cursor, position - cursor);
        cursor = position;
      }

      const entry = entries[i];

      if (entry?.kind === RenderEntryKind.Group) {
        this._playGroup(entry.scope, backend, hooks, context);
      }
    }

    if (count > cursor) {
      hooks._drawPersistentOrder!(bundle, order, count, cursor, count - cursor);
    }
  }

  private static _playGroupEntries(
    scope: GroupScope,
    backend: RenderBackend,
    hooks: RenderPlanPlaybackHooks,
    context: RenderPlanPlaybackContext,
  ): void {
    const entries = scope.entries;

    // Phase 1 - populate the CPU transform buffer for all groups in this scope
    // before any renderer draws execute. Without this separation, each
    // per-group upload changes the buffer hash while a renderer holds an
    // in-flight batch; the next flush detects the changed hash and re-uploads
    // the growing buffer, producing O(groups²) GPU transform writes per pass
    // (measured: ~240 KB/frame for 100 NineSlice sprites across 8 textures,
    // ~600 MB/frame for 5000 RepeatingSprites). Writing every group's
    // transforms first ensures the hash is stable by the time the first flush
    // calls bindTransformBufferTexture/getTransformStorageBuffer, so all
    // subsequent flushes within the same scope find an unchanged hash and skip
    // the upload entirely.
    //
    // Native packing does not consume batch boundaries or their metadata, so
    // it walks the scope once. Custom grouped upload hooks keep their ranges
    // and immutable context snapshots.
    if (hooks._prepareRenderScopeUpload !== undefined) {
      hooks._prepareRenderScopeUpload(entries);
    } else if (hooks._prepareRenderGroupUpload !== undefined) {
      let preInstructionIndex = context.passInstructionIndex;
      let groupOrdinal = 0;

      for (let i = 0; i < entries.length;) {
        if (entries[i]!.kind !== RenderEntryKind.Draw) {
          i++;

          continue;
        }

        const count = groupRunLength(entries, i);

        hooks._prepareRenderGroupUpload(
          entries,
          i,
          count,
          this._createRenderGroupPlaybackContext(count, preInstructionIndex, context.passGroupIndex + groupOrdinal),
        );
        preInstructionIndex += count;
        groupOrdinal++;
        i += count;
      }
    }

    // Phase 2 - execute draws in document order. Transform writes are already
    // done. Range observers retain the same `groupIndex` adjacency as the
    // legacy upload pre-pass.
    let groupStart = -1;
    let groupCount = 0;
    let currentInstructionIndex = 0;
    let previousGroupIndex: number | undefined;
    const needsGroupRange = hooks._beginRenderGroup !== undefined || hooks._endRenderGroup !== undefined;

    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i]!;

      if (entry.kind === RenderEntryKind.Draw) {
        if (
          groupStart === -1 ||
          (!needsGroupRange && (previousGroupIndex === undefined || entry.command.groupIndex !== previousGroupIndex))
        ) {
          groupStart = i;
          // Only range observers need a lookahead. Native backends derive the
          // same group ordinals from adjacency during the draw walk itself.
          groupCount = needsGroupRange ? groupRunLength(entries, i) : 0;
          currentInstructionIndex = 0;

          hooks._beginRenderGroup?.(entries, groupStart, groupCount);
          context.passGroupIndex++;
        }

        // Allocate the per-draw instruction slot only when a backend consumes
        // it. No shipped backend implements `_prepareRenderInstructionSlot`, so
        // skipping the `Object.freeze` slot allocation removes per-draw garbage
        // from the playback hot path while preserving the extension point.
        if (hooks._prepareRenderInstructionSlot !== undefined) {
          const slot = this._createRenderInstructionSlot(currentInstructionIndex, context.passInstructionIndex);

          hooks._prepareRenderInstructionSlot(entry.command, slot);
        }

        hooks._prepareDrawCommand?.(entry.command);
        backend.draw(entry.command.drawable);

        currentInstructionIndex++;
        context.passInstructionIndex++;
        previousGroupIndex = entry.command.groupIndex;

        if (needsGroupRange && currentInstructionIndex === groupCount) {
          hooks._endRenderGroup?.(entries, groupStart, groupCount);
          groupStart = -1;
          groupCount = 0;
          currentInstructionIndex = 0;
        }
      } else if (entry.kind === RenderEntryKind.Group) {
        groupStart = -1;
        const transformNode = entry.scope.transformNode;

        if (transformNode !== null && hooks._setRenderGroupTransform !== undefined) {
          const outer = context.activeGroupTransform;
          const scratch = (context.groupTransformScratch[context.groupTransformDepth] ??= new Matrix());

          // The boundary node's global transform is relative to the nearest
          // ENCLOSING group (identity-parent convention), so nested
          // retained groups compose onto the outer group's world matrix.
          scratch.copy(outer === null ? transformNode.getWorldTransform() : transformNode.getGlobalTransform());

          if (outer !== null) {
            scratch.combine(outer);
          }

          context.groupTransformDepth++;
          context.activeGroupTransform = scratch;
          hooks._setRenderGroupTransform(scratch);

          // Group-transform markers: active recorders learn
          // the nested boundary as a LIVE node reference - never a captured
          // matrix - so replay composes the group matrix of the day. The
          // transform switch above already flushed the pending batch into the
          // recorders (hook contract), so no batch straddles the marker.
          if (context.captureTargets.length > 0) {
            this._appendToCaptures(context, { kind: RetainedInstructionKind.EnterGroup, node: transformNode });
          }

          try {
            this._playGroup(entry.scope, backend, hooks, context);
          } finally {
            context.groupTransformDepth--;
            context.activeGroupTransform = outer;
            hooks._setRenderGroupTransform(outer);

            if (context.captureTargets.length > 0) {
              this._appendToCaptures(context, retainedLeaveGroupInstruction);
            }
          }
        } else {
          this._playGroup(entry.scope, backend, hooks, context);
        }
      } else {
        groupStart = -1;
        // Barrier subtrees collect in world space (a barrier-bearing child
        // escapes the group-relative convention), so their playback
        // must not apply the group uniform.
        const suspended = context.activeGroupTransform;

        if (suspended !== null) {
          context.activeGroupTransform = null;
          hooks._setRenderGroupTransform?.(null);
        }

        try {
          RenderEffectExecutor.play(
            entry.scope,
            backend,
            context.playChildScope ?? this._createChildScopeCallback(backend, hooks, context),
          );
        } finally {
          if (suspended !== null) {
            context.activeGroupTransform = suspended;
            hooks._setRenderGroupTransform?.(suspended);
          }
        }
      }
    }
  }

  /**
   * Replay a recorded instruction set for a spliced group scope:
   * O(batches) backend dispatches. Group markers re-compose the
   * LIVE nested-boundary matrices through the same scratch logic the entry
   * path uses (camera pan and group moves stay one-matrix-cheap); batches go
   * to the backend's `replayRetainedBatch` hook, which resolves all STATE
   * (pipeline, projection/group uniforms, textures) live and reuses only the
   * recorded DATA. While an OUTER group records, every replayed instruction
   * is appended to the active recorders verbatim - same descriptors, same
   * buffers.
   */
  private static _replayRetainedInstructions(
    set: RetainedInstructionSet,
    hooks: RenderPlanPlaybackHooks,
    context: RenderPlanPlaybackContext,
  ): void {
    const instructions = set.instructions;
    const capturing = context.captureTargets.length > 0;
    // Restore stack for Enter/LeaveGroup markers (balanced by construction -
    // the recorder appends them in matched pairs). Shared scratch, non-
    // reentrant: replayed sets are flat (no nested _playGroup below them).
    const outerStack = RenderPlanPlayer._replayOuterStack;
    const outerBase = outerStack.length;

    try {
      for (let i = 0; i < instructions.length; i++) {
        // In-bounds: i < length.
        const instruction = instructions[i]!;

        if (capturing) {
          this._appendToCaptures(context, instruction);
        }

        if (instruction.kind === RetainedInstructionKind.Batch) {
          hooks.replayRetainedBatch?.(instruction);
        } else if (instruction.kind === RetainedInstructionKind.EnterGroup) {
          const outer = context.activeGroupTransform;
          const scratch = (context.groupTransformScratch[context.groupTransformDepth] ??= new Matrix());

          scratch.copy(outer === null ? instruction.node.getWorldTransform() : instruction.node.getGlobalTransform());

          if (outer !== null) {
            scratch.combine(outer);
          }

          outerStack.push(outer);
          context.groupTransformDepth++;
          context.activeGroupTransform = scratch;
          hooks._setRenderGroupTransform?.(scratch);
        } else if (outerStack.length > outerBase) {
          const outer = outerStack.pop() ?? null;

          context.groupTransformDepth--;
          context.activeGroupTransform = outer;
          hooks._setRenderGroupTransform?.(outer);
        }
      }
    } finally {
      // Unwind any unbalanced markers (only reachable on a mid-replay throw).
      while (outerStack.length > outerBase) {
        const outer = outerStack.pop() ?? null;

        context.groupTransformDepth--;
        context.activeGroupTransform = outer;
        hooks._setRenderGroupTransform?.(outer);
      }
    }
  }

  private static _appendToCaptures(context: RenderPlanPlaybackContext, instruction: RetainedInstruction): void {
    const targets = context.captureTargets;

    for (let i = 0; i < targets.length; i++) {
      // In-bounds: i < length.
      targets[i]!.append(instruction);
    }
  }

  /** Shared marker-restore scratch for {@link _replayRetainedInstructions}. */
  private static readonly _replayOuterStack: Array<Matrix | null> = [];

  /**
   * Build and cache the context's barrier continuation - see
   * {@link RenderPlanPlaybackContext.playChildScope}.
   *
   * Split from the null check at the call sites on purpose. V8 allocates a
   * function's closure scope on ENTRY, so folding the check in here would pay
   * for the arrow below on every barrier, cached or not, and the caching would
   * buy nothing.
   */
  private static _createChildScopeCallback(
    backend: RenderBackend,
    hooks: RenderPlanPlaybackHooks,
    context: RenderPlanPlaybackContext,
  ): (scope: GroupScope) => void {
    return (context.playChildScope = (childScope: GroupScope): void => {
      this._playScope(childScope, backend, hooks, context);
    });
  }

  private static _createPlaybackContext(): RenderPlanPlaybackContext {
    return {
      playChildScope: null,
      passInstructionIndex: 0,
      passGroupIndex: 0,
      activeGroupTransform: null,
      groupTransformDepth: 0,
      groupTransformScratch: this._groupTransformPool.pop() ?? [],
      captureTargets: [],
    };
  }

  private static _createRenderGroupPlaybackContext(
    groupInstructionCount: number,
    firstPassInstructionIndex: number,
    passGroupIndex: number,
  ): RenderGroupPlaybackContext {
    return Object.freeze({
      groupInstructionCount,
      firstPassInstructionIndex,
      lastPassInstructionIndex: firstPassInstructionIndex + groupInstructionCount - 1,
      passGroupIndex,
    });
  }

  private static _createRenderInstructionSlot(groupInstructionIndex: number, passInstructionIndex: number): RenderInstructionSlot {
    return Object.freeze({
      groupInstructionIndex,
      passInstructionIndex,
    });
  }
}
