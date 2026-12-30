import type { CanonicalAsset, ResourceKey } from './canonicalKey';
import type { LoaderScope } from './LoaderScope';

/** One open load operation's claim; cancellation must not withdraw a sibling operation or a settled claim. @internal */
export interface ClaimParticipation {
  readonly key: ResourceKey;
  readonly scope: LoaderScope;
  /** Keep an adopted leaf reachable until its readiness promise settles, even when only the awaiter remains. */
  pendingHandle?: object | undefined;
}

/** Settled ownership and open load operations holding one resource. @internal */
export interface ClaimEntry {
  readonly asset: CanonicalAsset;
  readonly scopes: Set<LoaderScope>;
  readonly pending: Map<LoaderScope, Set<ClaimParticipation>>;
}

/** Scope graph queries and teardown over a residency's shared claim indexes. @internal */
export class AssetScopeLifecycle {
  private readonly _claims: Map<ResourceKey, ClaimEntry>;
  private readonly _scopeKeys: Map<LoaderScope, Set<ResourceKey>>;
  private readonly _dependencyScopes: Map<ResourceKey, LoaderScope>;
  private readonly _dependencyOwners: WeakMap<LoaderScope, ResourceKey>;
  private readonly _releaseKey: (key: ResourceKey, scope: LoaderScope) => void;
  private readonly _evict: (asset: CanonicalAsset) => void;

  public constructor(
    claims: Map<ResourceKey, ClaimEntry>,
    scopeKeys: Map<LoaderScope, Set<ResourceKey>>,
    dependencyScopes: Map<ResourceKey, LoaderScope>,
    dependencyOwners: WeakMap<LoaderScope, ResourceKey>,
    releaseKey: (key: ResourceKey, scope: LoaderScope) => void,
    evict: (asset: CanonicalAsset) => void,
  ) {
    this._claims = claims;
    this._scopeKeys = scopeKeys;
    this._dependencyScopes = dependencyScopes;
    this._dependencyOwners = dependencyOwners;
    this._releaseKey = releaseKey;
    this._evict = evict;
  }

  public hasClaims(entry: ClaimEntry): boolean {
    return entry.scopes.size > 0 || entry.pending.size > 0;
  }

  public takeParticipation(participation: ClaimParticipation): ClaimEntry | undefined {
    participation.pendingHandle = undefined;
    const entry = this._claims.get(participation.key);
    const open = entry?.pending.get(participation.scope);

    if (entry === undefined || open?.delete(participation) !== true) {
      return undefined;
    }

    if (open.size === 0) {
      entry.pending.delete(participation.scope);
    }

    return entry;
  }

  public keysFor(scope: LoaderScope | undefined): ResourceKey[] {
    if (scope === undefined) {
      return [];
    }

    return [...(this._scopeKeys.get(scope) ?? [])]
      .filter(key => {
        const claims = this._claims.get(key);

        return claims?.scopes.has(scope) === true || claims?.pending.has(scope) === true;
      })
      .sort();
  }

  public holders(entry: ClaimEntry | undefined): LoaderScope[] {
    if (entry === undefined) {
      return [];
    }

    const holders = new Set(entry.scopes);

    for (const scope of entry.pending.keys()) {
      holders.add(scope);
    }

    return [...holders];
  }

  /** Reject a cycle before another factory starts or a claim is acquired. */
  public assertDependency(
    asset: CanonicalAsset,
    claimer: LoaderScope,
    candidates?: ReadonlyMap<ResourceKey, { readonly dependencies: LoaderScope }>,
  ): void {
    const owner = this._dependencyOwners.get(claimer);

    if (owner === undefined) {
      return;
    }

    const pending = [asset.key];
    const visited = new Set<ResourceKey>();

    for (let key = pending.pop(); key !== undefined; key = pending.pop()) {
      if (key === owner) {
        throw new Error(`Asset dependency cycle: "${claimer.name ?? owner}" cannot depend on "${asset.source}".`);
      }

      if (visited.has(key)) {
        continue;
      }

      visited.add(key);

      for (const scope of [this._dependencyScopes.get(key), candidates?.get(key)?.dependencies]) {
        if (scope === undefined) {
          continue;
        }

        for (const child of this._scopeKeys.get(scope) ?? []) {
          const claims = this._claims.get(child);

          // The scope index may retain cancelled participations. Only live claims form edges.
          if (claims?.scopes.has(scope) === true || claims?.pending.has(scope) === true) {
            pending.push(child);
          }
        }
      }
    }
  }

  public release(key: ResourceKey, claimer: LoaderScope): void {
    const entry = this._claims.get(key);

    if (entry === undefined) {
      return;
    }

    // Explicit release withdraws open operations too, so settlement cannot reclaim the key.
    entry.scopes.delete(claimer);
    entry.pending.delete(claimer);
    this._scopeKeys.get(claimer)?.delete(key);

    if (!this.hasClaims(entry)) {
      this._claims.delete(key);
      this._evict(entry.asset);
    }
  }

  public releaseScope(claimer: LoaderScope): void {
    const held = this._scopeKeys.get(claimer);
    const errors: unknown[] = [];

    this._scopeKeys.delete(claimer);

    for (const key of held ?? []) {
      try {
        this._releaseKey(key, claimer);
      } catch (error) {
        errors.push(error);
      }
    }

    if (errors.length > 0) {
      throw errors[0];
    }
  }

  /** Dispose consumer roots before dependencies, retaining cleanup errors until every scope has been visited. */
  public destroyScopes(resources: ReadonlyMap<ResourceKey, { readonly asset: CanonicalAsset }>): unknown[] {
    const errors: unknown[] = [];
    const scopes = [...this._scopeKeys.keys()];

    // A parent is disposed while its dependencies are still alive, then recursively releases them.
    for (const scope of scopes) {
      if (scope.kind === 'dependency') {
        continue;
      }

      try {
        scope.destroy();
      } catch (error) {
        errors.push(error);
      }
    }

    for (const [key, entry] of [...resources]) {
      if (!this._claims.has(key)) {
        try {
          this._evict(entry.asset);
        } catch (error) {
          errors.push(error);
        }
      }
    }

    for (const scope of scopes) {
      if (scope.kind !== 'dependency') {
        continue;
      }

      try {
        scope.destroy();
      } catch (error) {
        errors.push(error);
      }
    }

    return errors;
  }
}
