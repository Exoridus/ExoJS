import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve } from 'node:path';

import type { RunCommandResult } from '../../../../scripts/lib/run-command.ts';
import { validateBenchProfile } from '../../../../scripts/verify-bench-results.ts';
import { aggregatePhysicsRuns, aggregateRenderingRuns } from '../comparison/aggregate';
import { renderComparison } from '../comparison/render';
import type { CompetitiveRun } from '../competitive/types';
import { PHYSICS_ARMS } from '../physics/arms';
import { resolvePhysicsMatrix } from '../physics/driver';
import type { PhysicsReportData } from '../physics/report';
import { buildProfileDocument } from '../profile/document';
import type { BenchProfileDocument, ReleaseQualification } from '../profile/schema';
import { validateMatrix, validateReference, validateRendering } from '../release/validate';
import { resolveMatrixCells } from '../rendering/driver';
import type { ReportData } from '../rendering/report';
import type { LoadPolicy } from '../shared/acquisition';
import { assertReportExecution, type ExecutionStamp, REPO_ROOT, sha256 } from '../shared/execution';
import type { HostDeclaration } from '../shared/host';
import { validateRecordedLoad } from '../shared/loadEvidence';
import { resolveDomainPlan } from '../suite/domainPlan';
import { verifyHistoricalIdentity } from './identity';

export const HISTORICAL_RELEASE_KIND = 'exojs-historical-release';
export const HISTORICAL_IDENTITY_REJECTION = 'qualification execution lacks a clean source identity matching the profile slug';
const FINALIZER_REJECTION = `Invalid release profile:\n${HISTORICAL_IDENTITY_REJECTION}`;

type Domain = 'rendering' | 'physics' | 'competitive';
export interface HistoricalFile {
  readonly path: string;
  readonly sha256: string;
}
export interface HistoricalSegment {
  readonly domain: Domain;
  readonly repetition: number;
  readonly attempt: string;
  readonly result: HistoricalFile;
  readonly load: HistoricalFile;
  readonly command: HistoricalFile;
}
/** An explicit import index; all references retain the original artifact bytes. */
export interface HistoricalReleaseInput {
  readonly schemaVersion: 1;
  readonly kind: typeof HISTORICAL_RELEASE_KIND;
  readonly release: HistoricalFile;
  readonly environment: HistoricalFile;
  readonly journal: HistoricalFile;
  readonly finished: HistoricalFile;
  readonly patch: HistoricalFile;
  readonly runtimeTarball: HistoricalFile;
  readonly runtimeInventory: HistoricalFile;
  readonly profile?: HistoricalFile;
  readonly closeout?: HistoricalFile;
  readonly segments: readonly HistoricalSegment[];
}

interface OriginalRelease {
  readonly tag: string;
  readonly version: string;
  readonly execution: ExecutionStamp;
  readonly gpu: { readonly model: string; readonly driver: string };
  readonly qualify: boolean;
  readonly smoke: boolean;
  readonly repetitions: number;
  readonly loadPolicy: LoadPolicy;
  readonly startedAt: string;
  readonly toolchain: ReadonlyArray<{ readonly name: string; readonly version: string }>;
}
interface JournalEntry {
  readonly path: string;
  readonly status: 'started' | 'accepted' | 'contaminated' | 'failed';
  readonly at: string;
  readonly reason?: string | null;
  readonly loadSha256?: string;
}

/** Frozen historical protocols, not defaults of the current acquisition planner. */
export const HISTORICAL_PROTOCOL = {
  rendering: { hash: '5112531c8e20a215', cells: 259, matrix: 'f3ebec0b1ed674d53366da00e7636d37e56890577652c3aab97b33067135049e' },
  physics: { hash: '0f7ca067c5778ce9', cells: 35, matrix: 'a0d581a0b2734fd7dabc433e577bd9a29ee27ac3da13d9389968b4033d9e23df' },
  competitive: {
    hash: '3f0508d0d8e72c01825c4ae30629874fa9a088b29502e205363650c265d35f38',
    cells: 154,
    matrix: '14285c43c108608a3c5d0b86c0ff460a7acc83e649369a5e66a0e29dbae04d9a',
  },
} as const;

export interface HistoricalReceipt {
  readonly schemaVersion: 1;
  readonly kind: 'exojs-historical-release-receipt';
  readonly status: 'qualified-historical' | 'blocked';
  readonly policy: 'v0.21.0-original-nine-segment';
  readonly inputSha256: string;
  readonly blockers: readonly string[];
  readonly identity?: ReturnType<typeof verifyHistoricalIdentity>;
  readonly originalExecution?: ExecutionStamp;
  readonly originalEnvironment?: HostDeclaration;
  readonly originalToolchain?: OriginalRelease['toolchain'];
  readonly originalProfilePresent?: boolean;
  readonly originalFinalizer?: { readonly status: string; readonly failure: string | null };
  readonly derivedProfile?: BenchProfileDocument;
  readonly segments?: ReadonlyArray<{
    readonly domain: Domain;
    readonly repetition: number;
    readonly resultSha256: string;
    readonly loadSha256: string;
    readonly commandSha256: string;
    readonly cells: number;
    readonly exceeded: number;
    readonly unavailable: number;
  }>;
  readonly comparisonMarkdown?: string;
  readonly limits: readonly string[];
}

const object = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const hex = (value: unknown): value is string => typeof value === 'string' && /^[a-f\d]{64}$/.test(value);
const timestamp = (value: unknown): value is string => typeof value === 'string' && Number.isFinite(Date.parse(value));

const fail: (message: string) => never = message => {
  throw new Error(message);
};

const specKey = (spec: object): string =>
  JSON.stringify(
    Object.fromEntries(
      Object.entries(spec)
        .filter(([key]) => key !== 'rawSamples')
        .sort(([a], [b]) => a.localeCompare(b)),
    ),
  );
export const historicalMatrixFingerprint = (specs: readonly object[]): string => sha256(JSON.stringify(specs.map(specKey).sort()));

/** The reader is disk-only and never grants current-policy or publication qualification. */
export const readHistoricalRelease = (path: string, repoRoot = REPO_ROOT): HistoricalReceipt => {
  const file = resolve(path);
  const limits = [
    'Historical v0.21.0 policy only; never v0.22 qualification or permission to publish.',
    'Original 30..120-frame reference budgets and standard competitive protocol remain unchanged.',
    'Monitored continuity and idle thresholds cannot prove the absence of every external workload.',
    'No browser, acquisition, tag mutation or profile promotion is performed.',
  ];
  let inputSha256 = '';
  const base = () => ({
    schemaVersion: 1 as const,
    kind: 'exojs-historical-release-receipt' as const,
    policy: 'v0.21.0-original-nine-segment' as const,
    inputSha256,
    limits,
  });

  try {
    if (!existsSync(file)) {
      fail(`Historical input is unavailable: ${file}. Supply the preserved bundle; no new campaign is required.`);
    }

    if (!lstatSync(file).isFile() || lstatSync(file).size > 4 * 1024 * 1024) {
      fail('Historical envelope is not a bounded regular JSON file.');
    }

    const raw = readFileSync(file);
    inputSha256 = sha256(raw);
    const parsed: unknown = JSON.parse(raw.toString('utf8'));

    if (
      !object(parsed) ||
      parsed.kind !== HISTORICAL_RELEASE_KIND ||
      parsed.schemaVersion !== 1 ||
      !Array.isArray(parsed.segments) ||
      parsed.segments.length !== 9
    ) {
      fail('Expected a version 1 historical release envelope with exactly nine original segments.');
    }

    const input = parsed as unknown as HistoricalReleaseInput;
    const bundleRoot = realpathSync(dirname(file));
    const observed = new Map<string, string>();

    const artifact = (ref: HistoricalFile): string => {
      if (
        !object(ref) ||
        typeof ref.path !== 'string' ||
        !ref.path ||
        isAbsolute(ref.path) ||
        /[\\:\0]/.test(ref.path) ||
        ref.path.split('/').some(part => part === '..' || part === '' || part === '.') ||
        !hex(ref.sha256)
      ) {
        fail('Malformed or unsafe historical artifact reference.');
      }

      const target = resolve(bundleRoot, ref.path);

      if (!existsSync(target)) {
        fail(`Historical artifact is unavailable: ${ref.path}. Supply its original bytes; do not reacquire accepted segments.`);
      }

      const actual = realpathSync(target);
      const rel = relative(bundleRoot, actual);
      let cursor = bundleRoot;

      for (const part of ref.path.split('/')) {
        cursor = resolve(cursor, part);

        if (lstatSync(cursor).isSymbolicLink()) {
          fail(`Historical artifacts cannot traverse links: ${ref.path}.`);
        }
      }

      if (
        rel.split(/[\\/]/).includes('..') ||
        isAbsolute(rel) ||
        !lstatSync(target).isFile() ||
        lstatSync(target).size > 256 * 1024 * 1024
      ) {
        fail(`Unsafe or oversized historical artifact: ${ref.path}.`);
      }

      const digest = sha256(readFileSync(actual));

      if (digest !== ref.sha256 || (observed.has(actual) && observed.get(actual) !== digest)) {
        fail(`Historical artifact digest mismatch: ${ref.path}.`);
      }

      observed.set(actual, digest);

      return actual;
    };

    const json = <T>(ref: HistoricalFile): T => JSON.parse(readFileSync(artifact(ref), 'utf8')) as T;
    const release = json<OriginalRelease>(input.release);
    const environment = json<HostDeclaration>(input.environment);
    const finished = json<{ status: string; failure: string | null; contaminatedAttempts: number; finishedAt: string }>(input.finished);
    const journal = readFileSync(artifact(input.journal), 'utf8')
      .trim()
      .split('\n')
      .map(line => JSON.parse(line) as JournalEntry);
    const policy = release.loadPolicy;

    if (
      release.version !== '0.21.0' ||
      release.tag !== 'v0.21.0' ||
      release.repetitions !== 3 ||
      release.smoke !== false ||
      release.qualify !== true ||
      !timestamp(release.startedAt) ||
      !object(release.gpu) ||
      typeof release.gpu.model !== 'string' ||
      !release.gpu.model.trim() ||
      typeof release.gpu.driver !== 'string' ||
      !release.gpu.driver.trim() ||
      !environment.driver ||
      !environment.power
    ) {
      fail('Original release metadata does not declare the complete physical v0.21.0 policy.');
    }

    const hostKeys = ['os', 'cpu', 'nodeVersion', 'machine', 'driver', 'power', 'background', 'logicalCpus', 'totalMemoryBytes'] as const;

    if (
      !hostKeys.slice(0, 7).every(key => typeof environment[key] === 'string' && environment[key] !== '') ||
      ![environment.logicalCpus, environment.totalMemoryBytes].every(value => Number.isSafeInteger(value) && value > 0)
    ) {
      fail('Original environment lacks its recorded host identity.');
    }

    const requiredLibraries = [
      '@codexo/exojs',
      'pixi.js',
      'phaser',
      'excalibur',
      'matter-js',
      'planck',
      '@dimforge/rapier2d-compat',
      '@newkrok/nape-js',
      'playwright',
      'vite',
      '@pixi/layout',
      '@pixi/tilemap',
      'yoga-layout',
    ];

    if (
      !Array.isArray(release.toolchain) ||
      release.toolchain.some(
        entry =>
          !object(entry) ||
          typeof entry.name !== 'string' ||
          typeof entry.version !== 'string' ||
          !entry.version.trim() ||
          entry.version !== entry.version.trim() ||
          ['unknown', 'unreadable', 'not-installed', '0.0.0'].includes(entry.version),
      )
    ) {
      fail('Original toolchain versions are missing or unresolved.');
    }

    const versions = new Map(release.toolchain.map(entry => [entry.name, entry.version]));

    if (
      versions.size !== release.toolchain.length ||
      versions.size !== requiredLibraries.length ||
      requiredLibraries.some(name => !versions.has(name)) ||
      versions.get('@codexo/exojs') !== '0.21.0'
    ) {
      fail('Original toolchain does not identify every recorded dependency.');
    }

    if (
      !object(policy) ||
      !Number.isInteger(policy.stabilityMs) ||
      policy.stabilityMs < 10_000 ||
      policy.stabilityMs > 120_000 ||
      !object(policy.idle) ||
      ![policy.idle.cpu, policy.idle.gpu].every(value => Number.isInteger(value) && value >= 0 && value <= 30) ||
      policy.measurement !== 'coverage-only' ||
      !Number.isInteger(policy.retries) ||
      policy.retries < 0 ||
      policy.retries > 2 ||
      (policy.idleTimeoutMs !== null && (!Number.isInteger(policy.idleTimeoutMs) || policy.idleTimeoutMs < 1000))
    ) {
      fail('Original load policy is incomplete or weaker than the historical release policy.');
    }

    if (
      !timestamp(finished.finishedAt) ||
      !(
        (finished.status === 'qualified' && finished.failure === null) ||
        (finished.status === 'failed' && finished.failure === FINALIZER_REJECTION)
      )
    ) {
      fail('Historical finalizer failed for a reason other than the reviewed source-identity coupling.');
    }

    if (
      journal.some(
        entry =>
          !object(entry) ||
          !timestamp(entry.at) ||
          typeof entry.path !== 'string' ||
          !['started', 'accepted', 'failed', 'contaminated'].includes(entry.status),
      )
    ) {
      fail('Malformed original attempt journal.');
    }

    const accepted = journal.filter(entry => entry.status === 'accepted');
    const contaminated = journal.filter(entry => entry.status === 'contaminated').length;

    if (
      accepted.length !== 9 ||
      new Set(accepted.map(entry => entry.path)).size !== 9 ||
      finished.contaminatedAttempts !== contaminated ||
      contaminated > 9 * policy.retries
    ) {
      fail('Original attempt journal does not contain nine independent accepted segments.');
    }

    let journalIndex = 0;
    let journalEnd = Date.parse(release.startedAt);

    for (let repetition = 1; repetition <= 3; repetition++) {
      for (const domain of ['rendering', 'physics', 'competitive'] as const) {
        for (let attempt = 1; attempt <= policy.retries + 1; attempt++) {
          const started = journal[journalIndex++];
          const completed = journal[journalIndex++];
          const expected = `${domain}-${repetition}-attempt-${attempt}`;

          if (
            !started ||
            !completed ||
            started.path !== expected ||
            completed.path !== expected ||
            started.status !== 'started' ||
            !['accepted', 'contaminated'].includes(completed.status) ||
            Date.parse(started.at) < journalEnd ||
            Date.parse(completed.at) < Date.parse(started.at)
          ) {
            fail('Original attempt journal contains an impossible order or recovery chain.');
          }

          journalEnd = Date.parse(completed.at);

          if (completed.status === 'accepted') {
            break;
          }

          if (typeof completed.reason !== 'string' || !completed.reason || !hex(completed.loadSha256)) {
            fail('Original contaminated attempt lacks its preserved reason or load digest.');
          }

          if (attempt > policy.retries) {
            fail('Original attempt journal exceeds its recorded contamination retry limit.');
          }
        }
      }
    }

    if (journalIndex !== journal.length) {
      fail('Original attempt journal contains unrelated or extra acquisition attempts.');
    }

    const identity = verifyHistoricalIdentity({
      repoRoot,
      bundleRoot,
      execution: release.execution,
      patchPath: artifact(input.patch),
      tarballPath: artifact(input.runtimeTarball),
      inventoryPath: artifact(input.runtimeInventory),
    });
    const args = new Map([['suite', 'reference']]);
    const renderingPlan = resolveDomainPlan(args, 'rendering', false);
    const physicsPlan = resolveDomainPlan(args, 'physics', false);

    if (
      renderingPlan.meta.planHash !== HISTORICAL_PROTOCOL.rendering.hash ||
      physicsPlan.meta.planHash !== HISTORICAL_PROTOCOL.physics.hash ||
      historicalMatrixFingerprint(resolveMatrixCells({ plan: renderingPlan, backends: ['webgl2', 'webgpu'] })) !==
        HISTORICAL_PROTOCOL.rendering.matrix ||
      historicalMatrixFingerprint(resolvePhysicsMatrix(PHYSICS_ARMS, physicsPlan)) !== HISTORICAL_PROTOCOL.physics.matrix
    ) {
      fail('The historical matrix reader changed; restore the recorded protocol reader instead of reinterpreting old evidence.');
    }

    const rendering: ReportData[] = [];
    const physics: PhysicsReportData[] = [];
    const segments: Array<NonNullable<HistoricalReceipt['segments']>[number]> = [];
    const browsers = new Set<string>();
    const pairs = new Set<string>();
    let previousEnd = Date.parse(release.startedAt);
    let competitiveSpecs: readonly object[] | undefined;
    const competitiveRunIds = new Set<string>();

    for (const [index, segment] of input.segments.entries()) {
      const domain = (['rendering', 'physics', 'competitive'] as const)[index % 3]!;
      const repetition = Math.floor(index / 3);

      if (
        segment === null ||
        typeof segment !== 'object' ||
        segment.domain !== domain ||
        segment.repetition !== repetition ||
        typeof segment.attempt !== 'string' ||
        !new RegExp(`^${domain}-${repetition + 1}-attempt-[1-3]$`).test(segment.attempt)
      ) {
        fail('Historical segment coordinates must preserve rendering, physics and competitive order in each of three repetitions.');
      }

      const resultPath = artifact(segment.result);
      const loadPath = artifact(segment.load);
      const command = json<RunCommandResult>(segment.command);

      if (
        command.status !== 0 ||
        command.signal !== null ||
        command.timedOut ||
        command.aborted ||
        command.cleanupError ||
        command.logError ||
        !Number.isFinite(command.durationMs) ||
        command.durationMs <= 0
      ) {
        fail(`Segment ${segment.attempt} lacks a successful original command receipt.`);
      }

      const completion = accepted.filter(entry => entry.path === segment.attempt);
      const starts = journal.filter(entry => entry.path === segment.attempt && entry.status === 'started');

      if (
        completion.length !== 1 ||
        starts.length !== 1 ||
        completion[0]!.reason !== null ||
        completion[0]!.loadSha256 !== segment.load.sha256 ||
        journal.filter(entry => entry.path === segment.attempt).length !== 2
      ) {
        fail(`Segment ${segment.attempt} disagrees with its original accepted journal entry.`);
      }

      const pair = `${segment.result.sha256}/${segment.load.sha256}`;

      if (
        pairs.has(pair) ||
        segments.some(entry => entry.resultSha256 === segment.result.sha256 || entry.loadSha256 === segment.load.sha256)
      ) {
        fail('Historical repetitions reuse a result or load artifact.');
      }

      pairs.add(pair);
      const value = JSON.parse(readFileSync(resultPath, 'utf8')) as ReportData | PhysicsReportData | CompetitiveRun;
      let report: ReportData | PhysicsReportData;

      if (domain === 'competitive') {
        const run = value as CompetitiveRun;

        if (
          run.schemaVersion !== 1 ||
          run.error !== null ||
          !run.outcome ||
          run.runIndex !== repetition ||
          run.protocolHash !== HISTORICAL_PROTOCOL.competitive.hash ||
          !timestamp(run.startedAt) ||
          !timestamp(run.finishedAt) ||
          Date.parse(run.startedAt) > Date.parse(run.finishedAt) ||
          !run.runtime ||
          !run.sourceAfter ||
          typeof run.runId !== 'string' ||
          !run.runId ||
          competitiveRunIds.has(run.runId)
        ) {
          fail('Incomplete or incompatible original standard competitive segment.');
        }

        competitiveRunIds.add(run.runId);

        if (!object(run.host) || hostKeys.some(key => run.host[key] !== environment[key])) {
          fail('Competitive worker host differs from the original release environment.');
        }

        assertReportExecution(release.execution, { source: run.source, runtime: run.runtime });
        assertReportExecution(release.execution, { source: run.sourceAfter, runtime: run.runtime });
        report = run.outcome;
        validateRendering(run.outcome, '0.21.0', release.gpu.model, false);
        competitiveSpecs ??= report.results.map(result => result.spec);
        validateMatrix(report.results, competitiveSpecs);
      } else {
        report = value as ReportData | PhysicsReportData;
        validateReference(report, domain, release.execution, '0.21.0', release.gpu.model, false);

        if (domain === 'rendering') {
          rendering.push(report as ReportData);
        } else {
          physics.push(report as PhysicsReportData);
        }
      }

      if (
        report.results.length !== HISTORICAL_PROTOCOL[domain].cells ||
        historicalMatrixFingerprint(report.results.map(result => result.spec)) !== HISTORICAL_PROTOCOL[domain].matrix
      ) {
        fail(`Segment ${segment.attempt} does not match the frozen original workload and sample budgets.`);
      }

      const expectedLibraries =
        domain === 'physics'
          ? ['@codexo/exojs/physics/2d', 'matter-js', 'planck', '@dimforge/rapier2d-compat', '@newkrok/nape-js']
          : ['pixi.js', 'phaser', 'excalibur'];

      if (
        !Array.isArray(report.libraries) ||
        report.libraries.length !== expectedLibraries.length ||
        new Set(report.libraries.map(library => library.name)).size !== expectedLibraries.length ||
        report.libraries.some(
          library =>
            !expectedLibraries.includes(library.name) ||
            versions.get(library.name === '@codexo/exojs/physics/2d' ? '@codexo/exojs' : library.name) !== library.version,
        )
      ) {
        fail(`Segment ${segment.attempt} changed or omitted a recorded toolchain version.`);
      }

      if (domain === 'physics') {
        const host = (report as PhysicsReportData).provenance.host;

        if (
          host.cpu !== environment.cpu.trim() ||
          host.cpuCount !== environment.logicalCpus ||
          host.os !== environment.os ||
          !environment.machine.startsWith(`${environment.os.split(' ')[0]}/${host.arch}:`) ||
          (report as PhysicsReportData).provenance.fixedDelta !== 1 / 60
        ) {
          fail('Physics provenance or fixed delta differs from the original release environment and protocol.');
        }
      } else if ((report as ReportData).provenance.some(stamp => stamp.os !== environment.os)) {
        fail('Rendering provenance differs from the original release environment.');
      }

      const missingSamples =
        domain === 'physics'
          ? (report as PhysicsReportData).results.some(
              result =>
                result.status === 'ok' &&
                (!Array.isArray(result.stepSamplesMs) ||
                  !Number.isSafeInteger(result.stepsPerSample) ||
                  result.stepsPerSample < 1 ||
                  result.stepSamplesMs.length * result.stepsPerSample < result.spec.timedSteps),
            )
          : (report as ReportData).results.some(
              result =>
                result.status === 'ok' && (!Array.isArray(result.cpuSamplesMs) || result.cpuSamplesMs.length < result.spec.timedFrames),
            );

      if (missingSamples) {
        fail(`Segment ${segment.attempt} does not contain its original requested samples.`);
      }

      const load = validateRecordedLoad(loadPath, {
        id: segment.attempt,
        policy,
        driver: `${release.gpu.model}: NVIDIA ${release.gpu.driver}; ${environment.driver}`,
        ...(domain === 'physics' ? {} : { rendering: report as ReportData }),
      });
      const start = Date.parse(load.startedAt);
      const end = Date.parse(load.finishedAt);

      if (
        start < previousEnd ||
        end <= start ||
        Date.parse(starts[0]!.at) > start ||
        Date.parse(completion[0]!.at) < end ||
        Date.parse(finished.finishedAt) < end ||
        command.durationMs > load.durationMs + 5 ||
        load.gpu !== release.gpu.model ||
        load.driver !== release.gpu.driver
      ) {
        fail(`Segment ${segment.attempt} has mismatched, overlapping or incomplete acquisition intervals.`);
      }

      const within = (at: string): boolean => timestamp(at) && Date.parse(at) >= start - 5 && Date.parse(at) <= end + 5;
      const stamps = domain === 'physics' ? [(report as PhysicsReportData).provenance] : (report as ReportData).provenance;

      if (stamps.some(stamp => !within(stamp.timestamp))) {
        fail(`Segment ${segment.attempt} pairs its load log with a different measurement interval.`);
      }

      if (domain === 'competitive' && (!within((value as CompetitiveRun).startedAt) || !within((value as CompetitiveRun).finishedAt))) {
        fail('Competitive worker timestamps escape their recorded monitoring interval.');
      }

      for (const stamp of stamps) {
        browsers.add(stamp.browserVersion);
      }

      previousEnd = end;
      segments.push({
        domain,
        repetition,
        resultSha256: segment.result.sha256,
        loadSha256: segment.load.sha256,
        commandSha256: segment.command.sha256,
        cells: report.results.length,
        exceeded: report.results.filter(result => result.status === 'exceeded').length,
        unavailable: report.results.filter(result => result.status === 'unavailable').length,
      });
    }

    if (browsers.size !== 1) {
      fail('The original release segments did not share one identified browser build.');
    }

    const qualification: ReleaseQualification = {
      tag: release.tag,
      execution: release.execution,
      gpu: release.gpu.model,
      driver: `${release.gpu.model}: NVIDIA ${release.gpu.driver}; ${environment.driver}`,
      power: environment.power,
      loadPolicy: policy,
      contaminatedAttempts: contaminated,
      protocols: {
        rendering: HISTORICAL_PROTOCOL.rendering.hash,
        physics: HISTORICAL_PROTOCOL.physics.hash,
        competitive: HISTORICAL_PROTOCOL.competitive.hash,
      },
      evidence: segments.map(({ resultSha256, loadSha256 }) => ({ resultSha256, loadSha256 })),
    };
    const sources = { rendering: aggregateRenderingRuns(rendering), physics: aggregatePhysicsRuns(physics) };
    const derivedProfile = buildProfileDocument(sources, qualification);
    const problems = validateBenchProfile(derivedProfile, `${derivedProfile.profile.slug}.json`).filter(
      problem => problem !== HISTORICAL_IDENTITY_REJECTION,
    );

    if (problems.length > 0) {
      fail(`Historical aggregate failed its unchanged profile rules: ${problems.join('; ')}`);
    }

    if (input.profile !== undefined) {
      const original = json<BenchProfileDocument>(input.profile);
      const originalProblems = validateBenchProfile(original, `${original.profile?.slug}.json`).filter(
        problem => problem !== HISTORICAL_IDENTITY_REJECTION,
      );

      if (
        originalProblems.length > 0 ||
        original.schemaVersion !== 8 ||
        original.signature?.algorithm !== 'sha256' ||
        original.signature.value !== derivedProfile.signature.value
      ) {
        fail('Original profile does not canonically match the aggregate rebuilt from its raw segments.');
      }
    }

    if (input.closeout !== undefined) {
      const closeout = json<{ evidence: ReleaseQualification['evidence'] }>(input.closeout);

      if (JSON.stringify(closeout.evidence) !== JSON.stringify(qualification.evidence)) {
        fail('Original closeout hashes differ from the nine verified result/load pairs.');
      }
    }

    if (sha256(readFileSync(file)) !== inputSha256 || [...observed].some(([name, hash]) => sha256(readFileSync(name)) !== hash)) {
      fail('Historical evidence changed during validation.');
    }

    return {
      ...base(),
      status: 'qualified-historical',
      blockers: [],
      identity,
      originalExecution: release.execution,
      originalEnvironment: environment,
      originalToolchain: release.toolchain,
      originalProfilePresent: input.profile !== undefined,
      originalFinalizer: { status: finished.status, failure: finished.failure },
      derivedProfile,
      segments,
      comparisonMarkdown: renderComparison(sources),
    };
  } catch (error) {
    return { ...base(), status: 'blocked', blockers: [error instanceof Error ? error.message : String(error)] };
  }
};

const escape = (value: string): string =>
  value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');

/** A derived report beside the archive; no original profile or result file is replaced. */
export const writeHistoricalReleaseReport = (receipt: HistoricalReceipt, out: string): void => {
  mkdirSync(out, { recursive: true });

  const writeDerived = (name: string, value: string): void => {
    const path = resolve(out, name);

    if (existsSync(path)) {
      if (readFileSync(path, 'utf8') !== value) {
        fail(`Refusing to overwrite an existing historical artifact: ${name}. Select a fresh --out directory.`);
      }

      return;
    }

    writeFileSync(path, value, { flag: 'wx' });
  };

  const markdown = `# Historical v0.21.0 benchmark evidence\n\nStatus: **${receipt.status}**. This is the original nine-segment policy, not current-release qualification.\n\n${receipt.blockers.map(blocker => `- ${blocker}`).join('\n')}\n\n## Independent executable and harness identity\n\n\`\`\`json\n${JSON.stringify(receipt.identity ?? null, null, 2)}\n\`\`\`\n\nOriginal dirty/source stamp is preserved:\n\n\`\`\`json\n${JSON.stringify({ execution: receipt.originalExecution, environment: receipt.originalEnvironment, toolchain: receipt.originalToolchain }, null, 2)}\n\`\`\`\n\n${receipt.limits.map(limit => `- ${limit}`).join('\n')}\n\n${receipt.comparisonMarkdown ?? ''}\n`;
  writeDerived('historical-receipt.json', `${JSON.stringify(receipt, null, 2)}\n`);
  writeDerived('historical-report.md', markdown);
  writeDerived(
    'historical-report.html',
    `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Historical v0.21.0 evidence</title><style>body{font:16px/1.5 system-ui;max-width:1100px;margin:2rem auto;padding:0 1rem;color:#17233a;background:#f6f8fc}h1{font-size:2rem}pre{white-space:pre-wrap;overflow-wrap:anywhere;background:white;border:1px solid #d5deeb;padding:1rem}summary{cursor:pointer;font-weight:600}a{color:#1454a0}</style><h1>Historical v0.21.0 evidence</h1><p><strong>${escape(receipt.status)}</strong> under the original nine-segment policy. This report does not authorize publication or satisfy v0.22 qualification.</p>${receipt.blockers.map(blocker => `<p>${escape(blocker)}</p>`).join('')}<p><a href="historical-receipt.json">Machine-readable receipt</a> · <a href="historical-report.md">Complete Markdown report</a></p><details open><summary>Executable, harness and protocol evidence</summary><pre>${escape(JSON.stringify({ identity: receipt.identity, originalExecution: receipt.originalExecution, originalEnvironment: receipt.originalEnvironment, originalToolchain: receipt.originalToolchain, segments: receipt.segments, originalFinalizer: receipt.originalFinalizer, limits: receipt.limits }, null, 2))}</pre></details><details><summary>Preserved performance comparisons</summary><pre>${escape(receipt.comparisonMarkdown ?? 'Raw evidence is not yet available.')}</pre></details></html>`,
  );
};
