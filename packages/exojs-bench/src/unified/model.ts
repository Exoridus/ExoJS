import type { PhysicsCellSpec } from '../physics/PhysicsAdapter';
import type { PhysicsMatrixOutcome } from '../physics/types';
import type { Backend, CellSpec } from '../rendering/EngineAdapter';
import type { MeasurementProfile } from '../rendering/telemetry';
import type { MatrixOutcome, ProfileOutcome } from '../rendering/types';
import type { LoadPolicy } from '../shared/acquisition';
import type { ExecutionStamp } from '../shared/execution';
import type { HostDeclaration } from '../shared/host';
import type { RenderingBrowser } from '../shared/provenance';
import type { LoadUnit } from '../suite/catalog';

export type BenchmarkDomain = 'rendering' | 'physics';

/** These settings describe measured work, independently of any report consuming it. */
export interface AcquisitionSettings {
  readonly engines: readonly string[];
  readonly configs: readonly string[];
  readonly backends: readonly Backend[];
  readonly domains: readonly BenchmarkDomain[];
  readonly scenarios: readonly string[];
  readonly load: 'low' | 'primary' | 'high' | 'all' | readonly number[];
  readonly runs: number;
  readonly frames: number;
  readonly warmupFrames: number;
  readonly steps?: number;
  readonly cycles: number;
  readonly instrumentation: readonly MeasurementProfile[];
  readonly runtime: 'production-esm' | 'vite-source';
  readonly browser: RenderingBrowser;
  readonly software: boolean;
  readonly capture: boolean;
  /** Explicit CDP attribution pass; excluded from release timing evidence. */
  readonly cpuProfile?: boolean;
  readonly smoke: boolean;
  readonly platform?: string;
  readonly monitored: boolean;
  readonly loadPolicy: LoadPolicy;
  readonly timeoutMs: number;
}

interface CellIdentity {
  readonly id: string;
  readonly workloadHash: string;
  readonly repetition: number;
  readonly scenario: string;
  readonly engine: string;
  readonly config: string;
  readonly backend: Backend | 'cpu';
  readonly load: number;
  readonly unit: LoadUnit;
  readonly instrumentation: MeasurementProfile;
}

export type PlannedCell = CellIdentity &
  ({ readonly domain: 'rendering'; readonly spec: CellSpec } | { readonly domain: 'physics'; readonly spec: PhysicsCellSpec });

export interface UnsupportedCell {
  readonly domain: BenchmarkDomain;
  readonly scenario: string;
  readonly engine: string;
  readonly backend: Backend | 'cpu';
  readonly reason: string;
}

export interface AcquisitionPlan {
  readonly schemaVersion: 1;
  readonly kind: 'exojs-benchmark-plan';
  readonly hash: string;
  readonly settings: AcquisitionSettings;
  readonly cells: readonly PlannedCell[];
  readonly unsupported: readonly UnsupportedCell[];
  readonly summary: {
    readonly cells: number;
    readonly uniqueWorkloads: number;
    readonly independentRepetitions: number;
    readonly renderingFrames: number;
    readonly physicsSteps: number;
    readonly acquisitionBatches: number;
    readonly duplicateRequestsRemoved: number;
    readonly cpuProfiling?: { readonly cells: number; readonly timedFrames: number; readonly warmupFrames: number };
  };
}

/** Each attempt remains immutable, including failed and contaminated observations. */
export interface AcquisitionAttempt {
  readonly id: string;
  readonly repetition: number;
  readonly domain: BenchmarkDomain;
  readonly cellIds: readonly string[];
  readonly startedAt: string;
  readonly finishedAt: string;
  readonly status: 'accepted' | 'unverified' | 'failed' | 'contaminated' | 'interrupted';
  readonly reason: string | null;
  readonly execution: ExecutionStamp;
  readonly host: HostDeclaration;
  readonly rendering?: MatrixOutcome;
  readonly physics?: PhysicsMatrixOutcome;
  readonly cpuProfiles?: readonly ProfileOutcome[];
  readonly evidence: {
    readonly path: string;
    readonly resultSha256: string;
    readonly receiptSha256: string;
    readonly commandSha256?: string;
    readonly logSha256?: string;
    readonly loadSha256?: string;
  };
}

export interface EvidenceQualification {
  readonly status: 'qualified' | 'blocked';
  readonly blockers: readonly string[];
  readonly missingCellIds: readonly string[];
}

export interface BenchmarkSession {
  readonly schemaVersion: 1;
  readonly kind: 'exojs-benchmark';
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly engineVersion: string;
  readonly execution: ExecutionStamp;
  readonly host: HostDeclaration;
  readonly plan: AcquisitionPlan;
  readonly attempts: readonly AcquisitionAttempt[];
  readonly qualification: EvidenceQualification;
}
