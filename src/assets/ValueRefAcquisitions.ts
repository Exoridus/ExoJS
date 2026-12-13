import type { AssetRef } from './AssetRef';
import type { CanonicalAsset, ResourceKey } from './canonicalKey';
import { pruneEmptiedHandleSets, WeakHandleSet } from './WeakHandleSet';

interface ValueRefEntry {
  readonly asset: CanonicalAsset;
  readonly options: unknown;
  readonly refs: WeakHandleSet<AssetRef<unknown>>;
  readonly pending: Set<object>;
}

/**
 * Keeps value refs weak between acquisitions and retains observed promises
 * through the acquisition that will settle them.
 * @internal
 */
export class ValueRefAcquisitions {
  public readonly entries = new Map<ResourceKey, ValueRefEntry>();
  private readonly _finalization = pruneEmptiedHandleSets(this.entries, entry => entry.refs);
  // Replacement demand is active even while the cancelled predecessor is still unwinding.
  private readonly _retries = new Map<ResourceKey, Promise<unknown>>();

  public getLive(key: ResourceKey): ValueRefEntry | undefined {
    const entry = this.entries.get(key);

    if (entry?.refs.isEmpty === true) {
      this.entries.delete(key);

      return undefined;
    }

    return entry;
  }

  public register(asset: CanonicalAsset, ref: AssetRef<unknown>, options: unknown, active: boolean): void {
    const { key } = asset;
    let entry = this.entries.get(key);

    if (entry === undefined) {
      entry = { asset, options, refs: new WeakHandleSet(ref), pending: new Set() };
      this.entries.set(key, entry);
    } else {
      entry.refs.add(ref);
    }

    this._finalization.register(ref, key);

    if (active || this._retries.has(key)) {
      ref._retainPendingLoad(entry.pending);
    }
  }

  public retain(key: ResourceKey): void {
    const entry = this.entries.get(key);

    if (entry !== undefined) {
      for (const ref of entry.refs) {
        ref._retainPendingLoad(entry.pending);
      }
    }
  }

  public startRetry(key: ResourceKey, predecessor: Promise<unknown>): void {
    this._retries.set(key, predecessor);
    this.retain(key);
  }

  public finishRetry(key: ResourceKey, predecessor: Promise<unknown>): void {
    if (this._retries.get(key) === predecessor) {
      this._retries.delete(key);
    }
  }

  public forgetRetry(key: ResourceKey): void {
    this._retries.delete(key);
  }

  private _cancelRetry(key: ResourceKey): void {
    if (this._retries.delete(key)) {
      this.failPending(key, new DOMException('Asset was unloaded before its fetch could restart.', 'AbortError'));
    }
  }

  public cancelUnloaded(key: ResourceKey, queued: boolean): void {
    this._cancelRetry(key);

    if (queued) {
      this.cancelQueued(key);
    }
  }

  public cancelAllUnloaded(queued: Iterable<ResourceKey>): void {
    for (const key of this._retries.keys()) {
      this._cancelRetry(key);
    }

    for (const key of queued) {
      this.cancelQueued(key);
    }
  }

  public cancelQueued(key: ResourceKey): void {
    this.failPending(key, new DOMException('Background asset load was cancelled.', 'AbortError'));
  }

  public cancelUnclaimedInjection(key: ResourceKey): void {
    this.failPending(key, new DOMException('Asset was released during container unpack.', 'AbortError'));
  }

  public fail(key: ResourceKey, error: Error): void {
    for (const ref of this.entries.get(key)?.refs ?? []) {
      ref._fail(error);
    }
  }

  public failPending(key: ResourceKey, error: Error): void {
    for (const ref of this.entries.get(key)?.refs ?? []) {
      if (ref.state === 'loading' || ref.state === 'idle') {
        ref._fail(error);
      }
    }
  }

  public clear(): void {
    this.entries.clear();
    this._retries.clear();
  }
}
