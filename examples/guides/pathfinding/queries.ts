import { GridSpace, Pathfinder } from '@codexo/exojs/navigation';

const hero = { x: 64, y: 64 };
const target = { x: 400, y: 240 };

const grid = new GridSpace(64, 40, { cellSize: 32 });

// #region guide:query
const pathfinder = new Pathfinder();

const result = pathfinder.findPathBetween(grid, hero.x, hero.y, target.x, target.y, {
  smooth: true,
  agentSize: 2,
  maxExpandedNodes: 4000,
});

switch (result.status) {
  case 'found':
    console.table(result.points);
    break;
  case 'budget-exceeded':
    // Replan from the new position when this prefix runs out.
    console.table(result.points);
    break;
  case 'unreachable':
    break;
}
// #endregion guide:query

// #region guide:staleness
const plannedAt = result.revision;

const isStale = (): boolean => plannedAt !== grid.revision;
// #endregion guide:staleness

grid.setCost(4, 4, 0);
console.log('Route needs another check:', isStale());
