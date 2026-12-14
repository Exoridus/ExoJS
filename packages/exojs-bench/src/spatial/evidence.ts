import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve, sep } from 'node:path';

import { sha256 } from '../shared/execution';
import { validateRecordedLoad } from '../shared/loadEvidence';
import { csvField } from '../shared/report';
import { median, percentile } from '../shared/timing';
import type { Bundles } from './bundles';
import { armKey, type Cell, type Plan, referencePins, scheduled, workloadHash } from './plan';
import type { AdapterIdentity, Observation } from './types';
import { type ScreenshotPixels, validateImage } from './visual';
import { unsupported } from './workload';

const { decodeScreenshot } = createRequire(import.meta.url)('../../../../scripts/qualification/spatial/pixel-evidence.ts') as {
  decodeScreenshot: (png: Buffer) => ScreenshotPixels;
};

export const loadPolicy = {
  stabilityMs: 15_000,
  idle: { cpu: 15, gpu: 10 },
  idleTimeoutMs: 600_000,
  measurement: 'coverage-only',
  retries: 0,
} as const;
export interface Hardware {
  readonly model: string;
  readonly driver: string;
  readonly device: string;
}
export interface Manifest {
  readonly kind: 'exojs-competitive-spatial';
  readonly version: 1;
  readonly plan: Plan;
  readonly production: Bundles;
  readonly hardware: Hardware | null;
  readonly sourceLock: string;
  readonly workloadSource: string;
  readonly host: object;
  readonly browser: {
    readonly version: string;
    readonly sha256: string;
    readonly flags: readonly string[];
    readonly effectiveFlags?: readonly string[];
    readonly headless: boolean;
  };
}
export interface VisualReceipt {
  readonly observation: Observation;
  readonly sha256?: string;
  readonly frame: number;
  readonly errors: readonly string[];
}
export interface AllocationReceipt {
  readonly file: string;
  readonly sha256: string;
  readonly samplingInterval: number;
}

export interface TimingReceipt {
  readonly observation: Observation;
  readonly allocation?: AllocationReceipt;
  readonly errors: readonly string[];
}

const validTime = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0;
const canonicalPci = (value: string): string => value.toLowerCase().replace(/^0x/, '').replace(/^0+/, '');

export const forcesSoftware = (flag: string): boolean =>
  /^--(?:use-angle|use-vulkan|use-gl)=(?:swiftshader(?:-webgl)?|software|llvmpipe|lavapipe|warp)$/i.test(flag) || flag === '--disable-gpu';

export const validateAdapter = (identity: AdapterIdentity | null, backend: Cell['backend'], hardware: Hardware | null): void => {
  if (!identity || identity.backend !== backend) {
    throw new Error('Requested backend did not render.');
  }

  if (hardware) {
    const { vendor, renderer, fallback, device } = identity;
    const label = `${vendor} ${renderer}`;
    const model = hardware.model.replace(/^NVIDIA /i, '');
    const expectedDevice =
      identity.backend === 'webgpu' &&
      /^(?:nvidia|0x10de)$/i.test(vendor) &&
      canonicalPci(device) !== '' &&
      canonicalPci(device) === canonicalPci(hardware.device);

    if (
      fallback === true ||
      /swiftshader|llvmpipe|software|basic render|warp/i.test(label) ||
      (!label.toLowerCase().includes(model.toLowerCase()) && !expectedDevice)
    ) {
      throw new Error(`Physical adapter mismatch: ${label} ${device}.`);
    }
  }
};

export const validateObservation = (
  receipt: TimingReceipt,
  cell: Cell,
  manifest: Pick<Manifest, 'plan' | 'hardware'>,
  visual = false,
): void => {
  const { observation, errors } = receipt;

  if (errors.length > 0 || observation.error !== null || observation.status !== 'complete') {
    throw new Error(errors[0] ?? observation.error ?? 'Incomplete acquisition.');
  }

  validateAdapter(observation.identity, cell.backend, manifest.hardware);

  if (
    manifest.plan.mode === 'software' &&
    observation.identity?.fallback !== true &&
    !/swiftshader|llvmpipe|lavapipe|software|basic render|warp/i.test(observation.identity?.renderer ?? '')
  ) {
    throw new Error('Software smoke did not select a software adapter.');
  }

  if (
    observation.surface?.width !== cell.workload.width ||
    observation.surface.height !== cell.workload.height ||
    observation.surface.dpr !== 1
  ) {
    throw new Error('Measured backbuffer or DPR differs from the workload.');
  }

  if (![observation.initializationMs, observation.firstRenderMs, observation.queueDrainMs, observation.destructionMs].every(validTime)) {
    throw new Error('Missing or invalid lifecycle observations.');
  }

  if (manifest.plan.exoVisibility === 'gpu' && !(typeof observation.indirectDraws === 'number' && observation.indirectDraws > 0)) {
    throw new Error('The GPU visibility cell did not report native indirect draws.');
  }

  if (visual) {
    return;
  }

  const { frames, warmup, instrumentation } = manifest.plan;

  if (
    observation.samples.length !== frames ||
    observation.samples.some(
      (sample, index) =>
        sample.frame !== warmup + index + 1 ||
        ![sample.cpuMs, sample.mutationMs, sample.renderMs, sample.rafMs].every(validTime) ||
        sample.rafMs <= 0 ||
        Math.abs(sample.cpuMs - (sample.mutationMs + sample.renderMs)) > 1e-6,
    )
  ) {
    throw new Error('Missing or invalid frame observations.');
  }

  if (
    observation.gpuSamples.some(
      ({ frame, ms, renderMs, computeMs }, index) =>
        !Number.isInteger(frame) ||
        frame <= warmup ||
        frame > warmup + frames ||
        !validTime(ms) ||
        (cell.backend === 'webgpu' && (!validTime(renderMs) || !validTime(computeMs) || Math.abs(ms - renderMs - computeMs) > 1e-6)) ||
        (index > 0 && frame <= observation.gpuSamples[index - 1]!.frame),
    ) ||
    (observation.gpuSamples.length > 0 && (instrumentation !== 'gpu' || observation.gpuStatus !== 'available'))
  ) {
    throw new Error('Invalid GPU samples.');
  }

  if (
    observation.uploads.some(
      ({ frame, bufferBytes, calls, draws, dispatches, textureBytes, textureCalls, uncountedTextureCalls }, index) =>
        frame !== warmup + index + 1 ||
        ![bufferBytes, calls, draws, dispatches ?? 0, textureBytes ?? 0, textureCalls ?? 0, uncountedTextureCalls ?? 0].every(
          value => Number.isSafeInteger(value) && value >= 0,
        ),
    ) ||
    (observation.uploads.length > 0 && (observation.uploads.length !== frames || instrumentation !== 'uploads'))
  ) {
    throw new Error('Invalid upload samples.');
  }
};

export const visualFrame = (cell: Cell): number => (cell.workload.scenario === 'graph-reattach' ? 102 : 4);
const readJson = <T>(file: string): T => JSON.parse(readFileSync(file, 'utf8')) as T;

const validatedPath = (root: string, file: string): string => {
  const path = resolve(root, file);

  if (!path.startsWith(`${resolve(root)}${sep}`)) {
    throw new Error('Evidence file points outside its bundle.');
  }

  return path;
};

export const inspectVisual = (out: string, cell: Cell, manifest: Pick<Manifest, 'plan' | 'hardware'>) => {
  const folder = join(out, 'visual', cell.key);
  const receipt = readJson<VisualReceipt>(join(folder, 'visual.json'));
  validateObservation(receipt, cell, manifest, true);
  const png = readFileSync(join(folder, 'canvas.png'));

  if (sha256(png) !== receipt.sha256 || receipt.frame !== visualFrame(cell)) {
    throw new Error('Visual checkpoint identity mismatch.');
  }

  const check = validateImage(decodeScreenshot(png), cell.workload, receipt.frame);

  if (!check.passed) {
    throw new Error(
      `Visual oracle rejected ${check.missingObjects} objects, ${check.missingPixels} missing pixels, and ${check.unexpectedPixels} unexpected pixels.`,
    );
  }

  return check;
};

const distribution = (values: number[]) =>
  values.length > 0 ? { median: median(values), p95: percentile(values, 95), worst: percentile(values, 100) } : null;

export const inspectSpatial = (file: string) => {
  const manifest = readJson<Manifest>(file);
  const out = dirname(file);

  if (manifest.kind !== 'exojs-competitive-spatial' || manifest.version !== 1) {
    throw new Error('Unknown spatial evidence version.');
  }

  const { plan, hardware } = manifest;

  if (
    plan.workloads.length === 0 ||
    plan.engines.length === 0 ||
    plan.backends.length === 0 ||
    plan.workloads.some(workload => workload.hash !== workloadHash(workload))
  ) {
    throw new Error('Workload identities do not match the recorded protocol.');
  }

  if (
    plan.mode === 'physical' &&
    (!hardware ||
      manifest.browser.headless ||
      (manifest.browser.effectiveFlags ?? manifest.browser.flags).some(forcesSoftware) ||
      plan.frames < 180 ||
      plan.warmup < 60 ||
      plan.repetitions < 3)
  ) {
    throw new Error('Physical benchmark manifest is invalid.');
  }

  const keys = new Set<string>();

  for (const bundle of manifest.production.bundles) {
    if (
      bundle.key !== armKey(bundle.engine, bundle.backend) ||
      keys.has(bundle.key) ||
      (bundle.engine !== 'exojs' && bundle.identity.version !== referencePins[bundle.engine])
    ) {
      throw new Error('Engine or version identity mismatch.');
    }

    keys.add(bundle.key);

    if (
      bundle.files.length === 0 ||
      bundle.files.some(({ path, sha256: hash }) => sha256(readFileSync(validatedPath(out, path))) !== hash)
    ) {
      throw new Error(`Executable bundle identity mismatch for ${bundle.key}.`);
    }
  }

  for (const consumer of manifest.production.consumers ?? []) {
    if (
      consumer.files.length === 0 ||
      consumer.files.some(({ path, sha256: hash }) => sha256(readFileSync(validatedPath(out, path))) !== hash)
    ) {
      throw new Error('Consumer executable identity mismatch.');
    }
  }

  const sourcePath = join(out, 'harness-source');

  if (existsSync(sourcePath)) {
    const sources = readJson<Array<[string, string]>>(join(out, 'source-files.json'));

    if (
      sha256(JSON.stringify(sources)) !== manifest.workloadSource ||
      sha256(readFileSync(join(sourcePath, 'pnpm-lock.yaml'))) !== manifest.sourceLock ||
      sources.some(([path, hash]) => sha256(readFileSync(validatedPath(sourcePath, path))) !== hash)
    ) {
      throw new Error('Frozen harness inputs differ from the campaign manifest.');
    }
  }

  let loadError: string | null = null;
  let timingHashes: Record<string, string> | undefined;

  try {
    const receipt = readJson<{ files: Record<string, string>; loadSha256?: string }>(join(out, 'timing-index.json'));
    timingHashes = receipt.files;

    if (plan.mode === 'physical') {
      const loadPath = join(out, 'timing-attempt-1', 'load.jsonl');

      if (sha256(readFileSync(loadPath)) !== receipt.loadSha256) {
        throw new Error('Load receipt identity mismatch.');
      }

      validateRecordedLoad(loadPath, {
        id: 'spatial-timing',
        policy: loadPolicy,
        driver: `${hardware!.model}: NVIDIA ${hardware!.driver}`,
      });
    }
  } catch (error) {
    loadError = existsSync(join(out, 'timing-index.json')) ? String(error) : 'Timing attempt did not settle.';
  }

  const visual = new Map<string, { passed: true; expectedVisible: number } | { passed: false; reason: string }>();
  const rows = scheduled(plan).map(cell => {
    if (!keys.has(armKey(cell.engine, cell.backend))) {
      throw new Error('An engine arm has no identified production bundle.');
    }

    if (cell.unsupported !== undefined) {
      return {
        ...cell,
        admission: { passed: false, reason: cell.unsupported },
        status: 'unsupported',
        reason: cell.unsupported,
        metrics: null,
      };
    }

    if (!visual.has(cell.key)) {
      try {
        visual.set(cell.key, { ...inspectVisual(out, cell, manifest), passed: true });
      } catch (error) {
        visual.set(cell.key, { passed: false, reason: String(error) });
      }
    }

    const admission = visual.get(cell.key)!;

    try {
      if (!admission.passed) {
        throw new Error(admission.reason);
      }

      if (loadError !== null) {
        throw new Error(loadError);
      }

      const filename = `${cell.key}-r${cell.repetition}.json`;
      const raw = readFileSync(join(out, 'timing-attempt-1', filename));

      if (sha256(raw) !== timingHashes?.[filename]) {
        throw new Error('Timing receipt identity mismatch.');
      }

      const result = JSON.parse(raw.toString()) as TimingReceipt;
      validateObservation(result, cell, manifest);
      let allocation: { readonly sampledBytes: number; readonly samples: number; readonly interval: number } | null = null;

      if (plan.instrumentation === 'allocation') {
        const info = result.allocation;

        if (!info || info.samplingInterval !== 32_768 || info.file !== filename.replace(/\.json$/, '.heap.json')) {
          throw new Error('Missing allocation sampling receipt.');
        }

        const profile = readFileSync(join(out, 'timing-attempt-1', info.file));

        if (sha256(profile) !== info.sha256) {
          throw new Error('Allocation profile identity mismatch.');
        }

        const document = JSON.parse(profile.toString()) as { samples: Array<{ size: number }> };

        if (!Array.isArray(document.samples) || document.samples.some(sample => !validTime(sample.size))) {
          throw new Error('Invalid allocation samples.');
        }

        allocation = {
          sampledBytes: document.samples.reduce((sum, sample) => sum + sample.size, 0),
          samples: document.samples.length,
          interval: info.samplingInterval,
        };
      }

      const obs = result.observation;

      return {
        ...cell,
        admission,
        status: plan.mode === 'physical' ? 'admitted' : 'software-diagnostic',
        metrics: {
          cpu: distribution(obs.samples.map(row => row.cpuMs)),
          mutation: distribution(obs.samples.map(row => row.mutationMs)),
          render: distribution(obs.samples.map(row => row.renderMs)),
          raf: distribution(obs.samples.map(row => row.rafMs)),
          gpu: distribution(obs.gpuSamples.map(row => row.ms)),
          gpuRender: distribution(obs.gpuSamples.flatMap(row => row.renderMs ?? [])),
          gpuCompute: distribution(obs.gpuSamples.flatMap(row => row.computeMs ?? [])),
          allocation,
          gpuValidSamples: obs.gpuSamples.length,
          gpuStatus: obs.gpuStatus,
          bufferUploadBytes: distribution(obs.uploads.map(row => row.bufferBytes)),
          uploadCalls: distribution(obs.uploads.map(row => row.calls)),
          textureBytes: distribution(obs.uploads.flatMap(row => row.textureBytes ?? [])),
          textureCalls: distribution(obs.uploads.flatMap(row => row.textureCalls ?? [])),
          uncountedTextureCalls: distribution(obs.uploads.flatMap(row => row.uncountedTextureCalls ?? [])),
          drawCalls: distribution(obs.uploads.map(row => row.draws)),
          dispatchCalls: distribution(obs.uploads.flatMap(row => row.dispatches ?? [])),
          initializationMs: obs.initializationMs,
          firstRenderCpuMs: obs.firstRenderMs,
          queueDrainMs: obs.queueDrainMs,
          nativeResources: obs.nativeResources ?? null,
          indirectDraws: obs.indirectDraws ?? null,
          destructionMs: obs.destructionMs,
        },
      };
    } catch (error) {
      return { ...cell, admission, status: 'failed', reason: String(error), metrics: null };
    }
  });

  const completed = plan.mode === 'physical' ? 'admitted' : 'software-diagnostic';

  return {
    manifest,
    rows,
    status:
      rows.some(row => row.metrics !== null) && rows.every(row => row.metrics !== null || row.status === 'unsupported')
        ? completed
        : 'incomplete',
    unsupported,
  };
};

export const writeSpatialReport = (manifestPath: string, out = dirname(manifestPath)) => {
  const analysis = inspectSpatial(manifestPath);
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, 'analysis.json'), `${JSON.stringify(analysis, null, 2)}\n`);
  const num = (value: number | undefined): string => value?.toFixed(3) ?? '—';
  const lines = [
    '# Competitive native 3D',
    '',
    `Status **${analysis.status}**. Instrumentation **${analysis.manifest.plan.instrumentation}**.`,
    '',
    '| Engine | Backend | Workload | Count | Output | Repeat | Status | CPU median / p95 / max (ms) | Mutation median | RAF median | GPU median |',
    '| --- | --- | --- | ---: | --- | ---: | --- | ---: | ---: | ---: | ---: |',
  ];

  for (const row of analysis.rows) {
    const cpu = row.metrics?.cpu;
    lines.push(
      `| ${row.engine} | ${row.backend} | ${row.workload.scenario} | ${row.workload.count} | ${row.workload.width}×${row.workload.height} | ${row.repetition} | ${row.status} | ${[cpu?.median, cpu?.p95, cpu?.worst].map(num).join(' / ')} | ${num(row.metrics?.mutation?.median)} | ${num(row.metrics?.raf?.median)} | ${num(row.metrics?.gpu?.median)} |`,
    );
  }

  lines.push(
    '',
    '## Repetition medians',
    '',
    '| Engine | Backend | Workload | Count | Repetitions | CPU median of medians (ms) | Repeat range (ms) |',
    '| --- | --- | --- | ---: | ---: | ---: | ---: |',
  );
  const groups = new Map<string, typeof analysis.rows>();

  for (const row of analysis.rows) {
    const existing = groups.get(row.key);

    if (existing) {
      existing.push(row);
    } else {
      groups.set(row.key, [row]);
    }
  }

  for (const rows of groups.values()) {
    const row = rows[0];
    const values = rows.flatMap(entry => entry.metrics?.cpu?.median ?? []);

    if (!row || values.length === 0) {
      continue;
    }

    lines.push(
      [
        '',
        row.engine,
        row.backend,
        row.workload.scenario,
        row.workload.count,
        values.length,
        num(median(values)),
        `${num(Math.min(...values))}–${num(Math.max(...values))}`,
        '',
      ].join(' | '),
    );
  }

  lines.push(
    '',
    '## Production benchmark consumers',
    '',
    '| Engine | Backend | Version | Raw JS bytes | gzip bytes | Brotli bytes |',
    '| --- | --- | --- | ---: | ---: | ---: |',
  );

  for (const arm of analysis.manifest.production.bundles) {
    lines.push(
      `| ${arm.engine} | ${arm.backend} | ${arm.identity.version} | ${arm.files.reduce((n, file) => n + file.bytes, 0)} | ${arm.files.reduce((n, file) => n + file.gzip, 0)} | ${arm.files.reduce((n, file) => n + file.brotli, 0)} |`,
    );
  }

  if (analysis.manifest.production.consumers?.length) {
    lines.push(
      '',
      '## Tree-shaken WebGL2 consumers',
      '',
      '| Engine | Capability | Raw JS bytes | gzip bytes | Brotli bytes |',
      '| --- | --- | ---: | ---: | ---: |',
    );

    for (const consumer of analysis.manifest.production.consumers) {
      const sums = ['bytes', 'gzip', 'brotli'].map(metric =>
        consumer.files.reduce((sum, file) => sum + file[metric as 'bytes' | 'gzip' | 'brotli'], 0),
      );
      lines.push(['', consumer.engine, consumer.profile, ...sums, ''].join(' | '));
    }
  }

  lines.push('', '## Admission failures', '');

  for (const row of analysis.rows) {
    if (row.status === 'failed' && 'reason' in row) {
      lines.push(`- ${row.key} repetition ${row.repetition} — ${row.reason}`);
    }
  }

  const unavailable = analysis.rows.filter(row => row.status === 'unsupported' && row.repetition === 1);

  if (unavailable.length > 0) {
    lines.push('', '## Unavailable engine arms', '');

    for (const row of unavailable) {
      lines.push(`- ${row.key} — ${'reason' in row ? row.reason : 'Unavailable'}`);
    }
  }

  lines.push(
    '',
    '## Unavailable scenarios and metrics',
    '',
    ...Object.entries(unsupported).map(([name, reason]) => `- ${name} — ${reason}`),
    '- Render callback time combines scene preparation and CPU submission. RAF intervals describe browser scheduling. Queue drain is a separate wall-clock observation.',
    '- WebGL2 queries cover the GL command stream. WebGPU timestamps sum render and compute pass intervals and exclude queue uploads. The separate V8 sampling pass includes startup, rendering, harness retention and teardown. Persistent storage is available only as native ExoJS GPU byte accounting.',
    '- The upload pass counts GL buffer API traffic and WebGPU queue.writeBuffer traffic plus observed draws and dispatches. Texture byte counts cover observed GL unsigned-byte and WebGPU RGBA8/BGRA8 payloads. Other texture transfer formats and browser-internal traffic remain unattributed.',
    '',
  );
  const csv = [
    [
      'engine',
      'backend',
      'scenario',
      'count',
      'width',
      'height',
      'repeat',
      'status',
      'cpuMedianMs',
      'cpuP95Ms',
      'cpuWorstMs',
      'mutationMedianMs',
      'gpuMedianMs',
      'uploadMedianBytes',
      'drawMedianCalls',
      'workloadHash',
    ].join(','),
  ];

  for (const row of analysis.rows) {
    csv.push(
      [
        row.engine,
        row.backend,
        row.workload.scenario,
        row.workload.count,
        row.workload.width,
        row.workload.height,
        row.repetition,
        row.status,
        row.metrics?.cpu?.median,
        row.metrics?.cpu?.p95,
        row.metrics?.cpu?.worst,
        row.metrics?.mutation?.median,
        row.metrics?.gpu?.median,
        row.metrics?.bufferUploadBytes?.median,
        row.metrics?.drawCalls?.median,
        row.workload.hash,
      ]
        .map(value => csvField(String(value ?? '')))
        .join(','),
    );
  }

  writeFileSync(join(out, 'observations.csv'), `${csv.join('\n')}\n`);
  writeFileSync(join(out, 'summary.md'), lines.join('\n'));

  return analysis;
};
