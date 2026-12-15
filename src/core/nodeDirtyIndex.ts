import type { SceneNode } from './SceneNode';

/**
 * What changed about a node. A single mark carries a mask, so one mutation that
 * touches two channels costs one entry.
 * @internal
 */
export const enum DirtyChannel {
  /** The node's own transform moved; its baked row is out of date. */
  Transform = 1 << 0,
  /**
   * The node's visual content changed in a way a recorded product cannot
   * express by rewriting a row - a different texture, geometry, blend mode,
   * filter, or visibility. A consumer that sees one has to rebuild.
   */
  Content = 1 << 1,
  /**
   * Only the node's tint changed. Split out of {@link Content} because it is
   * the one content change a recorded product CAN express in place: tint lives
   * in a per-row store parallel to the transform rows, so the change is a row
   * write rather than a re-record. A tint write marks this channel and not
   * `Content`, which is what lets a consumer tell "only tints moved" from
   * "something changed that I cannot patch".
   */
  Tint = 1 << 2,
  /**
   * The node's child list changed - an add, a removal, a reorder, or a
   * visibility flip on a child. Split from {@link Content} because the two ask
   * different questions of a consumer: a content change invalidates what was
   * recorded ABOUT a node, whereas a structure change says the set of nodes
   * below this one is no longer the set that was recorded, so a consumer that
   * keeps a per-child product has to re-derive this node's children and nothing
   * else.
   */
  Structure = 1 << 3,
  /**
   * Only the node's effect changed - its mask, clip, filters or texture cache.
   * Split from {@link Content} because a retained product never records an
   * effect: the node that carries one is re-dispatched live on every replay
   * and reads the effect as it is then. A consumer that holds the node as
   * such a live entry can therefore keep its product; one that recorded the
   * node as ordinary content cannot, and the content revision still moves so
   * it rebuilds as before.
   */
  Effect = 1 << 4,
}

/**
 * Generations retained at once. A consumer that has not looked for longer than
 * this rebuilds from the scene graph instead, which is the same answer it gets
 * today when its keys no longer match - so the window is a cost/benefit choice,
 * not a correctness one.
 *
 * Eight frames: long enough that a root drawn every frame, or every other frame
 * behind a paused scene, always finds its cursor inside the window, and short
 * enough that the retained marks stay proportional to what recently moved
 * rather than to the scene.
 */
const RETAINED_GENERATIONS = 8;

/**
 * Marks one generation holds before the window rotates on its own, whatever is
 * driving frames.
 *
 * Rotation is normally a frame boundary, and an application whose frame loop
 * runs reaches one every frame. One that renders without that loop - `stop()`
 * followed by direct `render` calls, which is how a fixed-step host or a
 * benchmark drives the engine - reaches no frame boundary at all, and without a
 * second bound the open generation would grow for the life of the process: the
 * marks are never retired, so every read scans everything ever marked. The cap
 * turns that into a bound, at the cost of retiring marks a consumer may not
 * have read yet - which is reported through `covers` and answered by a rebuild,
 * the same way a cursor ageing out of the window already is.
 *
 * Sized so that per-frame mutation never reaches it and only a bulk scene
 * change does: a driver that marks more than this between two reads has changed
 * more than a consumer could have patched anyway.
 */
const MARKS_PER_GENERATION = 16_384;

/**
 * One generation's marks. `count` is the logical length; the arrays keep their
 * backing store across recycles and hold `null`/`0` in the slots above it, so
 * marking stays allocation-free once a generation's high-water mark is reached
 * without the retired entries pinning the nodes they named.
 */
interface DirtyBucket {
  generation: number;
  /** Mark sequence when this generation opened - the window test reads it. */
  firstSequence: number;
  /**
   * Highest mark sequence written into this bucket - the skip test reads it. A
   * reader whose cursor is at or past it has already seen everything here, and
   * scanning the entries would only re-derive that one comparison at a time.
   */
  lastSequence: number;
  count: number;
  readonly nodes: Array<SceneNode | null>;
  readonly channels: number[];
}

const createBucket = (): DirtyBucket => ({ generation: -1, firstSequence: 0, lastSequence: 0, count: 0, nodes: [], channels: [] });

/**
 * The changed-record index: which nodes changed since a given point, in time
 * proportional to what recently changed rather than to the scene.
 *
 * One index per Application, and deliberately not one per consumer. A moved
 * node has no idea which retained products recorded it - render roots may
 * overlap, a transform-group boundary may sit between them, a node may be under
 * several - so a push model has to walk the ancestor chain on every single
 * mutation and offer the node to each consumer it passes. That walk is what
 * this replaces: a mutation writes one entry, and each consumer resolves the
 * entries it cares about through the row map it already keeps.
 *
 * A node reaches its index through the {@link Stage} it is attached to, so a
 * mutation and the consumer that answers for it always meet in the same index:
 * both resolve it from the same subtree. Nodes outside an application tree
 * share {@link detachedNodeDirtyIndex}.
 *
 * **An index, not a journal.** A node marked repeatedly holds ONE entry per
 * generation, and what carries the ordering is the node's own per-channel mark
 * sequence - its per-record revision on that channel. A thousand writes to one
 * node in a frame therefore cost one entry, and the retained marks are bounded
 * by the number of distinct nodes that changed in the window, never by the
 * number of changes. Falling out of the window is reported rather than papered
 * over: {@link covers} answers `false` and the consumer rebuilds.
 *
 * Marking is gated by {@link armed}, so a scene with no retained consumer
 * writes nothing here.
 * @internal
 */
export class NodeDirtyIndex {
  private _generation = 0;
  private _slot = 0;
  private _sequence = 0;
  private _windowStartSequence = 0;
  private _consumerCount = 0;
  private _lastFrameTimestamp: number | undefined;
  private readonly _buckets: DirtyBucket[] = Array.from({ length: RETAINED_GENERATIONS }, createBucket);

  public constructor() {
    this._buckets[0]!.generation = 0;
  }

  /**
   * Whether any consumer of this index is live. Mutation paths check it before
   * marking, so a tree with no retained product pays two loads and a branch
   * instead of an index write.
   */
  public get armed(): boolean {
    return this._consumerCount > 0;
  }

  /**
   * Announce a consumer - a transform-group boundary or a render root's
   * retained representation - that will read this index.
   *
   * Invariant: this must never UNDER-count, since a missed mark is a
   * stale-render bug. An over-count only makes mutations write entries nobody
   * reads, so a consumer that is retained early (or released late) is
   * correctness-safe.
   */
  public retainConsumer(): void {
    this._consumerCount++;
  }

  /** Balances {@link retainConsumer}; disarms the index when it was the last consumer. */
  public releaseConsumer(): void {
    if (this._consumerCount > 0) {
      this._consumerCount--;
    }
  }

  /**
   * The current mark sequence: a consumer stores it once it has accounted for
   * everything so far and passes it back to {@link readSince}.
   */
  public get sequence(): number {
    return this._sequence;
  }

  /**
   * Open the next generation, recycling the bucket that falls out of the
   * window. Called once per frame - not once per render, which would rotate the
   * window several times a frame and push every consumer out of it.
   */
  public advance(): void {
    this._generation++;
    this._slot = this._generation % RETAINED_GENERATIONS;

    const bucket = this._buckets[this._slot]!;

    bucket.generation = this._generation;
    bucket.firstSequence = this._sequence;
    bucket.lastSequence = this._sequence;

    // Drop what the retired generation named before reopening the bucket. A
    // slot above `count` is invisible to every reader, but the reference in it
    // is not: a SceneNode links to its parent and a Container to its children,
    // so one retired entry keeps a whole destroyed graph alive for the life of
    // the process. Nulled rather than truncated to keep the backing store.
    bucket.nodes.fill(null, 0, bucket.count);
    bucket.channels.fill(0, 0, bucket.count);
    bucket.count = 0;

    const oldestGeneration = this._generation - RETAINED_GENERATIONS + 1;
    const oldest = this._buckets[((oldestGeneration % RETAINED_GENERATIONS) + RETAINED_GENERATIONS) % RETAINED_GENERATIONS]!;

    if (oldest.generation === oldestGeneration) {
      this._windowStartSequence = oldest.firstSequence;
    }
  }

  /** Shared detached roots advance once when several applications receive the same frame timestamp. */
  public advanceFrame(timestamp: number): void {
    if (timestamp !== this._lastFrameTimestamp) {
      this._lastFrameTimestamp = timestamp;
      this.advance();
    }
  }

  /**
   * Record that `node` changed on `channels`, and stamp each of those channels
   * with a fresh mark sequence. A node already marked in this generation keeps
   * its entry and has the channels folded into it; the new sequences are what
   * make the repeat visible to a consumer that read in between.
   */
  public mark(node: SceneNode, channels: number): void {
    // Rotate before the entry is placed, so the slot recorded on the node names
    // the generation it actually lands in.
    if (this._buckets[this._slot]!.count >= MARKS_PER_GENERATION) {
      this.advance();
    }

    const bucket = this._buckets[this._slot]!;
    const live = node._dirtyMarkGeneration >= 0 ? this._buckets[node._dirtyMarkGeneration % RETAINED_GENERATIONS]! : null;
    const held = live !== null && live.generation === node._dirtyMarkGeneration && live.nodes[node._dirtyMarkSlot] === node;
    const sequence = ++this._sequence;

    if ((channels & DirtyChannel.Transform) !== 0) {
      node._transformMarkSequence = sequence;
    }

    if ((channels & DirtyChannel.Content) !== 0) {
      node._contentMarkSequence = sequence;
    }

    if ((channels & DirtyChannel.Tint) !== 0) {
      node._tintMarkSequence = sequence;
    }

    if ((channels & DirtyChannel.Structure) !== 0) {
      node._structureMarkSequence = sequence;
    }

    if ((channels & DirtyChannel.Effect) !== 0) {
      node._effectMarkSequence = sequence;
    }

    bucket.lastSequence = sequence;

    // Already standing in this generation: fold the channels in. A node written
    // a thousand times in a frame stays one entry, which is what makes this an
    // index rather than a journal.
    if (held && node._dirtyMarkGeneration === this._generation) {
      live.channels[node._dirtyMarkSlot]! |= channels;

      return;
    }

    // An older generation's entry: carry its channels into the new one before
    // retiring it. Dropping them would lose a mark no consumer had read yet -
    // a content change followed one frame later by a move would leave only the
    // move behind, and the content reader would be told nothing changed. The
    // carried bits cost nothing in precision because each channel is dated by
    // its own sequence, so a cursor past a carried mark still filters it out.
    const carried = held ? live.channels[node._dirtyMarkSlot]! : 0;

    if (held) {
      // Only the newest slot owns the node. Keeping an older reference here
      // would survive release() when no further frame recycles that bucket.
      live.nodes[node._dirtyMarkSlot] = null;
    }

    const slot = bucket.count++;

    node._dirtyMarkGeneration = this._generation;
    node._dirtyMarkSlot = slot;

    if (slot < bucket.nodes.length) {
      bucket.nodes[slot] = node;
      bucket.channels[slot] = channels | carried;
    } else {
      bucket.nodes.push(node);
      bucket.channels.push(channels | carried);
    }
  }

  /**
   * The subset of `marked` whose own mark sequence is newer than `sequence` -
   * what this reader has not accounted for yet.
   */
  private _markedSince(node: SceneNode, marked: number, sequence: number): number {
    let changed = 0;

    if ((marked & DirtyChannel.Transform) !== 0 && node._transformMarkSequence > sequence) {
      changed |= DirtyChannel.Transform;
    }

    if ((marked & DirtyChannel.Content) !== 0 && node._contentMarkSequence > sequence) {
      changed |= DirtyChannel.Content;
    }

    if ((marked & DirtyChannel.Tint) !== 0 && node._tintMarkSequence > sequence) {
      changed |= DirtyChannel.Tint;
    }

    if ((marked & DirtyChannel.Structure) !== 0 && node._structureMarkSequence > sequence) {
      changed |= DirtyChannel.Structure;
    }

    if ((marked & DirtyChannel.Effect) !== 0 && node._effectMarkSequence > sequence) {
      changed |= DirtyChannel.Effect;
    }

    return changed;
  }

  /**
   * Whether the window still reaches back to `sequence`, i.e. whether an answer
   * about everything since then would be complete.
   */
  public covers(sequence: number): boolean {
    return sequence >= this._windowStartSequence;
  }

  /**
   * Visit every node marked on `channels` after `sequence`, oldest generation
   * first. Returns `false` when `sequence` has fallen out of the window - the
   * caller must then treat the channel as unproven and rebuild - or when
   * `visit` stopped the walk, which is how a consumer abandons an attempt on
   * the first change it cannot apply.
   *
   * A node is visited at most once per read: re-marking retires the entry an
   * older retained generation held for it, so the window never carries the same
   * node twice.
   */
  public readSince(sequence: number, channels: number, visit: (node: SceneNode, marked: number) => boolean): boolean {
    if (!this.covers(sequence)) {
      return false;
    }

    for (let step = Math.max(0, this._generation - RETAINED_GENERATIONS + 1); step <= this._generation; step++) {
      const bucket = this._buckets[step % RETAINED_GENERATIONS]!;

      // A generation whose newest mark is already accounted for holds nothing
      // for this reader. Skipping it whole is what keeps a read proportional to
      // what changed since the cursor rather than to everything the window
      // still remembers - with a consumer that looks every frame, only the
      // current generation is ever scanned.
      if (bucket.generation !== step || bucket.lastSequence <= sequence) {
        continue;
      }

      for (let index = 0; index < bucket.count; index++) {
        const node = bucket.nodes[index] ?? null;

        // A slot released by a destroyed node stays in place until the bucket
        // is recycled, so the walk has to step over it.
        if (node === null) {
          continue;
        }

        const marked = this._markedSince(node, bucket.channels[index]! & channels, sequence);

        if (marked !== 0 && !visit(node, marked)) {
          return false;
        }
      }
    }

    return true;
  }

  /**
   * Whether anything at all was marked on `channels` after `sequence` - the
   * question a consumer asks before deciding that a frame changed nothing it
   * owns. `false` also when the window no longer covers `sequence`, so pair it
   * with {@link covers} wherever the difference between "quiet" and
   * "unprovable" matters.
   */
  public hasMarksSince(sequence: number, channels: number): boolean {
    let marked = false;

    this.readSince(sequence, channels, () => {
      marked = true;

      return false;
    });

    return marked;
  }

  /**
   * Forget whatever entry this node still holds, so a destroyed node is not
   * kept alive by the window it happened to be marked in. Without it a
   * destroyed application pins its last generations of nodes forever: nothing
   * advances the index once its frame loop is gone.
   */
  public release(node: SceneNode): void {
    const bucket = node._dirtyMarkGeneration >= 0 ? this._buckets[node._dirtyMarkGeneration % RETAINED_GENERATIONS]! : null;

    if (bucket !== null && bucket.generation === node._dirtyMarkGeneration && bucket.nodes[node._dirtyMarkSlot] === node) {
      bucket.nodes[node._dirtyMarkSlot] = null;
      bucket.channels[node._dirtyMarkSlot] = 0;
    }

    node._dirtyMarkGeneration = -1;
    node._dirtyMarkSlot = -1;
  }

  /** Drop every mark and start over - for tests and for a full teardown. */
  public reset(): void {
    this._lastFrameTimestamp = undefined;

    for (const bucket of this._buckets) {
      bucket.generation = -1;
      bucket.firstSequence = 0;
      bucket.lastSequence = 0;
      bucket.count = 0;
      bucket.nodes.length = 0;
      bucket.channels.length = 0;
    }

    this._generation = 0;
    this._slot = 0;
    this._sequence = 0;
    this._windowStartSequence = 0;
    this._buckets[0]!.generation = 0;
  }
}

/**
 * The index for nodes that belong to no application tree - anything built
 * before it is added to a scene, and a subtree rendered directly as a render
 * root without ever being attached.
 *
 * Such a tree has no {@link Stage} to reach an application's index through, and
 * both sides of the seam resolve to this one, so a detached render root keeps
 * its retained tiers. Every running application advances it along with its own,
 * which is what keeps its window from collecting marks indefinitely.
 * @internal
 */
export const detachedNodeDirtyIndex = new NodeDirtyIndex();
