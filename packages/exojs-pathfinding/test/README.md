# Navigation scheduling workload

Run the named deterministic workload with counter reports:

```sh
EXOJS_NAVIGATION_WORKLOAD=1 pnpm exec vitest run --project=exojs-pathfinding packages/exojs-pathfinding/test/navigation-workload.test.ts
```

The four cases create 100, 250, 500 and 1,000 real `Container` nodes with `NavigationAgentComponent` in a native `SceneDirector` scene, using a scene-owned `NavigationScheduler`. A movement class implements the public `NavigationMovement` contract and updates the node directly. There is no renderer, physics simulation, crowd collision or destination reservation in these workloads. The separate `physics-integration.test.ts` exercises native kinematic movement and tilemap edits with and without scheduling.

All agents share one native `Pathfinder` over a 64 by 48 weighted grid with a wall and two gaps. The allowance is 14 complete queries per fixed step, and `maxExpandedNodes: 4096` allows each initial route to finish in one pass on this finite grid. Weighted cells exercise ordinary A*; the dedicated Pathfinder and scheduler tests verify JPS fallback accounting. The observation subclass delegates to the original pathfinder and records actual calls and returned expansion counts.

Each population first warms its own actors, component lists, grid caches and search buffers with one complete command burst. Three measured bursts then reset positions and goals. Assertions compare the actual query and expansion deltas with the scheduler counters on every step, ensure every route is applied, and verify FIFO tail service within `ceil(actorCount / 14) - 1` waiting steps. Queue-age samples exclude the one component phase needed to consume a computed result. Counters describe actual native fixed and update dispatch, including movement and queries.

The same scene then follows a rapidly moving target, closes a wall gap while requests are outstanding, verifies current-revision routes, cancels three quarters of its agents through stop, disable and destruction, retains and restores the scene, and checks that every surviving agent arrives at its exact destination. Teardown runs in `finally`. The tests assert counters and movement outcomes, never wall-clock thresholds.

The workload reports query counts, settled nodes, queue ages in fixed steps, cancellations and arrival outcomes. It does not measure browser frame rate, cross-machine speedup or a real-time deadline. `expandedNodes` counts settled nodes, including fallback passes; successor scans, nearest-node lookup, reconstruction and smoothing remain additional work. CPU timing requires a separately controlled benchmark environment.
