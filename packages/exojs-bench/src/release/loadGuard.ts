import { spawn } from 'node:child_process';
import { cpus } from 'node:os';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';

export const SAMPLE_MS = 1000;
const MAX_SAMPLE_GAP_MS = 2500;
const SUSTAINED_SAMPLES = 3;

export interface LoadLimits {
  readonly cpu: number;
  readonly gpu: number;
}

interface GpuReading {
  readonly model: string;
  readonly driver: string;
  readonly percent: number;
}

export interface LoadSample {
  readonly at: string;
  /** Monotonic milliseconds in the supervisor process. */
  readonly time: number;
  readonly cpu: number | null;
  readonly gpu: GpuReading | null;
}

export const parseNvidiaReading = (line: string): GpuReading | null => {
  const [model, driver, utilization, extra] = line.split(',').map(value => value.trim());

  if (extra !== undefined || !model || !driver || !/^\d{1,3}$/.test(utilization ?? '') || Number(utilization) > 100) {
    return null;
  }

  return { model, driver, percent: Number(utilization) };
};

const cpuTimes = (): { idle: number; total: number } =>
  cpus().reduce(
    ({ idle, total }, { times }) => ({
      idle: idle + times.idle,
      total: total + times.idle + times.user + times.nice + times.sys + times.irq,
    }),
    { idle: 0, total: 0 },
  );

/** One persistent query process, no process spawn or browser round trip per sample. */
export const startLoadMonitor = (device: Omit<GpuReading, 'percent'>) => {
  const child = spawn(
    'nvidia-smi',
    ['--query-gpu=name,driver_version,utilization.gpu', '--format=csv,noheader,nounits', '-lms', String(SAMPLE_MS)],
    { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] },
  );
  let gpu: { time: number; reading: GpuReading } | undefined;
  const lines = createInterface({ input: child.stdout });
  lines.on('line', line => {
    const reading = parseNvidiaReading(line);

    gpu = reading?.model === device.model && reading.driver === device.driver ? { time: performance.now(), reading } : undefined;
  });

  const invalidate = (): void => {
    gpu = undefined;
  };

  child.on('error', invalidate);
  child.on('exit', invalidate);

  const samples: LoadSample[] = [];
  let previous = cpuTimes();
  const timer = setInterval(() => {
    const time = performance.now();
    const current = cpuTimes();
    const elapsed = current.total - previous.total;
    const idle = current.idle - previous.idle;
    samples.push({
      at: new Date().toISOString(),
      time,
      cpu: elapsed > 0 && idle >= 0 && idle <= elapsed ? (100 * (elapsed - idle)) / elapsed : null,
      gpu: gpu !== undefined && time - gpu.time <= MAX_SAMPLE_GAP_MS ? gpu.reading : null,
    });
    previous = current;
  }, SAMPLE_MS);

  return {
    samples,
    close: (): void => {
      clearInterval(timer);
      lines.close();
      child.kill();
    },
  };
};

const check = (sample: LoadSample, limits: LoadLimits): string | null => {
  if (sample.cpu === null || sample.gpu === null) {
    return 'CPU/GPU utilization unavailable';
  }

  if (sample.cpu > limits.cpu || sample.gpu.percent > limits.gpu) {
    return `CPU ${sample.cpu.toFixed(1)}%, GPU ${sample.gpu.percent}% exceeded CPU ${limits.cpu}% / GPU ${limits.gpu}%`;
  }

  return null;
};

export const hasIdleWindow = (
  samples: readonly LoadSample[],
  started: number,
  now: number,
  stabilityMs: number,
  limits: LoadLimits,
): boolean => {
  let next = now;

  for (let index = samples.length - 1; index >= 0; index--) {
    const sample = samples[index]!;

    if (sample.time < started || next - sample.time > MAX_SAMPLE_GAP_MS || check(sample, limits) !== null) {
      return false;
    }

    next = sample.time;

    if (samples.at(-1)!.time - next >= stabilityMs) {
      return true;
    }
  }

  return false;
};

/** Require one uninterrupted stable interval, bounded even on a permanently busy host. */
export const waitForIdle = async (
  samples: readonly LoadSample[],
  stabilityMs: number,
  limits: LoadLimits,
  signal: AbortSignal,
): Promise<boolean> => {
  const started = performance.now();
  const deadline = started + 3 * stabilityMs;

  while (performance.now() < deadline) {
    await delay(SAMPLE_MS, undefined, { signal });

    if (hasIdleWindow(samples, started, performance.now(), stabilityMs, limits)) {
      return true;
    }
  }

  return false;
};

/** The whole independent attempt is excluded if load spikes persist or coverage is lost. */
export const measurementIssue = (samples: readonly LoadSample[], start: number, end: number, limits: LoadLimits): string | null => {
  let previous = start;
  let high = 0;

  for (const sample of samples) {
    if (sample.time < start || sample.time > end) {
      continue;
    }

    if (sample.time - previous > MAX_SAMPLE_GAP_MS || sample.cpu === null || sample.gpu === null) {
      return 'CPU/GPU monitoring coverage was lost during the attempt';
    }

    const issue = check(sample, limits);
    high = issue === null ? 0 : high + 1;

    if (high === SUSTAINED_SAMPLES) {
      return `Sustained machine load: ${issue}`;
    }

    previous = sample.time;
  }

  return previous === start || end - previous > MAX_SAMPLE_GAP_MS ? 'CPU/GPU monitoring coverage was lost during the attempt' : null;
};
