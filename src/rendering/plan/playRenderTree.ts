import { synchronizeNode } from '#core/nodeDemand';
import { nodeRangeChildren } from '#core/nodeRanges';
import type { RenderBackend } from '#rendering/RenderBackend';
import type { RenderNode } from '#rendering/RenderNode';

import { RenderPlanBuilder } from './RenderPlanBuilder';
import { RenderPlanOptimizer } from './RenderPlanOptimizer';
import { RenderPlanPlayer } from './RenderPlanPlayer';

/** @internal - single source of truth for plan build→optimize→play. */
export const playRenderTree = (node: RenderNode, backend: RenderBackend): void => {
  synchronizeNode(node, true);
  const rows = nodeRangeChildren(node);

  if (rows !== null) {
    for (const row of rows) {
      playRenderTree(row, backend);
    }

    return;
  }

  const builder = RenderPlanBuilder.acquire();

  try {
    const plan = builder.build(node, backend);

    RenderPlanOptimizer.optimize(plan);
    RenderPlanPlayer.play(plan, backend);
  } finally {
    builder._releasePlanReferences();
    RenderPlanBuilder.release(builder);
  }
};
