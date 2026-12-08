import type { CellSpec } from '../rendering/EngineAdapter';
import type { Backend } from '../rendering/EngineAdapter';
import type { MeasurementProfile } from '../rendering/telemetry';
import type { MatrixOutcome } from '../rendering/types';
import type { RuntimeStamp, SourceStamp } from '../shared/execution';
import type { HostDeclaration } from '../shared/host';

/** Historical document shape only; these modes no longer acquire measurements. */
export interface CompetitiveOptions {
  readonly mode: 'quick' | 'focused' | 'full' | 'standard' | 'deep' | 'long-run';
  readonly profile: MeasurementProfile;
  readonly engines: readonly string[];
  readonly configs: readonly string[];
  readonly backends: readonly Backend[];
  readonly scenarios: readonly string[];
  readonly load: 'low' | 'medium' | 'high' | 'all';
  readonly nodes?: readonly number[];
  readonly frames: number;
  readonly warmupFrames: number;
  readonly runs: number;
  readonly cycles: number;
  readonly out: string;
  readonly software: boolean;
  readonly capture: boolean;
  readonly dryRun: boolean;
  readonly help: boolean;
  readonly list: boolean;
  readonly report?: string;
  readonly baseline?: string;
  readonly platform?: string;
  readonly machine: string;
  readonly driver: string;
  readonly power: string;
  readonly background: string;
  readonly worker?: number;
}

export type { SourceStamp } from '../shared/execution';
export type { HostDeclaration } from '../shared/host';

/** One fresh Node invocation, with fresh browser sessions for each arm. */
export interface CompetitiveRun {
  readonly schemaVersion: 1;
  readonly runId: string;
  readonly runIndex: number;
  readonly protocolHash: string;
  readonly startedAt: string;
  readonly finishedAt: string;
  readonly source: SourceStamp;
  readonly sourceAfter?: SourceStamp;
  readonly runtime?: RuntimeStamp;
  readonly host: HostDeclaration;
  readonly outcome: MatrixOutcome | null;
  readonly error: string | null;
}

/** Diagnostic output; promotion into the published reference profiles is a separate review. */
export interface CompetitiveSession {
  readonly schemaVersion: 1;
  readonly kind: 'exojs-competitive';
  readonly createdAt: string;
  readonly protocolHash: string;
  readonly options: CompetitiveOptions;
  readonly plannedCells: readonly CellSpec[];
  readonly runs: readonly CompetitiveRun[];
}
