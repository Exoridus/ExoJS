import type { QualificationBackend, QualificationScenario } from './contracts.ts';

export type QualificationArm = 'baseline' | 'previous' | 'candidate' | 'three-idiomatic' | 'three-ranges';

export interface ArmPlan {
  readonly arms: readonly QualificationArm[];
  readonly threeComparison: boolean;
}

/** Rotate complete matched groups without dropping a native baseline when a reference is enabled. */
export const planArms = (
  backend: QualificationBackend,
  scenario: QualificationScenario,
  repeat: number,
  baseline: boolean,
  three: boolean,
  previous = false,
): ArmPlan => {
  const threeComparison = three && backend === 'webgl2' && ['static', 'camera', 'sparse', 'full-dynamic'].includes(scenario);
  const arms: QualificationArm[] = baseline ? ['baseline'] : [];

  if (previous) {
    arms.push('previous');
  }

  arms.push('candidate');

  if (threeComparison) {
    arms.push('three-idiomatic', 'three-ranges');
  }

  const offset = (repeat - 1) % arms.length;

  return { arms: [...arms.slice(offset), ...arms.slice(0, offset)], threeComparison };
};

export const unchangedSpatialWorld = (scenario: QualificationScenario): boolean =>
  ['static', 'camera', 'graph-static', 'hierarchy-static', 'hierarchy-deep-static', 'multi-view', 'multi-view-shadows'].includes(scenario);
