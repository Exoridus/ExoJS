import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve } from 'node:path';

import { normalizeGpuAdapter } from '../profile/slug';
import { executionIdentity, sha256 } from '../shared/execution';
import { type LoadSample, MeasurementCoverage } from '../shared/loadGuard';
import { isSoftwareRenderer } from '../shared/provenance';
import type { AcquisitionAttempt, BenchmarkSession, EvidenceQualification, PlannedCell } from './model';
import { canonicalJson, fingerprint, requiredPlan, specKey } from './plan';

const object = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const strings = (value: unknown): value is string[] => Array.isArray(value) && value.every(entry => typeof entry === 'string');
const positive = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
const hex = (value: unknown, min = 64): value is string => typeof value === 'string' && new RegExp(`^[a-f\\d]{${min},64}$`).test(value);
const executionValid = (value: unknown): boolean =>
  object(value) &&
  object(value.source) &&
  object(value.runtime) &&
  hex(value.source.commit, 40) &&
  hex(value.source.tree, 40) &&
  typeof value.source.dirty === 'boolean' &&
  hex(value.source.trackedDiffSha256) &&
  hex(value.source.workspaceLockSha256) &&
  ['production-esm', 'vite-source'].includes(String(value.runtime.kind)) &&
  hex(value.runtime.fingerprintSha256) &&
  hex(value.runtime.workloadSha256);
const hostValid = (value: unknown): boolean =>
  object(value) &&
  ['os', 'cpu', 'nodeVersion', 'machine', 'driver', 'power', 'background'].every(
    key => typeof value[key] === 'string' && value[key] !== '',
  ) &&
  positive(value.logicalCpus) &&
  positive(value.totalMemoryBytes);

/** Throws on malformed or duplicate evidence before any consumer trusts the qualification label. */
export const assertBenchmarkSession: (value: unknown) => asserts value is BenchmarkSession = value => {
  if (
    !object(value) ||
    value.kind !== 'exojs-benchmark' ||
    value.schemaVersion !== 1 ||
    !object(value.plan) ||
    !Array.isArray(value.plan.cells) ||
    value.plan.cells.length === 0 ||
    !Array.isArray(value.attempts) ||
    !executionValid(value.execution) ||
    !hostValid(value.host) ||
    !object(value.plan.settings) ||
    !object(value.qualification) ||
    !strings(value.qualification.blockers) ||
    !strings(value.qualification.missingCellIds) ||
    !['qualified', 'blocked'].includes(String(value.qualification.status)) ||
    !Array.isArray(value.plan.unsupported) ||
    !object(value.plan.summary) ||
    typeof value.engineVersion !== 'string' ||
    typeof value.createdAt !== 'string' ||
    !Number.isFinite(Date.parse(value.createdAt)) ||
    typeof value.updatedAt !== 'string' ||
    !Number.isFinite(Date.parse(value.updatedAt))
  ) {
    throw new Error('Expected a version 1 exojs-benchmark document. Historical evidence retains its original reader.');
  }

  const settings = value.plan.settings;
  const percentage = (entry: unknown): boolean => typeof entry === 'number' && Number.isFinite(entry) && entry >= 0 && entry <= 100;

  if (
    !['engines', 'configs', 'backends', 'domains', 'scenarios', 'instrumentation'].every(key => strings(settings[key])) ||
    !['runs', 'frames', 'warmupFrames', 'cycles', 'timeoutMs'].every(key => positive(settings[key])) ||
    !['software', 'capture', 'smoke', 'monitored'].every(key => typeof settings[key] === 'boolean') ||
    (settings.cpuProfile !== undefined && typeof settings.cpuProfile !== 'boolean') ||
    !['production-esm', 'vite-source'].includes(String(settings.runtime)) ||
    !['chromium', 'webkit'].includes(String(settings.browser)) ||
    !object(settings.loadPolicy) ||
    !positive(settings.loadPolicy.stabilityMs) ||
    !object(settings.loadPolicy.idle) ||
    !percentage(settings.loadPolicy.idle.cpu) ||
    !percentage(settings.loadPolicy.idle.gpu) ||
    settings.loadPolicy.measurement !== 'coverage-only' ||
    (settings.loadPolicy.idleTimeoutMs !== null && !positive(settings.loadPolicy.idleTimeoutMs)) ||
    !Number.isSafeInteger(settings.loadPolicy.retries) ||
    Number(settings.loadPolicy.retries) < 0 ||
    Number(settings.loadPolicy.retries) > 2 ||
    (settings.steps !== undefined && !positive(settings.steps)) ||
    (settings.platform !== undefined && typeof settings.platform !== 'string') ||
    (typeof settings.load === 'string'
      ? !['low', 'primary', 'high', 'all'].includes(settings.load)
      : !Array.isArray(settings.load) || settings.load.length === 0 || !settings.load.every(positive))
  ) {
    throw new Error('Malformed acquisition settings.');
  }

  const ids = new Set<string>();

  for (const cell of value.plan.cells) {
    if (
      !object(cell) ||
      !hex(cell.id) ||
      !hex(cell.workloadHash) ||
      !object(cell.spec) ||
      !Number.isSafeInteger(cell.repetition) ||
      Number(cell.repetition) < 0 ||
      !['rendering', 'physics'].includes(String(cell.domain)) ||
      typeof cell.scenario !== 'string' ||
      typeof cell.engine !== 'string' ||
      typeof cell.config !== 'string' ||
      !positive(cell.load) ||
      ids.has(cell.id) ||
      typeof cell.unit !== 'string' ||
      cell.spec.engine !== cell.engine ||
      cell.spec.config !== cell.config ||
      cell.spec.archetype !== cell.scenario ||
      (cell.domain === 'rendering'
        ? !positive(cell.spec.timedFrames) ||
          !positive(cell.spec.warmupFrames) ||
          cell.spec.nodeCount !== cell.load ||
          cell.spec.backend !== cell.backend
        : !positive(cell.spec.timedSteps) ||
          !positive(cell.spec.warmupSteps) ||
          cell.spec.bodyCount !== cell.load ||
          cell.backend !== 'cpu') ||
      cell.id !== fingerprint({ workloadHash: cell.workloadHash, repetition: cell.repetition })
    ) {
      throw new Error('Malformed or duplicate benchmark cell identity.');
    }

    ids.add(cell.id);
  }

  if (value.plan.hash !== fingerprint([...ids].sort())) {
    throw new Error('Benchmark plan digest does not match its cells.');
  }

  const attempts = new Set<string>();

  for (const attempt of value.attempts) {
    if (
      !object(attempt) ||
      typeof attempt.id !== 'string' ||
      attempts.has(attempt.id) ||
      !strings(attempt.cellIds) ||
      attempt.cellIds.some(id => !ids.has(id)) ||
      new Set(attempt.cellIds).size !== attempt.cellIds.length ||
      !executionValid(attempt.execution) ||
      !hostValid(attempt.host) ||
      !object(attempt.evidence) ||
      typeof attempt.evidence.path !== 'string' ||
      !hex(attempt.evidence.resultSha256) ||
      !hex(attempt.evidence.receiptSha256) ||
      !['rendering', 'physics'].includes(String(attempt.domain)) ||
      !Number.isSafeInteger(attempt.repetition) ||
      typeof attempt.startedAt !== 'string' ||
      !Number.isFinite(Date.parse(attempt.startedAt)) ||
      typeof attempt.finishedAt !== 'string' ||
      !Number.isFinite(Date.parse(attempt.finishedAt)) ||
      !(attempt.reason === null || typeof attempt.reason === 'string') ||
      !['accepted', 'unverified', 'failed', 'contaminated', 'interrupted'].includes(String(attempt.status))
    ) {
      throw new Error('Malformed or duplicate acquisition attempt.');
    }

    attempts.add(attempt.id);

    if (
      attempt.cpuProfiles !== undefined &&
      (!Array.isArray(attempt.cpuProfiles) ||
        attempt.cpuProfiles.some(
          profile =>
            !object(profile) ||
            !object(profile.spec) ||
            !object(profile.provenance) ||
            !object(profile.raw) ||
            !Array.isArray(profile.raw.nodes) ||
            !positive(profile.frames) ||
            !Number.isFinite(profile.wallMs) ||
            !Number.isFinite(profile.totalSelfMs) ||
            !Array.isArray(profile.rows) ||
            !Array.isArray(profile.byFile),
        ))
    ) {
      throw new Error('Malformed CPU profiling investigation.');
    }

    for (const id of attempt.cellIds) {
      const cell = value.plan.cells.find(candidate => object(candidate) && candidate.id === id) as Record<string, unknown>;

      if (cell.repetition !== attempt.repetition || cell.domain !== attempt.domain) {
        throw new Error('Attempt relabels a cell as a different repetition or domain.');
      }
    }

    for (const domain of ['rendering', 'physics'] as const) {
      const outcome = attempt[domain];

      if (outcome === undefined) {
        continue;
      }

      if (
        !object(outcome) ||
        !Array.isArray(outcome.results) ||
        !Array.isArray(outcome.libraries) ||
        (domain === 'rendering' ? !Array.isArray(outcome.provenance) : !object(outcome.provenance))
      ) {
        throw new Error('Malformed acquisition outcome.');
      }

      for (const result of outcome.results) {
        if (
          !object(result) ||
          !object(result.spec) ||
          !['ok', 'exceeded', 'unavailable'].includes(String(result.status)) ||
          !object(result.structural) ||
          (domain === 'rendering'
            ? !Number.isFinite(result.cpuMsMedian) || !Number.isFinite(result.cpuMsP95)
            : !Number.isFinite(result.stepMsMedian) || !Number.isFinite(result.stepMsP95))
        ) {
          throw new Error('Malformed cell result.');
        }
      }
    }
  }
};

export const resultFor = (attempt: AcquisitionAttempt, cell: PlannedCell) => {
  const results = cell.domain === 'rendering' ? attempt.rendering?.results : attempt.physics?.results;
  const matches = results?.filter(result => specKey(result.spec) === specKey(cell.spec)) ?? [];

  return matches.length === 1 ? matches[0] : undefined;
};

const validSamples = (samples: readonly number[] | undefined): boolean =>
  Array.isArray(samples) && samples.length > 0 && samples.every(sample => Number.isFinite(sample) && sample >= 0);

/** Accepted means the acquisition conditions passed; unavailable cells still remain missing. */
export const reusableCell = (session: BenchmarkSession, attempt: AcquisitionAttempt, cell: PlannedCell, qualified = false): boolean => {
  if (
    !attempt.cellIds.includes(cell.id) ||
    (qualified ? attempt.status !== 'accepted' : !['accepted', 'unverified'].includes(attempt.status)) ||
    executionIdentity(attempt.execution) !== executionIdentity(session.execution) ||
    canonicalJson(attempt.host) !== canonicalJson(session.host)
  ) {
    return false;
  }

  const result = resultFor(attempt, cell);

  if (result === undefined) {
    return false;
  }

  if (
    session.plan.settings.cpuProfile &&
    cell.domain === 'rendering' &&
    attempt.cpuProfiles?.filter(profile => specKey(profile.spec) === specKey(cell.spec)).length !== 1
  ) {
    return false;
  }

  // Budget exits are unfavorable evidence, not a reason to cherry-pick another attempt.
  if (result.status === 'exceeded') {
    return typeof result.note === 'string' && result.note.length > 0;
  }

  if (result.status !== 'ok') {
    return qualified && cell.domain === 'physics' && result.note?.includes('clock ticks a median needs to resolve') === true;
  }

  if ('cpuMsMedian' in result) {
    if (cell.domain !== 'rendering' || !validSamples(result.cpuSamplesMs) || result.cpuSamplesMs!.length < cell.spec.timedFrames) {
      return false;
    }

    if (
      qualified &&
      (result.telemetry?.warmup.completedFrames !== result.telemetry?.warmup.requestedFrames ||
        result.telemetry?.mutation.verified !== true ||
        result.clock?.crossOriginIsolated !== true ||
        result.renderer?.backend !== cell.backend ||
        !result.renderer.adapter ||
        isSoftwareRenderer(result.renderer.adapter))
    ) {
      return false;
    }
  } else if (
    cell.domain !== 'physics' ||
    !validSamples(result.stepSamplesMs) ||
    !positive(result.stepsPerSample) ||
    result.stepSamplesMs!.length * result.stepsPerSample < cell.spec.timedSteps
  ) {
    return false;
  }

  return true;
};

export const missingCells = (session: BenchmarkSession, cells = session.plan.cells, qualified = false): readonly PlannedCell[] =>
  cells.filter(cell => !session.attempts.some(attempt => reusableCell(session, attempt, cell, qualified)));

/** Pure evidence policy: never launches browsers or rewrites a release tag. */
export const validateUnifiedEvidence = (session: BenchmarkSession): EvidenceQualification => {
  const blockers: string[] = [];
  const settings = session.plan.settings;
  let required: readonly PlannedCell[];

  try {
    required = requiredPlan(settings).cells;
  } catch (error) {
    return { status: 'blocked', blockers: [`Invalid acquisition policy: ${String(error)}`], missingCellIds: [] };
  }

  if (
    session.execution.runtime.kind !== 'production-esm' ||
    session.execution.source.dirty ||
    !session.execution.runtime.revision ||
    !session.execution.runtime.tree ||
    session.execution.runtime.revision.endsWith('-dirty')
  ) {
    blockers.push('Release evidence requires an exact clean harness and production ESM executable identity.');
  }

  if (!settings.monitored || settings.smoke || settings.software || settings.capture || settings.cpuProfile) {
    blockers.push('Hardware and load verification are missing or this is a diagnostic smoke/software/capture acquisition.');
  }

  if (
    settings.loadPolicy.stabilityMs < 10_000 ||
    settings.loadPolicy.idle.cpu > 30 ||
    settings.loadPolicy.idle.gpu > 30 ||
    settings.loadPolicy.measurement !== 'coverage-only' ||
    !/NVIDIA\s+[\d.]+/.test(session.host.driver)
  ) {
    blockers.push('Missing or weaker-than-required idle/load and driver verification.');
  }

  const accepted = session.attempts.filter(attempt => attempt.status === 'accepted');
  const browsers = new Set<string>();

  for (const attempt of accepted) {
    if (!attempt.evidence.commandSha256 || !attempt.evidence.logSha256) {
      blockers.push(`Attempt ${attempt.id} has no immutable process-completion and log evidence.`);
    }

    if (!attempt.evidence.loadSha256) {
      blockers.push(`Attempt ${attempt.id} has no monitored load evidence.`);
    }

    const stamps = attempt.rendering?.provenance ?? (attempt.physics ? [attempt.physics.provenance] : []);
    const libraries = attempt.rendering?.libraries ?? attempt.physics?.libraries ?? [];

    if (
      libraries.length === 0 ||
      libraries.some(library => !library.version || ['unknown', 'unreadable', 'not-installed', '0.0.0'].includes(library.version))
    ) {
      blockers.push(`Attempt ${attempt.id} has unresolved dependency versions.`);
    }

    for (const stamp of stamps) {
      browsers.add(stamp.browserVersion);

      if (
        stamp.browser !== 'chromium' ||
        !stamp.browserVersion ||
        stamp.browserVersion === 'not-launched' ||
        !stamp.clock?.crossOriginIsolated ||
        stamp.engineVersion !== session.engineVersion ||
        !Number.isFinite(Date.parse(stamp.timestamp))
      ) {
        blockers.push(`Attempt ${attempt.id} has incomplete browser/clock/version provenance.`);
      }

      if (
        'software' in stamp &&
        (stamp.software || stamp.adapterUnverified || stamp.adapterMismatch || isSoftwareRenderer(stamp.adapter))
      ) {
        blockers.push(`Attempt ${attempt.id} did not verify physical rendering hardware.`);
      }
    }
  }

  if (browsers.size !== 1) {
    blockers.push('Release observations must share one identified browser build.');
  }

  const missing = missingCells(session, required, true);
  const requiredArms = new Set(required.map(cell => `${cell.domain}/${cell.engine}/${cell.backend}/${cell.repetition}`));

  for (const arm of requiredArms) {
    if (
      !required.some(
        cell =>
          `${cell.domain}/${cell.engine}/${cell.backend}/${cell.repetition}` === arm &&
          accepted.some(attempt => reusableCell(session, attempt, cell, true) && resultFor(attempt, cell)?.status === 'ok'),
      )
    ) {
      blockers.push(`No successful qualified cell for required arm ${arm}; budget exits alone cannot qualify an engine.`);
    }
  }

  if (missing.length > 0) {
    blockers.push(`${missing.length} mandatory measurement cells are missing, incompatible or invalid.`);
  }

  return {
    status: blockers.length === 0 ? 'qualified' : 'blocked',
    blockers: [...new Set(blockers)],
    missingCellIds: missing.map(cell => cell.id),
  };
};

/** Prevent evidence paths from escaping their bundle, including symlink escapes. */
const contained = (root: string, path: string): string => {
  const resolved = resolve(root, path);
  const outside = (candidate: string): boolean =>
    candidate === '..' || candidate.startsWith(`..${process.platform === 'win32' ? '\\' : '/'}`) || isAbsolute(candidate);

  if (
    isAbsolute(path) ||
    outside(relative(resolve(root), resolved)) ||
    (existsSync(resolved) && outside(relative(realpathSync(root), realpathSync(resolved))))
  ) {
    throw new Error('Evidence path escapes its benchmark bundle.');
  }

  return resolved;
};

/** Recheck monitoring continuity and idle thresholds rather than trusting a stored accepted label. */
const validateLoadLog = (session: BenchmarkSession, attempt: AcquisitionAttempt, file: string): void => {
  const rows = readFileSync(file, 'utf8')
    .trim()
    .split('\n')
    .map(line => JSON.parse(line) as LoadSample & { phase: string });
  const idle = rows.filter(row => row.phase === 'preflight');
  const measured = rows.filter(row => row.phase === 'measurement');
  const finish = rows.find(row => row.phase === 'finished');
  const starts = rows.filter(row => row.phase === 'started');
  const policy = session.plan.settings.loadPolicy;
  const utilization = (value: unknown): boolean => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 100;

  if (
    starts.length !== 1 ||
    rows.filter(row => row.phase === 'finished').length !== 1 ||
    rows.some(
      row =>
        !['preflight', 'started', 'measurement', 'finished'].includes(row.phase) ||
        !Number.isFinite(row.time) ||
        !Number.isFinite(Date.parse(row.at)),
    ) ||
    [...idle, ...measured].some(
      row =>
        !utilization(row.cpu) ||
        !row.gpu ||
        !utilization(row.gpu.percent) ||
        typeof row.gpu.model !== 'string' ||
        !row.gpu.model ||
        typeof row.gpu.driver !== 'string' ||
        !row.gpu.driver,
    )
  ) {
    throw new Error(`Attempt ${attempt.id} has malformed load samples.`);
  }

  if (
    idle.length < 2 ||
    !finish ||
    measured.length === 0 ||
    idle.at(-1)!.time - idle[0]!.time < policy.stabilityMs ||
    Date.parse(starts[0]!.at) > Date.parse(attempt.startedAt) ||
    Date.parse(finish.at) < Date.parse(attempt.finishedAt) ||
    idle.some(row => row.cpu === null || row.gpu === null || row.cpu > policy.idle.cpu || row.gpu.percent > policy.idle.gpu)
  ) {
    throw new Error(`Attempt ${attempt.id} is missing the required idle and measurement coverage.`);
  }

  const coverage = new MeasurementCoverage(idle[0]!);

  for (const row of [...idle.slice(1), ...measured]) {
    coverage.observe(row);
  }

  if (coverage.issue(finish) !== null) {
    throw new Error(`Attempt ${attempt.id} has interrupted load monitoring.`);
  }

  const device = idle[0]!.gpu!;

  if (
    [...idle, ...measured].some(row => row.gpu?.model !== device.model || row.gpu?.driver !== device.driver) ||
    !session.host.driver.includes(`${device.model}: NVIDIA ${device.driver}`)
  ) {
    throw new Error(`Attempt ${attempt.id} changed its monitored GPU or driver.`);
  }

  for (const stamp of attempt.rendering?.provenance ?? []) {
    const matches =
      stamp.backend === 'webgl2'
        ? normalizeGpuAdapter(stamp.adapter) === normalizeGpuAdapter(device.model)
        : /(?:^|\b)(?:nvidia|0x10de)(?:\b|$)/i.test(stamp.adapter);

    if (!matches) {
      throw new Error(`Attempt ${attempt.id} measured a different GPU than its load monitor.`);
    }
  }
};

/** Supervisor acceptance is bound independently of the worker's result payload. */
export const attemptReceipt = (attempt: AcquisitionAttempt): object => {
  const { rendering: _rendering, physics: _physics, cpuProfiles: _profiles, evidence, ...metadata } = attempt;
  const { receiptSha256: _receipt, ...artifacts } = evidence;

  return { ...metadata, evidence: artifacts };
};

/** Disk validation binds the summary to immutable results and load logs; report-only never reacquires. */
export const readBenchmarkSession = (path: string): BenchmarkSession => {
  const file = resolve(path);
  const value: unknown = JSON.parse(readFileSync(file, 'utf8'));
  assertBenchmarkSession(value);
  const session: BenchmarkSession = value;

  for (const attempt of session.attempts) {
    const root = dirname(file);

    for (const [artifact, digest] of [
      ['command.json', attempt.evidence.commandSha256],
      ['command.log', attempt.evidence.logSha256],
    ] as const) {
      if (
        digest !== undefined &&
        (!hex(digest) || sha256(readFileSync(contained(root, `${attempt.evidence.path}/${artifact}`))) !== digest)
      ) {
        throw new Error(`Command evidence digest mismatch for attempt ${attempt.id}.`);
      }
    }

    if (attempt.evidence.commandSha256 !== undefined && ['accepted', 'unverified'].includes(attempt.status)) {
      const command = JSON.parse(readFileSync(contained(root, `${attempt.evidence.path}/command.json`), 'utf8')) as Record<string, unknown>;

      if (
        command.status !== 0 ||
        command.signal !== null ||
        command.aborted ||
        command.timedOut ||
        command.cleanupError ||
        command.logError ||
        !Number.isFinite(command.durationMs) ||
        Number(command.durationMs) < 0
      ) {
        throw new Error(`Attempt ${attempt.id} has no successful process completion.`);
      }
    }

    const resultPath = contained(root, `${attempt.evidence.path}/result.json`);

    if (!existsSync(resultPath) || sha256(readFileSync(resultPath)) !== attempt.evidence.resultSha256) {
      throw new Error(`Result digest mismatch for attempt ${attempt.id}.`);
    }

    const result = JSON.parse(readFileSync(resultPath, 'utf8')) as AcquisitionAttempt;

    for (const key of ['id', 'repetition', 'domain', 'cellIds', 'startedAt', 'finishedAt'] as const) {
      if (canonicalJson(result[key]) !== canonicalJson(attempt[key])) {
        throw new Error(`Worker envelope differs from preserved evidence for attempt ${attempt.id}.`);
      }
    }

    const receiptPath = contained(root, `${attempt.evidence.path}/attempt.json`);

    if (
      !existsSync(receiptPath) ||
      sha256(readFileSync(receiptPath)) !== attempt.evidence.receiptSha256 ||
      canonicalJson(JSON.parse(readFileSync(receiptPath, 'utf8'))) !== canonicalJson(attemptReceipt(attempt))
    ) {
      throw new Error(`Supervisor receipt differs from preserved evidence for attempt ${attempt.id}.`);
    }

    if (
      canonicalJson(result.rendering) !== canonicalJson(attempt.rendering) ||
      canonicalJson(result.cpuProfiles) !== canonicalJson(attempt.cpuProfiles) ||
      canonicalJson(result.physics) !== canonicalJson(attempt.physics) ||
      canonicalJson(result.execution) !== canonicalJson(attempt.execution) ||
      canonicalJson(result.host) !== canonicalJson(attempt.host)
    ) {
      throw new Error(`Embedded observations differ from preserved evidence for attempt ${attempt.id}.`);
    }

    const loadPath = attempt.evidence.loadSha256 ? contained(root, `${attempt.evidence.path}/load.jsonl`) : undefined;

    if (loadPath !== undefined && sha256(readFileSync(loadPath)) !== attempt.evidence.loadSha256) {
      throw new Error(`Load digest mismatch for attempt ${attempt.id}.`);
    }

    if (attempt.status === 'accepted') {
      if (!attempt.evidence.loadSha256) {
        throw new Error(`Accepted attempt ${attempt.id} is missing load evidence.`);
      }

      validateLoadLog(session, attempt, loadPath!);
    }
  }

  return { ...session, qualification: validateUnifiedEvidence(session) };
};
