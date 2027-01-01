/** Shared permissions. Lengths use the native space's units. Zero area weight excludes the area. */
export interface NavigationProfile {
  readonly capabilities?: readonly string[];
  readonly domains?: readonly string[];
  readonly maxClimb?: number;
  readonly areaCosts?: Readonly<Record<string, number>>;
  readonly actionCosts?: Readonly<Record<string, number>>;
}

/** Authored edge requirements. An explicit domain or climb requires a matching profile. */
export interface NavigationRequirements {
  readonly requires?: readonly string[];
  readonly domain?: string;
  readonly climb?: number;
  readonly area?: string;
}

/** Explains why an agent cannot take a route, such as insufficient clearance or a missing traversal handler. */
export type NavigationDenial = 'capability' | 'domain' | 'climb' | 'area' | 'missing-handler' | 'unavailable';

export const positive = (cost: number): number => {
  if (!(cost > 0 && Number.isFinite(cost))) {
    throw new RangeError('Expected positive finite traversal cost');
  }

  return cost;
};

/** Runtime overlay shared by profiles using the same node and link IDs. */
export class NavigationConditions {
  private readonly closed = new Set<string>();
  private readonly costs = new Map<string, number>();
  private readonly areas = new Map<number, string>();
  private readonly permits = new Map<string, string>();
  private version = 0;

  public get revision(): number {
    return this.version;
  }

  public setAvailable(id: string, available: boolean): void {
    if (this.closed.has(id) === available) {
      if (available) {
        this.closed.delete(id);
      } else {
        this.closed.add(id);
      }

      this.version++;
    }
  }

  /** Overrides the edge's base cost. Pass null to restore the authored value. */
  public setCost(id: string, cost: number | null): void {
    if ((this.costs.get(id) ?? null) === cost) {
      return;
    }

    if (cost === null) {
      this.costs.delete(id);
    } else {
      this.costs.set(id, positive(cost));
    }

    this.version++;
  }

  public setArea(node: number, area: string | null): void {
    if ((this.areas.get(node) ?? null) === area) {
      return;
    }

    if (area === null) {
      this.areas.delete(node);
    } else {
      this.areas.set(node, area);
    }

    this.version++;
  }

  /** Require a capability on every cell, polygon or edge in this named area. */
  public requireArea(area: string, capability: string | null): void {
    if ((this.permits.get(area) ?? null) === capability) {
      return;
    }

    if (capability === null) {
      this.permits.delete(area);
    } else {
      this.permits.set(area, capability);
    }

    this.version++;
  }

  public requiredCapability(area: string): string | undefined {
    return this.permits.get(area);
  }

  public available(id: string): boolean {
    return !this.closed.has(id);
  }

  public cost(id: string, fallback: number): number {
    return this.costs.get(id) ?? fallback;
  }

  public area(node: number): string | undefined {
    return this.areas.get(node);
  }
}

/** One policy per group. Replacing the profile copies its inputs and invalidates every bound view. */
export class NavigationPolicy {
  private capabilities = new Set<string>();
  private domains = new Set<string>();
  private areas = new Map<string, number>();
  private actions = new Map<string, number>();
  private climb = 0;
  private version = 0;

  public constructor(
    profile: NavigationProfile = {},
    public readonly conditions = new NavigationConditions(),
  ) {
    this.configure(profile);
  }

  public get revision(): number {
    return this.version + this.conditions.revision;
  }

  public configure(profile: NavigationProfile): void {
    const areas = new Map(Object.entries(profile.areaCosts ?? {}));
    const actions = new Map(Object.entries(profile.actionCosts ?? {}));
    const climb = profile.maxClimb ?? 0;

    if (!Number.isFinite(climb) || climb < 0) {
      throw new RangeError('Invalid climb limit');
    }

    for (const n of areas.values()) {
      if (n !== 0) {
        positive(n);
      }
    }

    for (const n of actions.values()) {
      positive(n);
    }

    this.areas = areas;
    this.actions = actions;
    this.capabilities = new Set(profile.capabilities);
    this.domains = new Set(profile.domains);
    this.climb = climb;
    this.version++;
  }

  public weight(node: number): number {
    return this.areaWeight(this.conditions.area(node));
  }

  private areaWeight(area: string | undefined): number {
    if (area === undefined) {
      return 1;
    }

    const required = this.conditions.requiredCapability(area);

    if (required !== undefined && !this.capabilities.has(required)) {
      return 0;
    }

    return this.areas.get(area) ?? 1;
  }

  /** Pure planning decision. An action multiplier applies in addition to the destination and edge areas. */
  public evaluate(
    id: string,
    requirements: NavigationRequirements,
    action: string | undefined,
    handled: boolean,
    baseCost: number,
  ): number | NavigationDenial {
    if (requirements.domain !== undefined && !this.domains.has(requirements.domain)) {
      return 'domain';
    }

    const climb = requirements.climb ?? 0;

    if (!Number.isFinite(climb) || climb < 0 || climb > this.climb) {
      return 'climb';
    }

    if (requirements.requires) {
      for (const key of requirements.requires) {
        if (!this.capabilities.has(key)) {
          return 'capability';
        }
      }
    }

    if (action !== undefined && !handled) {
      return 'missing-handler';
    }

    if (!this.conditions.available(id)) {
      return 'unavailable';
    }

    const area = this.areaWeight(requirements.area);

    if (!area) {
      return 'area';
    }

    return positive(this.conditions.cost(id, baseCost) * area * (action === undefined ? 1 : (this.actions.get(action) ?? 1)));
  }
}
