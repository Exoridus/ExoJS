import { Pathfinder } from '#navigation/2d/Pathfinder';
import type { FindPathOptions, NavigationSpace } from '#navigation/types';

import { NavigationAgentComponent, type NavigationAgentOptions } from './NavigationAgentComponent';
import type { NavigationMovement } from './NavigationMovement';
import type { NavigationScheduler } from './NavigationScheduler';
import { routeBinding } from './routeBinding';
import type { BoundRoutes, RoutePayload, RouteQuery } from './RouteQuery';

/** Defaults shared by agents created in one navigation space. */
export interface NavigationDomainOptions<S extends NavigationSpace> {
  /** Omit to use a Pathfinder created on the domain's first search. */
  readonly query?: RouteQuery<S> | undefined;
  /** Omit for scene discovery. Use null for immediate planning. */
  readonly scheduler?: NavigationScheduler | null | undefined;
  /** Per-agent settings override matching fields. */
  readonly search?: FindPathOptions | undefined;
}

/** Options local to one agent. A query override leaves the other agents' binding intact. */
export type DomainAgentOptions<S extends NavigationSpace> = Pick<
  NavigationAgentOptions<RoutePayload<S>>,
  'position' | 'arrivalDistance' | 'repathInterval' | 'search'
> & { readonly query?: RouteQuery<S> | undefined };

const bind = <S extends NavigationSpace>(
  space: S & NavigationSpace<RoutePayload<S>>,
  query?: RouteQuery<S>,
): BoundRoutes<RoutePayload<S>> => {
  let stock: Pathfinder | undefined;

  const routes: BoundRoutes<RoutePayload<S>> = {
    findPathBetween: (x, y, goalX, goalY, options) =>
      query
        ? query.findPathBetween(space, x, y, goalX, goalY, options)
        : (stock ??= new Pathfinder()).findPathBetween<RoutePayload<S>>(space, x, y, goalX, goalY, options),
  };

  return Object.freeze(routes);
};

/**
 * Creates agents with one space and one shared route provider. The domain
 * borrows the space, scheduler and supplied query. Detach dependent agents
 * before disposing those resources. No scene registration is required.
 */
export class NavigationDomain<S extends NavigationSpace> {
  private readonly _space: S & NavigationSpace<RoutePayload<S>>;
  private readonly _routes: BoundRoutes<RoutePayload<S>>;
  private readonly _scheduler: NavigationScheduler | null | undefined;
  private readonly _search: FindPathOptions;

  public constructor(space: S & NavigationSpace<NoInfer<RoutePayload<S>>>, options: NavigationDomainOptions<NoInfer<S>> = {}) {
    this._space = space;
    this._routes = bind<S>(space, options.query);
    this._scheduler = options.scheduler;
    this._search = { ...options.search };
  }

  /** Create an unattached agent. The movement belongs to the caller. */
  public createAgent(movement: NavigationMovement, options: DomainAgentOptions<S> = {}): NavigationAgentComponent<RoutePayload<S>> {
    return new NavigationAgentComponent<RoutePayload<S>>({
      space: this._space,
      movement,
      scheduler: this._scheduler,
      search: { ...this._search, ...options.search },
      position: options.position,
      arrivalDistance: options.arrivalDistance,
      repathInterval: options.repathInterval,
      [routeBinding]: options.query ? bind<S>(this._space, options.query) : this._routes,
    });
  }
}
