import type { PreviewMetadata } from './preview.ts';

export type PreviewMode = 'disabled' | 'manual' | 'maintainers';
export type PreviewCommand = 'activate' | 'refresh' | 'status' | 'delete' | 'cleanup';
export type PreviewPhase = 'current' | 'pending' | 'building' | 'failed' | 'stale' | 'expiring';

export interface PreviewDeployment extends Omit<PreviewMetadata, 'status' | 'expiresAt'> {
  applicationHash: string;
  packageVersion: string;
  qualifiedRun: number;
  qualifiedAttempt: number;
  deployedAt: string;
  bytes: number;
}

export interface PreviewState {
  activation: 'active' | 'deleted' | 'expired';
  head: string;
  observedAt: string;
  expiresAt: string;
  state: PreviewPhase;
  attempt?: number;
  buildingAt?: string;
  deployment?: PreviewDeployment;
}

export type PreviewLedger = Record<string, PreviewState>;

const DAY = 86_400_000;

export const parsePreviewCommand = (body: string): PreviewCommand | undefined => {
  switch (body.trim()) {
    case '/preview':
      return 'activate';
    case '/preview refresh':
      return 'refresh';
    case '/preview status':
      return 'status';
    case '/preview delete':
      return 'delete';
    default:
      return undefined;
  }
};

export const previewMode = (mode = 'manual'): PreviewMode => {
  if (mode === 'disabled' || mode === 'manual' || mode === 'maintainers') {
    return mode;
  }

  throw new Error('Invalid preview publication mode');
};

export const affectsPreview = (files: readonly string[]): boolean =>
  files.some(path =>
    /^(?:site\/|src\/|examples\/|packages\/exojs-(?!bench\/|config\/)|packages\/exojs-bench\/results\/|package\.json$|pnpm-lock\.yaml$)/.test(
      path,
    ),
  );

export const observePreview = (old: PreviewState | undefined, head: string, now: string, inactivityDays: number): PreviewState => {
  if (old?.activation === 'active' && old.head === head) {
    return old;
  }

  return {
    activation: 'active',
    head,
    observedAt: now,
    expiresAt: new Date(Date.parse(now) + inactivityDays * DAY).toISOString(),
    state: 'pending',
    deployment: old?.deployment,
  };
};

export const expirePreview = (
  entry: PreviewState,
  now: string,
  mergedAt: string | null,
  mergedDays: number,
  closed: boolean,
): PreviewState => {
  if (entry.activation !== 'active') {
    return entry;
  }

  const expiresAt = mergedAt ? new Date(Date.parse(mergedAt) + mergedDays * DAY).toISOString() : closed ? now : entry.expiresAt;

  if (Date.parse(expiresAt) <= Date.parse(now)) {
    return { ...entry, activation: 'expired', expiresAt, attempt: undefined, buildingAt: undefined, deployment: undefined };
  }

  return mergedAt ? { ...entry, expiresAt, state: 'expiring', attempt: undefined, buildingAt: undefined } : entry;
};

export const publishPreview = (entry: PreviewState, candidate: PreviewDeployment, head: string, attempt: number): PreviewState => {
  if (
    entry.activation !== 'active' ||
    entry.state !== 'building' ||
    entry.attempt !== attempt ||
    entry.head !== head ||
    candidate.sourceSha !== head ||
    Date.parse(entry.expiresAt) <= Date.parse(candidate.deployedAt)
  ) {
    throw new Error('Preview changed while the candidate was building');
  }

  return { ...entry, state: 'current', attempt: undefined, buildingAt: undefined, deployment: candidate };
};
