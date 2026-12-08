import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import type { CompetitiveSession } from './types';

export const readHistoricalSession = (path: string): CompetitiveSession => {
  const value: unknown = JSON.parse(readFileSync(resolve(path), 'utf8'));

  if (
    typeof value !== 'object' ||
    value === null ||
    !('kind' in value) ||
    value.kind !== 'exojs-competitive' ||
    !('schemaVersion' in value) ||
    value.schemaVersion !== 1 ||
    !('runs' in value) ||
    !Array.isArray(value.runs) ||
    !('options' in value) ||
    !('plannedCells' in value) ||
    !Array.isArray(value.plannedCells)
  ) {
    throw new Error(`'${path}' is not a version 1 competitive session. Historical result files require their original report command.`);
  }

  return value as CompetitiveSession;
};
